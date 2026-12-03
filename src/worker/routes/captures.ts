/**
 * 取り込み API（/api/captures）: 選んだ文章をデータベースの決まった場所に入れる。
 * 保存の中身は lib/capture.ts（Slack からも同じ処理を通す）。
 */
import { Hono } from "hono";
import { z } from "zod";
import { BODY, CAPTURE_TYPES, TITLE, type CaptureDatabase, type CapturePreset } from "../../shared/capture";
import type { AppEnv, Env } from "../env";
import type { PropertyConfig, PropertyType, User } from "../../shared/types";
import { getAccessMap } from "../access";
import { CaptureError, listCaptures, performCapture, undoCapture } from "../lib/capture";
import { pageFor } from "../lib/writes";
import { newId, parseJson } from "../lib/util";
import { loadProperties } from "./databases";

export const captureRoutes = new Hono<AppEnv>();

const id = z.string().min(1).max(128);
const source = z.object({
  kind: z.enum(["doc", "chat", "slack", "web", "ai"]),
  ref: z.string().min(1).max(500),
  url: z.string().max(2000).nullish(),
  label: z.string().max(300).nullish(),
});
const target = z.object({
  databaseId: id,
  rowId: id.nullish(),
  propertyId: z.string().min(1).max(128),
  mode: z.enum(["set", "append"]).optional(),
});
const captureBody = z.object({
  requestId: z.string().min(8).max(128),
  text: z.string().max(25_000),
  source,
  target,
  title: z.string().max(500).nullish(),
  values: z.record(z.string(), z.unknown()).nullish(),
});

captureRoutes.onError((err, c) => {
  if (err instanceof CaptureError) return c.json({ error: err.message }, err.status);
  throw err;
});

captureRoutes.post("/", async (c) => {
  const parsed = captureBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  return c.json(await performCapture(c.env, c.get("user"), parsed.data, c.get("t")), 201);
});

captureRoutes.post("/:id/undo", async (c) => {
  await undoCapture(c.env, c.get("user"), c.req.param("id"), c.get("t"));
  return c.json({ ok: true });
});

/** ?pageId= ならその行の出典、?source= ならその出どころ（チャンネルなど）から入れたもの */
captureRoutes.get("/", async (c) => {
  const user = c.get("user");
  const pageId = c.req.query("pageId");
  const prefix = c.req.query("source");
  if (pageId) {
    const r = await pageFor(c.env, user, pageId, "view");
    if ("error" in r) return c.json({ error: "not_found" }, 404);
    return c.json(await listCaptures(c.env, user, { pageId }));
  }
  // 出どころはチャンネルの中など、見られるページの中のものだけ
  const m = /^(chat|doc):([^:]+):$/.exec(prefix ?? "");
  if (!m) return c.json({ error: "invalid_request" }, 400);
  const r = await pageFor(c.env, user, m[2], "view");
  if ("error" in r) return c.json({ error: "not_found" }, 404);
  return c.json(await listCaptures(c.env, user, { sourcePrefix: prefix! }));
});

/** 保存先の候補: 行を足せるデータベースと、入れられる項目 */
captureRoutes.get("/databases", async (c) => {
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean).slice(0, 20);
  return c.json(await listCaptureDatabases(c.env, c.get("user"), c.req.query("q") ?? "", ids));
});

/** 既存の行を探す（タイトルの部分一致・新しい順） */
captureRoutes.get("/rows", async (c) => {
  const rows = await listCaptureRows(c.env, c.get("user"), c.req.query("databaseId") ?? "", c.req.query("q") ?? "");
  return rows ? c.json(rows) : c.json({ error: "not_found" }, 404);
});

// ---------- よく使う保存先（プリセット） ----------

captureRoutes.get("/presets", async (c) => c.json(await listCapturePresets(c.env, c.get("user"))));

const presetBody = z.object({
  name: z.string().trim().min(1).max(100),
  shared: z.boolean().optional(),
  databaseId: id,
  rowId: id.nullish(),
  propertyId: z.string().min(1).max(128),
  mode: z.enum(["set", "append"]).optional(),
  defaults: z.record(z.string(), z.unknown()).optional(),
});

captureRoutes.post("/presets", async (c) => {
  const user = c.get("user");
  const t = c.get("t");
  const parsed = presetBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const b = parsed.data;
  const db = await pageFor(c.env, user, b.databaseId, "edit");
  if ("error" in db || db.row.type !== "database") return c.json({ error: t("データベースが見つかりません") }, 404);
  const props = await loadProperties(c.env, b.databaseId);
  if (b.propertyId !== TITLE && b.propertyId !== BODY && !props.some((p) => p.id === b.propertyId)) return c.json({ error: t("この項目には入れられません") }, 400);
  if (b.rowId) {
    const row = await pageFor(c.env, user, b.rowId, "edit");
    if ("error" in row || row.row.database_id !== b.databaseId) return c.json({ error: t("行が見つかりません") }, 404);
  }
  const defaults = Object.fromEntries(Object.entries(b.defaults ?? {}).filter(([k]) => props.some((p) => p.id === k && p.type !== "title")));
  const pid = newId();
  await c.env.DB.prepare(
    "INSERT INTO capture_presets (id, owner_id, created_by, name, database_id, row_id, property_id, mode, defaults, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(pid, b.shared ? null : user.id, user.id, b.name, b.databaseId, b.rowId ?? null, b.propertyId, b.mode ?? "set", JSON.stringify(defaults), Date.now())
    .run();
  return c.json({ id: pid }, 201);
});

captureRoutes.delete("/presets/:id", async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare("SELECT owner_id, created_by FROM capture_presets WHERE id = ?").bind(c.req.param("id")).first<{ owner_id: string | null; created_by: string }>();
  if (!row) return c.json({ ok: true });
  // 自分の分と、自分が作った共有の分（管理者はすべての共有の分）を消せる
  if (row.owner_id !== user.id && row.created_by !== user.id && !(row.owner_id === null && user.role === "admin")) return c.json({ error: "forbidden" }, 403);
  await c.env.DB.prepare("DELETE FROM capture_presets WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});


// ---------- 画面と Slack で共用する一覧 ----------
const likeOf = (q: string) => `%${q.trim().slice(0, 100).replace(/[%_\\]/g, (s) => "\\" + s)}%`;
const writable = (a: string | undefined) => a === "edit" || a === "full";

/** 行を足せるデータベース（ids は先頭に並べる） */
export async function listCaptureDatabases(env: Env, user: User, q: string, ids: string[] = []): Promise<CaptureDatabase[]> {
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.title, d.icon, p.title AS parent_title FROM pages d LEFT JOIN pages p ON p.id = d.parent_id
     WHERE d.type = 'database' AND d.archived_at IS NULL AND d.is_template = 0 AND d.database_id IS NULL
       AND (d.title LIKE ? ESCAPE '\\' OR d.id IN (SELECT value FROM json_each(?)))
     ORDER BY d.id IN (SELECT value FROM json_each(?)) DESC, d.updated_at DESC LIMIT 60`,
  )
    .bind(likeOf(q), JSON.stringify(ids), JSON.stringify(ids))
    .all<{ id: string; title: string; icon: string | null; parent_title: string | null }>();
  const access = await getAccessMap(env, user);
  const usable = results.filter((r) => writable(access.get(r.id))).slice(0, 30);
  if (!usable.length) return [];
  // 項目はまとめて 1 回で読む
  const { results: props } = await env.DB.prepare(
    "SELECT id, database_id, name, type, config FROM db_properties WHERE database_id IN (SELECT value FROM json_each(?)) ORDER BY sort_key",
  )
    .bind(JSON.stringify(usable.map((r) => r.id)))
    .all<{ id: string; database_id: string; name: string; type: PropertyType; config: string }>();
  return usable.map((r) => ({
    id: r.id,
    title: r.title,
    icon: r.icon,
    parentTitle: r.parent_title,
    properties: props
      .filter((p) => p.database_id === r.id && CAPTURE_TYPES.has(p.type))
      .map((p) => ({ id: p.id, name: p.name, type: p.type, config: parseJson<PropertyConfig>(p.config, {}) })),
  }));
}

/** データベースの中の、入れられる行（見られないデータベースなら null） */
export async function listCaptureRows(env: Env, user: User, databaseId: string, q: string) {
  const r = await pageFor(env, user, databaseId, "view");
  if ("error" in r) return null;
  const { results } = await env.DB.prepare(
    "SELECT id, title, icon FROM pages WHERE database_id = ? AND archived_at IS NULL AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 40",
  )
    .bind(databaseId, likeOf(q))
    .all<{ id: string; title: string; icon: string | null }>();
  const access = await getAccessMap(env, user);
  return results.filter((row) => writable(access.get(row.id))).slice(0, 20);
}

interface PresetRow {
  id: string;
  owner_id: string | null;
  created_by: string;
  name: string;
  database_id: string;
  row_id: string | null;
  property_id: string;
  mode: string;
  defaults: string;
  created_at: number;
  db_title: string | null;
  db_icon: string | null;
  row_title: string | null;
}

/** 自分の分と全員で使う分のプリセット（入れる権限のあるものだけ） */
export async function listCapturePresets(env: Env, user: User): Promise<CapturePreset[]> {
  const { results } = await env.DB.prepare(
    `SELECT cp.*, d.title AS db_title, d.icon AS db_icon, r.title AS row_title FROM capture_presets cp
     JOIN pages d ON d.id = cp.database_id AND d.archived_at IS NULL
     LEFT JOIN pages r ON r.id = cp.row_id
     WHERE cp.owner_id = ? OR cp.owner_id IS NULL ORDER BY cp.owner_id IS NULL, cp.created_at LIMIT 100`,
  )
    .bind(user.id)
    .all<PresetRow>();
  const access = await getAccessMap(env, user);
  return results
    .filter((p) => writable(access.get(p.row_id ?? p.database_id)))
    .map((p) => ({
      id: p.id,
      name: p.name,
      shared: p.owner_id === null,
      databaseId: p.database_id,
      databaseTitle: p.db_title ?? "",
      databaseIcon: p.db_icon,
      rowId: p.row_id,
      rowTitle: p.row_title,
      propertyId: p.property_id,
      mode: p.mode === "append" ? "append" : "set",
      defaults: parseJson(p.defaults, {}),
      mine: p.created_by === user.id,
    }));
}
