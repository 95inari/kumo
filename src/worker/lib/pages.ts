import { roomName } from "./workspaces";
import { generateKeyBetween } from "fractional-indexing";
import { getServerByName } from "partyserver";
import type { Env } from "../env";
import { H_USER } from "../env";
import type { Access, Page, PageSummary, PageType, User } from "../../shared/types";
import { headerJson, newId, now, parseJson } from "./util";
import { ftsUpsert } from "./fts";

export interface PageRow {
  id: string;
  parent_id: string | null;
  database_id: string | null;
  type: PageType;
  title: string;
  icon: string | null;
  cover: string | null;
  sort_key: string;
  properties: string;
  is_template: number;
  full_width: number;
  restricted: number;
  default_access: string;
  share_token: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  archived_by: string | null;
  char_count?: number;
  /** 1 = ダイレクトメッセージ */
  dm?: number;
}

export const toSummary = (r: PageRow, access: Access): PageSummary => ({
  id: r.id,
  parentId: r.parent_id,
  databaseId: r.database_id,
  type: r.type,
  title: r.title,
  icon: r.icon,
  sortKey: r.sort_key,
  isTemplate: !!r.is_template,
  access,
  updatedAt: r.updated_at,
});

export const toPage = (r: PageRow, access: Access): Page => ({
  ...toSummary(r, access),
  cover: r.cover,
  properties: parseJson(r.properties, {}),
  fullWidth: !!r.full_width,
  restricted: !!r.restricted,
  defaultAccess: r.default_access as Access,
  shareToken: access === "full" ? r.share_token : r.share_token ? "enabled" : null,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  createdAt: r.created_at,
  archivedAt: r.archived_at,
  ...(r.dm ? { dm: true } : {}),
});

export async function getPageRow(env: Env, id: string): Promise<PageRow | null> {
  return env.DB.prepare("SELECT * FROM pages WHERE id = ?").bind(id).first<PageRow>();
}

/** 兄弟の末尾（または指定位置）の sort_key を作る */
export async function sortKeyFor(
  env: Env,
  parentId: string | null,
  opts: { afterId?: string | null; beforeId?: string | null; databaseId?: string | null } = {},
): Promise<string> {
  const scopeSql = opts.databaseId
    ? "database_id = ?"
    : parentId
      ? "parent_id = ? AND database_id IS NULL"
      : "parent_id IS NULL AND database_id IS NULL";
  const scopeArg = opts.databaseId ?? parentId;
  const bind = (sql: string, ...args: unknown[]) => {
    const stmt = env.DB.prepare(sql);
    return scopeArg != null ? stmt.bind(scopeArg, ...args) : stmt.bind(...args);
  };
  if (opts.afterId) {
    const after = await getPageRow(env, opts.afterId);
    if (after) {
      const next = await bind(`SELECT sort_key FROM pages WHERE ${scopeSql} AND sort_key > ? ORDER BY sort_key LIMIT 1`, after.sort_key).first<{ sort_key: string }>();
      return generateKeyBetween(after.sort_key, next?.sort_key ?? null);
    }
  }
  if (opts.beforeId) {
    const before = await getPageRow(env, opts.beforeId);
    if (before) {
      const prev = await bind(`SELECT sort_key FROM pages WHERE ${scopeSql} AND sort_key < ? ORDER BY sort_key DESC LIMIT 1`, before.sort_key).first<{ sort_key: string }>();
      return generateKeyBetween(prev?.sort_key ?? null, before.sort_key);
    }
  }
  const last = await bind(`SELECT sort_key FROM pages WHERE ${scopeSql} ORDER BY sort_key DESC LIMIT 1`).first<{ sort_key: string }>();
  return generateKeyBetween(last?.sort_key ?? null, null);
}

export async function insertPage(
  env: Env,
  user: User,
  p: {
    id?: string;
    bodyIndex?: { text: string; charCount: number };
    type: PageType;
    parentId: string | null;
    databaseId?: string | null;
    title?: string;
    icon?: string | null;
    cover?: string | null;
    properties?: Record<string, unknown>;
    sortKey?: string;
    isTemplate?: boolean;
    fullWidth?: boolean;
    /** ダイレクトメッセージ（参加者だけが見られる） */
    dm?: boolean;
  },
  extraStatements: D1PreparedStatement[] = [],
): Promise<string> {
  const id = p.id ?? newId();
  const t = now();
  const sortKey = p.sortKey ?? (await sortKeyFor(env, p.parentId, { databaseId: p.databaseId }));
  const insert = env.DB.prepare(
    `INSERT INTO pages (id, parent_id, database_id, type, title, icon, cover, sort_key, properties, is_template, full_width, created_by, updated_by, created_at, updated_at, char_count, dm)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      p.parentId,
      p.databaseId ?? null,
      p.type,
      p.title ?? "",
      p.icon ?? null,
      p.cover ?? null,
      sortKey,
      JSON.stringify(p.properties ?? {}),
      p.isTemplate ? 1 : 0,
      p.fullWidth || p.type === "database" ? 1 : 0,
      user.id,
      user.id,
      t,
      t,
      p.bodyIndex?.charCount ?? 0,
      p.dm ? 1 : 0,
    );
  await env.DB.batch([insert, ...ftsUpsert(env, id, p.title ?? "", p.bodyIndex?.text ?? ""), ...extraStatements]);
  return id;
}

/** ページと子孫のIDをまとめて取得 */
export async function subtreeIds(env: Env, rootId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE t(id, depth) AS (
       SELECT id, 0 FROM pages WHERE id = ?
       UNION ALL SELECT p.id, t.depth + 1 FROM pages p JOIN t ON p.parent_id = t.id WHERE t.depth < 64
     ) SELECT id FROM t`,
  )
    .bind(rootId)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export async function docStub(env: Env, pageId: string) {
  return getServerByName(env.DocRoom, roomName(env, pageId));
}
export async function boardStub(env: Env, pageId: string) {
  return getServerByName(env.BoardRoom, roomName(env, pageId));
}

/** 本文（ドキュメント/ボード）を別ページへコピー */
export async function copyContent(env: Env, from: PageRow, toId: string, user: User) {
  const headers = { [H_USER]: headerJson(user) };
  if (from.type === "doc") {
    const src = await docStub(env, from.id);
    const state = await (await src.fetch("https://do/state", { headers })).arrayBuffer();
    const dst = await docStub(env, toId);
    await dst.fetch("https://do/init", { method: "POST", body: state, headers });
  } else if (from.type === "board") {
    const src = await boardStub(env, from.id);
    const state = await (await src.fetch("https://do/state", { headers })).arrayBuffer();
    const dst = await boardStub(env, toId);
    await dst.fetch("https://do/init", { method: "POST", body: state, headers });
  }
}

/** データベースのプロパティ・ビューをコピーし、旧ID→新IDの対応を返す */
export async function copyDatabaseSchema(env: Env, fromDbId: string, toDbId: string): Promise<Map<string, string>> {
  const idMap = new Map<string, string>();
  const props = await env.DB.prepare("SELECT * FROM db_properties WHERE database_id = ?").bind(fromDbId).all<Record<string, unknown>>();
  const views = await env.DB.prepare("SELECT * FROM db_views WHERE database_id = ?").bind(fromDbId).all<Record<string, unknown>>();
  for (const p of props.results) idMap.set(p.id as string, newId());
  const remap = (s: string) => {
    let out = s;
    for (const [a, b] of idMap) out = out.split(a).join(b);
    return out;
  };
  const stmts = [
    ...props.results.map((p) =>
      env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
        idMap.get(p.id as string),
        toDbId,
        p.name,
        p.type,
        remap(p.config as string),
        p.sort_key,
        now(),
      ),
    ),
    ...views.results.map((v) =>
      env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
        newId(),
        toDbId,
        v.name,
        v.type,
        remap(v.config as string),
        v.sort_key,
        now(),
      ),
    ),
  ];
  if (stmts.length) await env.DB.batch(stmts);
  return idMap;
}

export function remapProperties(props: string, idMap: Map<string, string>): Record<string, unknown> {
  const obj = parseJson<Record<string, unknown>>(props, {});
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[idMap.get(k) ?? k] = v;
  return out;
}
