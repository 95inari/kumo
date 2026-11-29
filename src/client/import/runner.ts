import * as Y from "yjs";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc } from "@blocknote/core/yjs";
import type { User } from "../../shared/types";
import { api, uploadFile } from "../lib/api";
import { t } from "../lib/i18n";
import { schema } from "../editor/schema";
import { isUntitledTitle, text, type NNode, type NotionModel } from "./notion";
import { inferProperties } from "./infer";
import { postProcessBlocks, prepareMarkdown } from "./markdown";

export interface ImportProgress {
  phase: "pages" | "content" | "done";
  done: number;
  total: number;
  current: string;
}

export interface ImportResult {
  rootId: string | null;
  pages: number;
  databases: number;
  rows: number;
  files: number;
  errors: string[];
}

const CHUNK = 150;
const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav",
};

interface ContentJob {
  pageId: string;
  path: string;
  isRow: boolean;
  label: string;
}

/** 並列数を絞って順に実行 */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

export async function runImport(
  model: NotionModel,
  opts: { parentId: string | null; wrapTitle: string | null; users: User[]; onProgress: (p: ImportProgress) => void },
): Promise<ImportResult> {
  const errors: string[] = [...(model.skipped ?? [])];
  const result: ImportResult = { rootId: null, pages: 0, databases: 0, rows: 0, files: 0, errors };
  const newIds = new Map<string, string>(); // Notion のパス/ID → 新しいページID
  const kinds = new Map<string, "doc" | "database">();
  const jobs: ContentJob[] = [];
  const databaseIds: string[] = [];
  const total = model.counts.pages + model.counts.databases + model.counts.rows;
  let made = 0;
  const tick = (label: string) => opts.onProgress({ phase: "pages", done: made, total, current: label });

  const remember = (n: NNode, id: string, kind: "doc" | "database") => {
    if (n.path) newIds.set(n.path, id);
    newIds.set(n.key, id);
    if (n.notionId) newIds.set(n.notionId, id);
    kinds.set(id, kind);
  };

  // 1) まとめ用のページ
  let topParent = opts.parentId;
  if (opts.wrapTitle) {
    const r = await api<{ ids: Record<string, string> }>("/api/import/pages", {
      method: "POST",
      json: { parentId: opts.parentId, items: [{ key: "root", title: opts.wrapTitle, icon: "📥" }] },
    });
    topParent = r.ids.root;
    kinds.set(topParent, "doc");
    result.rootId = topParent;
  }

  // 2) 階層ごとに作成（親 → 子）
  type Pending = { node: NNode; parentId: string | null };
  let level: Pending[] = model.roots.map((node) => ({ node, parentId: topParent }));
  while (level.length) {
    const next: Pending[] = [];
    // ドキュメント・フォルダはまとめて
    const docs = level.filter((p) => p.node.kind !== "database");
    for (let i = 0; i < docs.length; i += CHUNK) {
      const chunk = docs.slice(i, i + CHUNK);
      // 1リクエストの親の種類は 40 まで
      const groups: Pending[][] = [];
      let cur: Pending[] = [];
      let parents = new Set<string | null>();
      for (const p of chunk) {
        if (!parents.has(p.parentId) && parents.size >= 40) {
          groups.push(cur);
          cur = [];
          parents = new Set();
        }
        parents.add(p.parentId);
        cur.push(p);
      }
      if (cur.length) groups.push(cur);
      for (const g of groups) {
        try {
          const r = await api<{ ids: Record<string, string> }>("/api/import/pages", {
            method: "POST",
            json: { items: g.map((p, idx) => ({ key: String(idx), parentId: p.parentId, title: p.node.title })) },
          });
          g.forEach((p, idx) => {
            const id = r.ids[String(idx)];
            if (!id) return;
            remember(p.node, id, "doc");
            result.pages++;
            made++;
            if (p.node.kind === "page") jobs.push({ pageId: id, path: p.node.path, isRow: false, label: p.node.title });
            for (const child of p.node.children) next.push({ node: child, parentId: id });
          });
          tick(g[g.length - 1].node.title);
        } catch (e) {
          errors.push(t("ページの作成に失敗：{0}（{1}）", g.map((p) => p.node.title).join(t("、")).slice(0, 80), (e as Error).message));
        }
      }
    }
    // データベースは1つずつ（プロパティ → 行）
    for (const p of level.filter((x) => x.node.kind === "database")) {
      const n = p.node;
      try {
        const header = n.header!;
        const records = n.rows!.map((r) => r.values);
        const props = inferProperties(header, records, opts.users);
        // 列名が空の列には既定の名前を付けて送る（サーバーが付ける既定の名前と言語が違うと、下の照合がずれるため）
        const names = props.map((x) => x.name.trim() || t("名前"));
        const db = await api<{ id: string; properties: Record<string, string> }>("/api/import/database", {
          method: "POST",
          json: { parentId: p.parentId, title: n.title, properties: props.map((x, col) => ({ name: names[col], type: x.type, config: x.config })) },
        });
        remember(n, db.id, "database");
        databaseIds.push(db.id);
        result.databases++;
        made++;
        tick(n.title);
        // 列 → プロパティID（名前が重複していた場合はサーバー側で "_" が付く）
        const usedNames = new Set<string>();
        const propIds = props.map((x, col) => {
          let name = names[col];
          while (usedNames.has(name)) name += "_";
          usedNames.add(name);
          return x.type === "title" ? null : (db.properties[name] ?? null);
        });
        const rows = n.rows!;
        for (let i = 0; i < rows.length; i += CHUNK) {
          const chunk = rows.slice(i, i + CHUNK);
          const r = await api<{ ids: Record<string, string> }>("/api/import/rows", {
            method: "POST",
            json: {
              databaseId: db.id,
              rows: chunk.map((row, idx) => {
                const properties: Record<string, unknown> = {};
                props.forEach((prop, col) => {
                  const pid = propIds[col];
                  if (!pid) return;
                  const v = prop.convert(row.values[col] ?? "");
                  if (v !== undefined && !(Array.isArray(v) && !v.length)) properties[pid] = v;
                });
                return { key: String(idx), title: row.title || (row.page && !isUntitledTitle(row.page.title) ? row.page.title : ""), properties };
              }),
            },
          });
          chunk.forEach((row, idx) => {
            const id = r.ids[String(idx)];
            if (!id) return;
            kinds.set(id, "doc");
            result.rows++;
            made++;
            if (row.page) {
              remember(row.page, id, "doc");
              jobs.push({ pageId: id, path: row.page.path, isRow: true, label: row.page.title });
              for (const child of row.page.children) next.push({ node: child, parentId: id });
            }
          });
          tick(t("{0}（{1}/{2} 行）", n.title, Math.min(i + CHUNK, rows.length), rows.length));
        }
      } catch (e) {
        errors.push(t("データベース「{0}」の作成に失敗（{1}）", n.title, (e as Error).message));
      }
    }
    level = next;
  }
  if (!result.rootId && model.roots.length === 1) result.rootId = newIds.get(model.roots[0].key) ?? null;

  // 3) 本文（リンク・画像を差し替えてから Yjs に変換して保存）
  const editor = BlockNoteEditor.create({ schema });
  const uploaded = new Map<string, Promise<string | null>>();
  const upload = (zipPath: string) => {
    let pr = uploaded.get(zipPath);
    if (!pr) {
      pr = (async () => {
        const data = model.entries.get(zipPath);
        if (!data) return null;
        if (data.byteLength > 50 * 1024 * 1024) {
          errors.push(t("ファイルが大きすぎるため省略：{0}", zipPath));
          return null;
        }
        const name = zipPath.slice(zipPath.lastIndexOf("/") + 1);
        const ext = name.split(".").pop()?.toLowerCase() ?? "";
        try {
          const r = await uploadFile(new File([data as BlobPart], name, { type: MIME[ext] ?? "application/octet-stream" }));
          result.files++;
          return r.url;
        } catch (e) {
          errors.push(t("ファイルのアップロードに失敗：{0}（{1}）", name, (e as Error).message));
          return null;
        }
      })();
      uploaded.set(zipPath, pr);
    }
    return pr;
  };
  const ctx = { model, newIdOf: (k: string) => newIds.get(k) ?? newIds.get(k.toLowerCase()) ?? null, upload };

  let doneContent = 0;
  await pool(jobs, 3, async (job) => {
    try {
      const md = text(model.entries.get(job.path)!);
      const prepared = await prepareMarkdown(md, job.path, job.isRow, ctx);
      if (prepared.trim()) {
        const blocks = editor.tryParseMarkdownToBlocks(prepared);
        const processed = postProcessBlocks(blocks as never, (id) => kinds.get(id) ?? null);
        const ydoc = blocksToYDoc(editor, processed as never, "document-store");
        const update = Y.encodeStateAsUpdate(ydoc);
        await api(`/api/import/pages/${job.pageId}/content`, { method: "POST", body: update as BodyInit, headers: { "content-type": "application/octet-stream" } });
      }
    } catch (e) {
      errors.push(t("本文の変換に失敗：{0}（{1}）", job.label, (e as Error).message));
    }
    doneContent++;
    opts.onProgress({ phase: "content", done: doneContent, total: jobs.length, current: job.label });
  });

  await api("/api/import/finish", { method: "POST", json: { databaseIds } }).catch(() => {});
  opts.onProgress({ phase: "done", done: total, total, current: "" });
  return result;
}
