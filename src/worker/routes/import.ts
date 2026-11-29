import { Hono } from "hono";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { AppEnv, Env } from "../env";
import { H_USER } from "../env";
import type { PropertyConfig, PropertyType, User } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { getPageAccess } from "../access";
import { notify } from "../hub";
import { headerJson, newId, now } from "../lib/util";
import { docStub, getPageRow, insertPage } from "../lib/pages";
import { ftsInsertMany } from "../lib/fts";

/**
 * Notion などからの取り込み用 API。
 * ZIP の展開や Markdown の変換はブラウザ側で行い、ここでは作成と保存だけをまとめて行う
 * （無料プランの CPU 時間・クエリ数に収まるよう、行の作成は JSON 1 つを渡す一括 INSERT にする）。
 */
export const importRoutes = new Hono<AppEnv>();

const MAX_ITEMS = 200;
const PROPERTY_TYPES: PropertyType[] = [
  "title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person", "files",
];

async function requireEdit(env: Env, user: User, pageId: string) {
  const row = await getPageRow(env, pageId);
  if (!row) return "not_found" as const;
  const { access } = await getPageAccess(env, user, pageId);
  return atLeast(access, "edit") ? row : ("forbidden" as const);
}

interface BulkPage {
  id: string;
  parent: string | null;
  db: string | null;
  type: "doc" | "database";
  title: string;
  icon: string | null;
  sort: string;
  props: string;
  fw: number;
}

/** ページを JSON 1 つでまとめて作る（pages と検索インデックス） */
async function bulkInsert(env: Env, user: User, items: BulkPage[]) {
  if (!items.length) return;
  const t = now();
  const json = JSON.stringify(items);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pages (id, parent_id, database_id, type, title, icon, cover, sort_key, properties, is_template, full_width, created_by, updated_by, created_at, updated_at)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.parent'), json_extract(value, '$.db'), json_extract(value, '$.type'),
              json_extract(value, '$.title'), json_extract(value, '$.icon'), NULL, json_extract(value, '$.sort'), json_extract(value, '$.props'),
              0, json_extract(value, '$.fw'), ?, ?, ?, ?
       FROM json_each(?)`,
    ).bind(user.id, user.id, t, t, json),
    ...ftsInsertMany(env, json),
  ]);
}

async function lastSortKey(env: Env, parentId: string | null, databaseId: string | null) {
  const r = databaseId
    ? await env.DB.prepare("SELECT sort_key FROM pages WHERE database_id = ? ORDER BY sort_key DESC LIMIT 1").bind(databaseId).first<{ sort_key: string }>()
    : parentId
      ? await env.DB.prepare("SELECT sort_key FROM pages WHERE parent_id = ? AND database_id IS NULL ORDER BY sort_key DESC LIMIT 1").bind(parentId).first<{ sort_key: string }>()
      : await env.DB.prepare("SELECT sort_key FROM pages WHERE parent_id IS NULL AND database_id IS NULL ORDER BY sort_key DESC LIMIT 1").first<{ sort_key: string }>();
  return r?.sort_key ?? null;
}

const clean = (s: unknown, max = 500) => String(s ?? "").slice(0, max);
const cleanIcon = (s: unknown) => (typeof s === "string" && s.trim() ? s.trim().slice(0, 16) : null);

/**
 * ドキュメントページをまとめて作成。items は親→子の順に並べる。
 * 親は parentKey（同じリクエスト内で先に作るページ）か parentId（既存のページ）、どちらもなければ body.parentId 直下。
 */
importRoutes.post("/pages", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{
    parentId?: string | null;
    items: { key: string; parentKey?: string | null; parentId?: string | null; title?: string; icon?: string | null }[];
  }>();
  const items = (body.items ?? []).slice(0, MAX_ITEMS);
  // 既存の親ページは編集権限を確認（1リクエストで最大40種類まで）
  const existingParents = [...new Set(items.filter((i) => !i.parentKey).map((i) => i.parentId ?? body.parentId ?? null).filter((x): x is string => !!x))];
  if (existingParents.length > 40) return c.json({ error: "too many parents" }, 400);
  for (const pid of existingParents) {
    const r = await requireEdit(c.env, user, pid);
    if (typeof r === "string") return c.json({ error: r, parentId: pid }, r === "not_found" ? 404 : 403);
  }
  const ids: Record<string, string> = {};
  // 親ごとに並び順のキーを振る（既存の親は末尾に追加）
  const groupOf = (it: (typeof items)[number]) => (it.parentKey ? `k:${it.parentKey}` : `p:${it.parentId ?? body.parentId ?? ""}`);
  const counts = new Map<string, number>();
  for (const it of items) counts.set(groupOf(it), (counts.get(groupOf(it)) ?? 0) + 1);
  const keys = new Map<string, string[]>();
  for (const [g, n] of counts) {
    const start = g.startsWith("p:") ? await lastSortKey(c.env, g.slice(2) || null, null) : null;
    keys.set(g, generateNKeysBetween(start, null, n));
  }
  const rows: BulkPage[] = [];
  for (const it of items) {
    const parent = it.parentKey ? ids[it.parentKey] : (it.parentId ?? body.parentId ?? null);
    if (it.parentKey && !parent) continue; // 親が同じリクエスト内にない
    const id = newId();
    ids[it.key] = id;
    rows.push({ id, parent, db: null, type: "doc", title: clean(it.title), icon: cleanIcon(it.icon), sort: keys.get(groupOf(it))!.shift()!, props: "{}", fw: 0 });
  }
  await bulkInsert(c.env, user, rows);
  return c.json({ ids });
});

/** データベースを指定のプロパティで作成（テーブル＋ボード/カレンダーのビュー付き） */
importRoutes.post("/database", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const body = await c.req.json<{
    parentId: string | null;
    title?: string;
    icon?: string | null;
    properties: { name: string; type: PropertyType; config?: PropertyConfig }[];
  }>();
  if (body.parentId) {
    const r = await requireEdit(c.env, user, body.parentId);
    if (typeof r === "string") return c.json({ error: r }, r === "not_found" ? 404 : 403);
  }
  // プロパティ（タイトルはちょうど1つ・名前の重複なし）
  const seen = new Set<string>();
  const props: { id: string; name: string; type: PropertyType; config: PropertyConfig }[] = [];
  for (const p of body.properties ?? []) {
    if (!PROPERTY_TYPES.includes(p.type)) continue;
    if (p.type === "title" && props.some((x) => x.type === "title")) continue;
    let name = clean(p.name, 100).trim() || t("名前");
    while (seen.has(name)) name += "_";
    seen.add(name);
    props.push({ id: newId(), name, type: p.type, config: p.config ?? {} });
  }
  if (!props.some((p) => p.type === "title")) props.unshift({ id: newId(), name: seen.has(t("名前")) ? t("タイトル") : t("名前"), type: "title", config: {} });
  else props.sort((a, b) => Number(b.type === "title") - Number(a.type === "title"));

  const dbId = await insertPage(c.env, user, {
    type: "database",
    parentId: body.parentId ?? null,
    title: clean(body.title),
    icon: cleanIcon(body.icon),
    fullWidth: true,
  });
  const at = now();
  const sortKeys = generateNKeysBetween(null, null, props.length);
  const views: { id: string; name: string; type: string; config: string; sort: string }[] = [{ id: newId(), name: t("テーブル"), type: "table", config: "{}", sort: "" }];
  const group = props.find((p) => p.type === "status") ?? props.find((p) => p.type === "select");
  if (group) views.push({ id: newId(), name: t("ボード::ビュー"), type: "board", config: JSON.stringify({ groupBy: group.id }), sort: "" });
  const date = props.find((p) => p.type === "date");
  if (date) views.push({ id: newId(), name: t("カレンダー"), type: "calendar", config: JSON.stringify({ calendarBy: date.id }), sort: "" });
  let vk: string | null = null;
  for (const v of views) v.sort = vk = generateKeyBetween(vk, null);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at)
       SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.name'), json_extract(value, '$.type'), json_extract(value, '$.config'), json_extract(value, '$.sort'), ?
       FROM json_each(?)`,
    ).bind(dbId, at, JSON.stringify(props.map((p, i) => ({ id: p.id, name: p.name, type: p.type, config: JSON.stringify(p.config), sort: sortKeys[i] })))),
    c.env.DB.prepare(
      `INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at)
       SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.name'), json_extract(value, '$.type'), json_extract(value, '$.config'), json_extract(value, '$.sort'), ?
       FROM json_each(?)`,
    ).bind(dbId, at, JSON.stringify(views)),
  ]);
  return c.json({ id: dbId, properties: Object.fromEntries(props.map((p) => [p.name, p.id])) }, 201);
});

/** データベースの行をまとめて作成（properties はプロパティID → 値） */
importRoutes.post("/rows", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ databaseId: string; rows: { key: string; title?: string; icon?: string | null; properties?: Record<string, unknown> }[] }>();
  const r = await requireEdit(c.env, user, body.databaseId);
  if (typeof r === "string") return c.json({ error: r }, r === "not_found" ? 404 : 403);
  if (r.type !== "database") return c.json({ error: "not a database" }, 400);
  const items = (body.rows ?? []).slice(0, MAX_ITEMS);
  const keys = generateNKeysBetween(await lastSortKey(c.env, body.databaseId, body.databaseId), null, items.length);
  const ids: Record<string, string> = {};
  const rows: BulkPage[] = items.map((it, i) => {
    const id = newId();
    ids[it.key] = id;
    const props = JSON.stringify(it.properties ?? {});
    return {
      id,
      parent: body.databaseId,
      db: body.databaseId,
      type: "doc",
      title: clean(it.title),
      icon: cleanIcon(it.icon),
      sort: keys[i],
      props: props.length > 200_000 ? "{}" : props,
      fw: 0,
    };
  });
  await bulkInsert(c.env, user, rows);
  return c.json({ ids });
});

/** 本文（BlockNote の Yjs 更新）を空のページに書き込む */
importRoutes.post("/pages/:id/content", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requireEdit(c.env, user, id);
  if (typeof r === "string") return c.json({ error: r }, r === "not_found" ? 404 : 403);
  if (r.type !== "doc") return c.json({ error: "not a document" }, 400);
  const body = await c.req.arrayBuffer();
  if (body.byteLength > 1_500_000) return c.json({ error: t("本文が大きすぎます") }, 413);
  const stub = await docStub(c.env, id);
  const res = await stub.fetch("https://do/init", { method: "POST", body, headers: { [H_USER]: headerJson(user) } });
  return c.json({ ok: res.ok }, res.ok ? 200 : 500);
});

/** 取り込み完了（サイドバー・データベースを更新させる） */
importRoutes.post("/finish", async (c) => {
  const body = await c.req.json<{ databaseIds?: string[] }>().catch(() => ({}) as { databaseIds?: string[] });
  await notify(c.env, { type: "pages" });
  for (const id of (body.databaseIds ?? []).slice(0, 50)) await notify(c.env, { type: "database", databaseId: id });
  return c.json({ ok: true });
});
