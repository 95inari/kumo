import { Hono, type Context } from "hono";
import * as Y from "yjs";
import type { AppEnv, Env } from "../env";
import { H_USER } from "../env";
import type { Access, DbProperty, DbRow, ViewConfig, User } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { getAccessMap, getPageAccess } from "../access";
import { docStub, getPageRow, type PageRow } from "../lib/pages";
import { loadProperties, loadRows } from "./databases";
import { parseJson } from "../lib/util";
import {
  applyCharacterNames,
  collectPageRefs,
  contentDisposition,
  extractScript,
  safeFileName,
  speakerStats,
  toDelimited,
  toEngineJson,
  toExportRows,
  type FilterOptions,
  type SceneScript,
} from "../lib/scenario-extract";

/**
 * シナリオ関連 API
 * - GET /databases/:dbId/links       フロー用: 本文の選択肢・ページリンクによる行どうしのつながり
 * - GET /pages/:pageId/export        台本の書き出し（1シーン）
 * - GET /databases/:dbId/export      台本の書き出し（データベースの全シーン、sort_key 順）
 * - GET /pages/:pageId/speakers      話者の一覧（セリフ数・文字数）
 * - GET /databases/:dbId/speakers
 * - GET /pages/:pageId/context       エディタ用: 同じDBのシーン・キャラクターDB
 * - GET /titles?ids=a,b              ページのタイトル（選択肢の分岐先表示用）
 */
export const scenarioRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

const MAX_SCENES = 500;
const DOC_CONCURRENCY = 6;

async function requireView(env: Env, user: User, id: string): Promise<{ row: PageRow; access: Access } | { error: "not_found" | "forbidden"; status: 404 | 403 }> {
  const row = await getPageRow(env, id);
  if (!row) return { error: "not_found", status: 404 };
  const { access } = await getPageAccess(env, user, id);
  if (!atLeast(access, "view")) return { error: "forbidden", status: 403 };
  return { row, access };
}

/**
 * ヘッダーに入れる JSON（日本語の名前などはヘッダーに使えない文字なので \uXXXX にする。JSON.parse で元に戻る）
 */
const headerJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-￿]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));

/** DocRoom から本文（Yjs）を読む */
async function loadDoc(env: Env, user: User, pageId: string): Promise<Y.Doc> {
  const stub = await docStub(env, pageId);
  const res = await stub.fetch("https://do/state", { headers: { [H_USER]: headerJson(user) } });
  const doc = new Y.Doc();
  if (!res.ok) return doc;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength) Y.applyUpdate(doc, buf);
  return doc;
}

/** 並列数を絞って順番どおりに結果を返す */
async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** ID → タイトル（見られないページ・ゴミ箱のページは除く） */
async function titlesFor(env: Env, user: User, ids: string[], access?: Map<string, Access>): Promise<Map<string, { title: string; icon: string | null; type: string; databaseId: string | null }>> {
  const out = new Map<string, { title: string; icon: string | null; type: string; databaseId: string | null }>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return out;
  const acc = access ?? (await getAccessMap(env, user));
  for (let i = 0; i < uniq.length; i += 90) {
    const chunk = uniq.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT id, title, icon, type, database_id FROM pages WHERE +archived_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`,
    )
      .bind(...chunk)
      .all<{ id: string; title: string; icon: string | null; type: string; database_id: string | null }>();
    for (const r of results) {
      if ((acc.get(r.id) ?? "none") === "none") continue;
      out.set(r.id, { title: r.title, icon: r.icon, type: r.type, databaseId: r.database_id });
    }
  }
  return out;
}

/** 分岐図に使う自己リレーション（フロービューの設定 → 名前 → 最初の自己リレーション） */
async function flowRelation(env: Env, dbId: string, props: DbProperty[]): Promise<DbProperty | undefined> {
  const self = props.filter((p) => p.type === "relation" && p.config.relationDatabaseId === dbId);
  if (!self.length) return undefined;
  const { results } = await env.DB.prepare("SELECT config FROM db_views WHERE database_id = ? AND type = 'flow' ORDER BY sort_key").bind(dbId).all<{ config: string }>();
  for (const v of results) {
    const id = parseJson<ViewConfig>(v.config, {}).flowEdgeProperty;
    const hit = self.find((p) => p.id === id);
    if (hit) return hit;
  }
  return self.find((p) => /次|分岐|next|branch/i.test(p.name)) ?? self[0];
}

const asIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** シーン（ページ）群の台本を読み込み、キャラクター名・分岐先タイトルを解決する */
async function buildScenes(env: Env, user: User, scenes: { id: string; title: string; next?: string[] }[]) {
  const docs = await mapLimit(scenes, DOC_CONCURRENCY, (s) => loadDoc(env, user, s.id));
  const pageIds: string[] = [];
  const characterIds: string[] = [];
  for (const d of docs) {
    const refs = collectPageRefs(d);
    pageIds.push(...refs.pageIds);
    characterIds.push(...refs.characterIds);
  }
  const access = pageIds.length || characterIds.length ? await getAccessMap(env, user) : undefined;
  const titles = await titlesFor(env, user, [...pageIds, ...characterIds], access);
  const titleOf = (id: string) => titles.get(id)?.title;
  const out: SceneScript[] = scenes.map((s, i) => ({
    id: s.id,
    title: s.title,
    next: s.next,
    lines: extractScript(docs[i], { resolvePageTitle: titleOf }),
  }));
  for (const d of docs) d.destroy();
  return { scenes: applyCharacterNames(out, titleOf), titleOf };
}

type Format = "csv" | "tsv" | "json";
const parseFormat = (v: string | undefined): Format => (v === "tsv" || v === "json" ? v : "csv");

function filterFrom(c: Ctx): FilterOptions {
  return { speaker: (c.req.query("speaker") ?? "").trim().slice(0, 200) || undefined, characterId: (c.req.query("characterId") ?? "").trim().slice(0, 100) || undefined };
}

function respond(c: Ctx, scenes: SceneScript[], titleOf: (id: string) => string | undefined, source: { type: "page" | "database"; id: string; title: string }) {
  const t = c.get("t");
  const format = parseFormat(c.req.query("format"));
  const f = filterFrom(c);
  const header = c.req.query("header") === "en" ? "en" : "ja";
  const raw = c.req.query("raw") === "1";
  const base = t("{0}_台本", safeFileName(source.title || t("無題")) + (f.speaker ? `_${safeFileName(f.speaker)}` : ""));
  let body: string;
  let type: string;
  if (format === "json") {
    body = JSON.stringify(toEngineJson(scenes, source, f, titleOf), null, 2);
    type = "application/json; charset=utf-8";
  } else {
    const rows = toExportRows(scenes, f, titleOf);
    body = toDelimited(t, rows, { delimiter: format === "tsv" ? "\t" : ",", header, bom: c.req.query("bom") !== "0", sanitize: !raw });
    type = format === "tsv" ? "text/tab-separated-values; charset=utf-8" : "text/csv; charset=utf-8";
  }
  const headers: Record<string, string> = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (c.req.query("download") !== "0") headers["content-disposition"] = contentDisposition(`${base}.${format}`);
  return c.body(body, 200, headers);
}

/** データベースの対象シーン（sort_key 順。ids= で並び・対象を指定できる） */
async function databaseScenes(env: Env, user: User, dbId: string, idsParam: string | undefined) {
  const [rows, props] = await Promise.all([loadRows(env, dbId), loadProperties(env, dbId)]);
  const access = await getAccessMap(env, user);
  let list: DbRow[] = rows.filter((r) => atLeast(access.get(r.id) ?? "none", "view"));
  if (idsParam) {
    const byId = new Map(list.map((r) => [r.id, r]));
    list = [...new Set(idsParam.split(",").map((s) => s.trim()).filter(Boolean))].map((id) => byId.get(id)).filter((r): r is DbRow => !!r);
  }
  const rel = await flowRelation(env, dbId, props);
  const inDb = new Set(rows.map((r) => r.id));
  return list.slice(0, MAX_SCENES).map((r) => ({
    id: r.id,
    title: r.title,
    next: rel ? asIds(r.properties[rel.id]).filter((id) => inDb.has(id)) : [],
  }));
}

// ---------- 書き出し ----------
scenarioRoutes.get("/pages/:pageId/export", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("pageId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  if (r.row.type !== "doc") return c.json({ error: "not_a_document", message: t("ドキュメントのページだけ書き出せます") }, 400);
  let next: string[] = [];
  if (r.row.database_id) {
    const props = await loadProperties(c.env, r.row.database_id);
    const rel = await flowRelation(c.env, r.row.database_id, props);
    if (rel) next = asIds(parseJson<Record<string, unknown>>(r.row.properties, {})[rel.id]);
  }
  const { scenes, titleOf } = await buildScenes(c.env, user, [{ id: r.row.id, title: r.row.title, next }]);
  return respond(c, scenes, titleOf, { type: "page", id: r.row.id, title: r.row.title });
});

scenarioRoutes.get("/databases/:dbId/export", async (c) => {
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("dbId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  if (r.row.type !== "database") return c.json({ error: "not_a_database" }, 400);
  const list = await databaseScenes(c.env, user, r.row.id, c.req.query("ids"));
  const { scenes, titleOf } = await buildScenes(c.env, user, list);
  return respond(c, scenes, titleOf, { type: "database", id: r.row.id, title: r.row.title });
});

// ---------- 話者の一覧 ----------
scenarioRoutes.get("/pages/:pageId/speakers", async (c) => {
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("pageId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  if (r.row.type !== "doc") return c.json({ speakers: [] });
  const { scenes } = await buildScenes(c.env, user, [{ id: r.row.id, title: r.row.title }]);
  return c.json({ speakers: speakerStats(scenes) });
});

scenarioRoutes.get("/databases/:dbId/speakers", async (c) => {
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("dbId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  if (r.row.type !== "database") return c.json({ error: "not_a_database" }, 400);
  const list = await databaseScenes(c.env, user, r.row.id, c.req.query("ids"));
  const { scenes } = await buildScenes(c.env, user, list);
  return c.json({ speakers: speakerStats(scenes) });
});

// ---------- フロー: 本文のリンク（選択肢など） ----------
scenarioRoutes.get("/databases/:dbId/links", async (c) => {
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("dbId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  if (r.row.type !== "database") return c.json({ error: "not_a_database" }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT l.source_id AS source, l.target_id AS target
       FROM page_links l
       JOIN pages s ON s.id = l.source_id
       JOIN pages t ON t.id = l.target_id
      WHERE s.database_id = ?1 AND t.database_id = ?1
        AND s.archived_at IS NULL AND t.archived_at IS NULL
        AND l.source_id <> l.target_id`,
  )
    .bind(r.row.id)
    .all<{ source: string; target: string }>();
  return c.json(results.map((x) => ({ source: x.source, target: x.target })));
});

// ---------- エディタ用のコンテキスト ----------
const CHARACTER_RE = /キャラ|人物|登場|話者|キャスト|配役|character|cast|speaker|actor/i;

scenarioRoutes.get("/pages/:pageId/context", async (c) => {
  const user = c.get("user");
  const r = await requireView(c.env, user, c.req.param("pageId"));
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const page = r.row;
  const empty = { pageId: page.id, databaseId: null, databaseTitle: "", scenes: [], characters: null, sceneCharacterIds: [] };
  const dbId = page.database_id;
  if (!dbId) return c.json(empty);
  const dbRow = await getPageRow(c.env, dbId);
  if (!dbRow || dbRow.type !== "database") return c.json(empty);
  const access = await getAccessMap(c.env, user);
  const canView = (id: string) => atLeast(access.get(id) ?? "none", "view");
  if (!canView(dbId)) return c.json(empty);
  const [rows, props] = await Promise.all([loadRows(c.env, dbId), loadProperties(c.env, dbId)]);
  const scenes = rows.filter((x) => canView(x.id)).map((x) => ({ id: x.id, title: x.title, icon: x.icon }));

  // キャラクターDB: 別のデータベースへのリレーション（名前が「キャラ」「登場人物」などのものを優先）
  const rels = props.filter((p) => p.type === "relation" && p.config.relationDatabaseId && p.config.relationDatabaseId !== dbId);
  let characters: null | { databaseId: string; title: string; icon: string | null; propertyId: string; propertyName: string; rows: { id: string; title: string; icon: string | null }[] } = null;
  let sceneCharacterIds: string[] = [];
  if (rels.length) {
    const targets = new Map<string, PageRow>();
    for (const p of rels) {
      const id = p.config.relationDatabaseId!;
      if (targets.has(id)) continue;
      const t = await getPageRow(c.env, id);
      if (t && t.type === "database" && !t.archived_at && canView(id)) targets.set(id, t);
    }
    const usable = rels.filter((p) => targets.has(p.config.relationDatabaseId!));
    const pick = usable.find((p) => CHARACTER_RE.test(p.name) || CHARACTER_RE.test(targets.get(p.config.relationDatabaseId!)!.title)) ?? usable[0];
    if (pick) {
      const target = targets.get(pick.config.relationDatabaseId!)!;
      const charRows = (await loadRows(c.env, target.id)).filter((x) => canView(x.id));
      characters = {
        databaseId: target.id,
        title: target.title,
        icon: target.icon,
        propertyId: pick.id,
        propertyName: pick.name,
        rows: charRows.map((x) => ({ id: x.id, title: x.title, icon: x.icon })),
      };
      const known = new Set(charRows.map((x) => x.id));
      sceneCharacterIds = asIds(parseJson<Record<string, unknown>>(page.properties, {})[pick.id]).filter((id) => known.has(id));
    }
  }
  return c.json({ pageId: page.id, databaseId: dbId, databaseTitle: dbRow.title, scenes, characters, sceneCharacterIds });
});

scenarioRoutes.get("/titles", async (c) => {
  const user = c.get("user");
  const ids = (c.req.query("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 100);
  const map = await titlesFor(c.env, user, ids);
  return c.json([...map].map(([id, v]) => ({ id, ...v })));
});
