import { unzip } from "fflate";
import { parseCsv } from "./csv";
import { t } from "../lib/i18n";

/**
 * Notion の「エクスポート → Markdown と CSV」の ZIP を、ページ・データベースの木構造にする。
 *   ページ:        「タイトル <32桁ID>.md」＋ サブページ用フォルダ「タイトル <32桁ID>/」
 *   データベース:  「タイトル <32桁ID>.csv」（または _all.csv）＋ 行ページのフォルダ「タイトル <32桁ID>/」
 */

export type Entries = Map<string, Uint8Array>;

export interface NRow {
  title: string;
  values: string[];
  /** 行のページ（本文・サブページがある場合） */
  page: NNode | null;
}

export interface NNode {
  kind: "page" | "database" | "folder";
  /** ZIP 内のパス（folder は空文字） */
  path: string;
  /** 同名フォルダのキー（dir/base） */
  key: string;
  notionId: string | null;
  title: string;
  children: NNode[];
  /** database のみ */
  header?: string[];
  rows?: NRow[];
  /** 行ページとして使われたか */
  isRow?: boolean;
}

export interface NotionModel {
  roots: NNode[];
  entries: Entries;
  counts: { pages: number; databases: number; rows: number; files: number };
  byNotionId: Map<string, NNode>;
  byPath: Map<string, NNode>;
  /** 取り込まないもの（データベースのテンプレートなど）の説明 */
  skipped: string[];
}

const decoder = new TextDecoder();
export const text = (u8: Uint8Array) => decoder.decode(u8);

function unzipAsync(data: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => unzip(data, (err, out) => (err ? reject(err) : resolve(out))));
}

/** フォルダから集めたファイルのパス（フォルダ名からの相対パス） */
const filePaths = new WeakMap<File, string>();

/**
 * ドロップされたフォルダの中身をすべて集める。
 * Safari はダウンロードした ZIP を自動で展開するので、展開済みのフォルダのままでも取り込めるようにする。
 * （FileSystemEntry はドロップの処理中に同期的に取り出しておく必要がある）
 */
export async function filesFromEntries(roots: FileSystemEntry[], onStatus?: (s: string) => void): Promise<File[]> {
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      filePaths.set(file, prefix + entry.name);
      out.push(file);
      if (out.length % 100 === 0) onStatus?.(t("フォルダを読み込み中…（{0} ファイル）", out.length));
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
    }
  };
  for (const r of roots) await walk(r, "");
  return out;
}

/** フォルダから選んだファイルの一番上のフォルダ名（表示用） */
export const topFolderOf = (f: File) => (filePaths.get(f) || (f as File & { webkitRelativePath?: string }).webkitRelativePath || "").split("/")[0];

/** ファイル（ZIP・md・csv・画像）を読み込んでパス → 中身 にする。ZIP の中の ZIP も展開する */
export async function readFiles(files: File[], onStatus?: (s: string) => void): Promise<Entries> {
  const entries: Entries = new Map();
  const addZip = async (u8: Uint8Array, prefix: string, depth: number) => {
    const out = await unzipAsync(u8);
    for (const [name, data] of Object.entries(out)) {
      if (name.endsWith("/") || name.startsWith("__MACOSX/") || /(^|\/)\.DS_Store$/.test(name)) continue;
      if (/\.zip$/i.test(name) && depth < 3) {
        onStatus?.(t("{0} を展開中…", name));
        await addZip(data, prefix, depth + 1);
      } else {
        // Mac で作り直した ZIP などは濁点が分かれていることがあるので NFC にそろえる
        entries.set((prefix + name).normalize("NFC"), data);
      }
    }
  };
  for (const f of files) {
    const u8 = new Uint8Array(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) {
      onStatus?.(t("{0} を展開中…", f.name));
      await addZip(u8, "", 0);
    } else {
      entries.set((filePaths.get(f) || (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).normalize("NFC"), u8);
    }
  }
  return entries;
}

const ID_RE = /^(.*?)[\s-]*([0-9a-f]{32})$/i;

export function splitName(base: string): { title: string; id: string | null } {
  const m = base.match(ID_RE);
  if (m && m[1].trim()) return { title: m[1].trim(), id: m[2].toLowerCase() };
  return { title: base.trim(), id: null };
}

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
/** フォルダ＋名前のキー（最上位は先頭に / を付けない） */
const joinKey = (dir: string, base: string) => (dir ? `${dir}/${base}` : base);
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.(md|csv)$/i, "");

/** ファイル名に使えない文字を除いたタイトル（CSV の行と行ページの照合用） */
export const normTitle = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|#%{}^~[\]`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 50);

/** Notion でタイトルを付けなかったページの名前（日本語版は「無題」）。タイトルが読めなかったページに付ける t("無題") も含める */
export const isUntitledTitle = (s: string) => /^(無題|untitled|名称未設定)$/i.test(s.trim()) || s.trim() === t("無題");

/** 行ページの先頭にある「列名: 値」の行を読む */
function rowProps(md: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = md.replace(/^﻿/, "").split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (/^#\s+/.test(lines[i] ?? "")) i++;
  while (i < lines.length && !lines[i].trim()) i++;
  for (; i < lines.length; i++) {
    const m = lines[i].match(/^([^\s:#>*\-|`][^:\n]{0,80}): ?(.*)$/);
    if (!m || /^https?:/.test(lines[i])) break;
    out.set(m[1].trim(), m[2].trim());
  }
  return out;
}

export function buildModel(entries: Entries): NotionModel {
  const byKey = new Map<string, NNode>();
  const byPath = new Map<string, NNode>();
  const byNotionId = new Map<string, NNode>();
  const paths = [...entries.keys()].sort();

  // CSV は _all.csv（全件）を優先
  const csvPaths = new Map<string, string>();
  for (const p of paths) {
    if (!/\.csv$/i.test(p)) continue;
    const base = baseOf(p);
    const isAll = /_all$/i.test(base);
    const key = joinKey(dirOf(p), isAll ? base.slice(0, -4) : base);
    if (isAll || !csvPaths.has(key)) csvPaths.set(key, p);
  }

  for (const p of paths) {
    if (!/\.md$/i.test(p)) continue;
    const base = baseOf(p);
    const { title, id } = splitName(base);
    const md = text(entries.get(p)!);
    const h1 = md.match(/^﻿?#\s+(.+)\s*$/m);
    const node: NNode = { kind: "page", path: p, key: joinKey(dirOf(p), base), notionId: id, title: (h1?.[1] ?? title).trim() || t("無題"), children: [] };
    byKey.set(node.key, node);
    byPath.set(p, node);
    if (id) byNotionId.set(id, node);
  }
  for (const [key, p] of csvPaths) {
    const base = key.slice(key.lastIndexOf("/") + 1);
    const { title, id } = splitName(base);
    const rows = parseCsv(text(entries.get(p)!));
    const header = rows[0] ?? [t("名前")];
    const node: NNode = {
      kind: "database",
      path: p,
      key,
      notionId: id,
      title: title || t("データベース"),
      children: [],
      header,
      rows: rows.slice(1).map((values) => ({ title: (values[0] ?? "").trim(), values, page: null })),
    };
    // 同じ名前の .md（データベースのページ）と重なる場合は CSV を優先し、md は捨てる
    const dup = byKey.get(key);
    if (dup) byPath.delete(dup.path);
    byKey.set(key, node);
    byPath.set(p, node);
    // 「…_all.csv」ではない方のパスでもリンクを解決できるように
    byPath.set(`${key}.csv`, node);
    if (id) byNotionId.set(id, node);
  }

  // 親子関係：フォルダの中身は、そのフォルダを持つページ（またはデータベース）の子。
  //   古い書き出し：「タイトル <ID>.md」＋「タイトル <ID>/」（名前が完全に一致）
  //   新しい書き出し：「タイトル <ID>.md」＋「タイトル/」（フォルダ名に ID が付かない）
  // 名前が一致しないフォルダは、ID → 同じタイトル → 本文からのリンク → 先頭一致（長い名前の省略）の順で持ち主を探す
  const nodes = [...new Set(byPath.values())];
  const inDir = new Map<string, NNode[]>();
  for (const n of nodes) {
    const d = dirOf(n.path);
    const list = inDir.get(d);
    if (list) list.push(n);
    else inDir.set(d, [n]);
  }
  const dirs = new Set<string>();
  for (const p of paths) {
    for (let d = dirOf(p); d && !dirs.has(d); d = dirOf(d)) dirs.add(d);
  }
  const lastSeg = (k: string) => k.slice(k.lastIndexOf("/") + 1);
  const fileTitle = (n: NNode) => normTitle(splitName(lastSeg(n.key)).title);
  // ページ本文のリンク・画像から、同じ階層のどのフォルダを参照しているか
  const linksInto = new Map<NNode, Set<string>>();
  for (const n of nodes) {
    if (n.kind !== "page") continue;
    const here = dirOf(n.path);
    const set = new Set<string>();
    for (const m of text(entries.get(n.path)!).matchAll(/\]\(([^)\s]+)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(m[1]) || m[1].startsWith("#")) continue;
      const target = resolvePath(n.path, m[1]);
      const rest = here ? (target.startsWith(`${here}/`) ? target.slice(here.length + 1) : null) : target;
      if (rest?.includes("/")) set.add(joinKey(here, rest.slice(0, rest.indexOf("/"))));
    }
    if (set.size) linksInto.set(n, set);
  }
  const ownerOf = new Map<string, NNode>();
  const claimed = new Set<NNode>();
  for (const d of dirs) {
    const n = byKey.get(d);
    if (n) {
      ownerOf.set(d, n);
      claimed.add(n);
    }
  }
  for (const d of [...dirs].filter((x) => !ownerOf.has(x)).sort()) {
    const { title, id } = splitName(lastSeg(d));
    const want = normTitle(title);
    const cands = (inDir.get(dirOf(d)) ?? []).filter((n) => !claimed.has(n));
    const linked = cands.filter((n) => linksInto.get(n)?.has(d));
    const same = cands.filter((n) => fileTitle(n) === want);
    const prefix =
      want.length >= 8
        ? cands.filter((n) => {
            const t = fileTitle(n);
            return t.length >= 8 && (t.startsWith(want) || want.startsWith(t));
          })
        : [];
    const owner =
      (id ? cands.find((n) => n.notionId === id) : undefined) ??
      (same.length > 1 ? (same.find((n) => linked.includes(n)) ?? same[0]) : same[0]) ??
      (linked.length === 1 ? linked[0] : undefined) ??
      (prefix.length === 1 ? prefix[0] : undefined);
    if (owner) {
      ownerOf.set(d, owner);
      claimed.add(owner);
    }
  }

  const folders = new Map<string, NNode>();
  const roots: NNode[] = [];
  const skipped: string[] = [];
  const parentFor = (dir: string): NNode | null => {
    if (!dir) return null;
    const owner = ownerOf.get(dir);
    if (owner) return owner;
    // 対応するページのないフォルダ（例: 「Private & Shared」）はフォルダページにする
    let f = folders.get(dir);
    if (!f) {
      const name = dir.slice(dir.lastIndexOf("/") + 1);
      f = { kind: "folder", path: "", key: dir, notionId: null, title: splitName(name).title || name, children: [] };
      folders.set(dir, f);
      const parent = parentFor(dirOf(dir));
      (parent ? parent.children : roots).push(f);
    }
    return f;
  };

  for (const node of nodes) {
    const parent = parentFor(dirOf(node.path));
    if (parent?.kind === "database" && node.kind === "page") {
      // データベースの行ページ → 行に結びつける。
      // タイトルが空の行は、ページ側が「無題」になるので空の行と照合する。
      // 候補が複数あるときは、ページ先頭のプロパティ行（「列名: 値」）と CSV の値が一番多く一致する行を選ぶ
      node.isRow = true;
      const want = normTitle(node.title);
      const untitled = isUntitledTitle(node.title);
      const free = parent.rows!.filter((r) => !r.page);
      let cands = free.filter((r) => normTitle(r.title) === want || (untitled && !r.title.trim()));
      if (!cands.length && want) cands = free.filter((r) => r.title.trim() && normTitle(r.title).startsWith(want));
      let row = cands[0];
      if (cands.length > 1) {
        const props = rowProps(text(entries.get(node.path)!));
        const header = parent.header!;
        let best = -1;
        for (const r of cands) {
          let score = 0;
          for (let i = 1; i < header.length; i++) {
            const v = (r.values[i] ?? "").trim();
            if (v && props.get(header[i].trim()) === v) score++;
          }
          if (score > best) {
            best = score;
            row = r;
          }
        }
      }
      if (row) row.page = node;
      // CSV（全件）にない無題のページはデータベースのテンプレート
      else if (untitled) skipped.push(t("データベースのテンプレートは取り込みません：{0} / {1}", parent.title, node.title));
      else parent.rows!.push({ title: node.title, values: [node.title], page: node });
      continue;
    }
    (parent ? parent.children : roots).push(node);
  }

  // ZIP 全体を包むだけのフォルダ（Export-xxxx/ など）は外す
  let top = roots;
  while (top.length === 1 && top[0].kind === "folder" && top[0].children.length) top = top[0].children;

  const counts = { pages: 0, databases: 0, rows: 0, files: 0 };
  const walk = (n: NNode) => {
    if (n.kind === "database") {
      counts.databases++;
      counts.rows += n.rows!.length;
      for (const r of n.rows!) if (r.page) r.page.children.forEach(walk);
    } else counts.pages++;
    n.children.forEach(walk);
  };
  top.forEach(walk);
  counts.files = paths.filter((p) => !/\.(md|csv)$/i.test(p)).length;
  return { roots: top, entries, counts, byNotionId, byPath, skipped };
}

/** md / csv から相対リンクを解決する（URL エンコード・../ に対応） */
export function resolvePath(fromPath: string, href: string): string {
  let h = href;
  try {
    h = decodeURIComponent(href);
  } catch {
    /* そのまま */
  }
  h = h.replace(/^\.\//, "").split("#")[0].split("?")[0];
  const parts = (dirOf(fromPath) ? dirOf(fromPath).split("/") : []).concat(h.split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/").normalize("NFC");
}
