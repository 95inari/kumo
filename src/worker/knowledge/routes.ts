/**
 * ナレッジの自動まとめの API。
 *   /api/admin/knowledge       設定・まとめる元・実行の記録（管理者）
 *   /api/knowledge/tokens      会議メモを送る Apps Script 用のトークンを発行（ログイン中のユーザー）
 *   /api/knowledge/ingest      会議メモを受け取る（Apps Script から。Bearer トークン）
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { resolveAllowedRole, toUser, type UserRow } from "../auth";
import type { AppEnv } from "../env";
import { isTimeZone } from "../lib/time";
import { setSetting } from "../lib/settings";
import { newId, randomToken, sha256 } from "../lib/util";
import { pageFor } from "../lib/writes";
import { slackApi, slackConfigured } from "../slack/client";
import { llmConfigured } from "./llm";
import { knowledgeSettings, runKnowledgeSource } from "./run";
import { KNOWLEDGE_MODELS, type KnowledgeSettings, type KnowledgeSource } from "./types";

const INGEST_PREFIX = "kumo_ing_";
const originOf = (c: Context<AppEnv>) => new URL(c.env.APP_URL || c.req.url).origin;

// ---------- 管理者 ----------
export const knowledgeAdminRoutes = new Hono<AppEnv>();

knowledgeAdminRoutes.get("/", async (c) => {
  const env = c.env;
  const { results: sources } = await env.DB.prepare(
    `SELECT s.*, d.title AS db_title, td.title AS task_db_title, ch.title AS chat_title, u.name AS owner_name FROM knowledge_sources s
     LEFT JOIN pages d ON d.id = s.database_id LEFT JOIN pages td ON td.id = s.task_database_id
     LEFT JOIN pages ch ON s.kind = 'chat' AND ch.id = s.ref LEFT JOIN users u ON u.id = s.owner_id ORDER BY s.created_at`,
  ).all<KnowledgeSource & { db_title: string | null; task_db_title: string | null; chat_title: string | null; owner_name: string | null }>();
  const { results: runs } = await env.DB.prepare("SELECT * FROM knowledge_runs ORDER BY started_at DESC LIMIT 20").all();
  const pending = await env.DB.prepare("SELECT count(*) AS n FROM knowledge_inbox WHERE processed_at IS NULL").first<number>("n");
  return c.json({
    settings: await knowledgeSettings(env),
    models: KNOWLEDGE_MODELS,
    llm: llmConfigured(env),
    fake: env.KNOWLEDGE_LLM === "fake",
    slack: slackConfigured(env),
    pendingNotes: pending ?? 0,
    sources: sources.map((s) => ({
      id: s.id,
      kind: s.kind,
      ref: s.ref,
      label: s.kind === "chat" ? (s.chat_title ?? s.label) : s.label,
      databaseId: s.database_id,
      databaseTitle: s.db_title,
      taskDatabaseId: s.task_database_id,
      taskDatabaseTitle: s.task_db_title,
      mode: s.mode,
      enabled: !!s.enabled,
      owner: s.owner_name,
      lastRunAt: s.last_run_at,
      lastError: s.last_error,
    })),
    runs,
  });
});

const settingsBody = z.object({
  summarizer: z.enum(["external", "builtin"]),
  enabled: z.boolean(),
  model: z.enum(KNOWLEDGE_MODELS),
  hour: z.number().int().min(0).max(23),
  timezone: z.string().max(64),
  emoji: z.string().trim().min(1).max(16),
});

knowledgeAdminRoutes.put("/", async (c) => {
  const parsed = settingsBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const b = parsed.data;
  const settings: KnowledgeSettings = { ...b, timezone: isTimeZone(b.timezone) ? b.timezone : "", origin: originOf(c) };
  await setSetting(c.env, "knowledge", settings, c.get("user").id);
  return c.json({ ok: true });
});

const sourceBody = z.object({
  kind: z.enum(["chat", "slack", "meet"]),
  ref: z.string().trim().max(128).optional(),
  label: z.string().trim().max(200).optional(),
  databaseId: z.string().min(1).max(128),
  taskDatabaseId: z.string().min(1).max(128).nullish(),
  mode: z.enum(["threads", "flagged", "all"]).optional(),
});

knowledgeAdminRoutes.post("/sources", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const parsed = sourceBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const b = parsed.data;
  const db = await pageFor(c.env, user, b.databaseId, "edit");
  if ("error" in db || db.row.type !== "database") return c.json({ error: t("データベースが見つかりません") }, 400);
  if (b.taskDatabaseId) {
    const tdb = await pageFor(c.env, user, b.taskDatabaseId, "edit");
    if ("error" in tdb || tdb.row.type !== "database") return c.json({ error: t("データベースが見つかりません") }, 400);
  }
  let ref = b.ref ?? "";
  if (b.kind === "chat") {
    const ch = await pageFor(c.env, user, ref, "view");
    // ダイレクトメッセージはまとめない（相手の人もいるため）
    if ("error" in ch || ch.row.type !== "chat" || ch.row.dm) return c.json({ error: t("チャンネルが見つかりません") }, 400);
  } else if (b.kind === "slack") {
    if (!/^[CG][A-Z0-9]{6,}$/.test(ref)) return c.json({ error: t("Slack のチャンネル ID（C から始まる）を入れてください") }, 400);
  } else {
    ref = "*";
  }
  const id = newId();
  // Slack は、いまより前の分はまとめない（最初の回は直近 1 日分から）
  const cursor = b.kind === "slack" ? String((Date.now() - 86400e3) / 1000) : null;
  await c.env.DB.prepare(
    "INSERT INTO knowledge_sources (id, kind, ref, label, database_id, task_database_id, mode, owner_id, cursor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, b.kind, ref, b.label ?? "", b.databaseId, b.taskDatabaseId ?? null, b.mode ?? (b.kind === "meet" ? "all" : "threads"), user.id, cursor, Date.now())
    .run();
  return c.json({ id }, 201);
});

knowledgeAdminRoutes.patch("/sources/:id", async (c) => {
  const body = await c.req.json<{ enabled?: boolean; mode?: string }>().catch(() => null);
  if (!body) return c.json({ error: "invalid_request" }, 400);
  if (body.mode && !["threads", "flagged", "all"].includes(body.mode)) return c.json({ error: "invalid_request" }, 400);
  await c.env.DB.prepare("UPDATE knowledge_sources SET enabled = coalesce(?, enabled), mode = coalesce(?, mode) WHERE id = ?")
    .bind(body.enabled === undefined ? null : Number(body.enabled), body.mode ?? null, c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

knowledgeAdminRoutes.delete("/sources/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM knowledge_sources WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

/** 今すぐまとめる（終わるまで待って結果を返す） */
knowledgeAdminRoutes.post("/sources/:id/run", async (c) => {
  const source = await c.env.DB.prepare("SELECT * FROM knowledge_sources WHERE id = ?").bind(c.req.param("id")).first<KnowledgeSource>();
  if (!source) return c.json({ error: "not_found" }, 404);
  const settings = await knowledgeSettings(c.env);
  return c.json(await runKnowledgeSource(c.env, source, { ...settings, origin: settings.origin || originOf(c) }, { immediate: true }));
});

/** Kumo の Slack アプリが入っているチャンネル */
knowledgeAdminRoutes.get("/slack-channels", async (c) => {
  if (!slackConfigured(c.env)) return c.json([]);
  const r = await slackApi<{ channels?: { id: string; name: string }[] }>(c.env, "users.conversations", { types: "public_channel,private_channel", exclude_archived: "true", limit: "200" });
  return c.json((r.channels ?? []).map((ch) => ({ id: ch.id, name: ch.name })));
});

// ---------- 会議メモの受け取り ----------
export const knowledgeUserRoutes = new Hono<AppEnv>();

/** 会議メモを送る Apps Script 用のトークン（送信だけに使える。1 年） */
knowledgeUserRoutes.post("/tokens", async (c) => {
  const t = c.get("t");
  const token = INGEST_PREFIX + randomToken();
  const id = newId();
  const expiresAt = Date.now() + 365 * 86400e3;
  await c.env.DB.prepare("INSERT INTO mcp_tokens (id, token_hash, user_id, name, can_write, expires_at, scope) VALUES (?, ?, ?, ?, 0, ?, 'ingest')")
    .bind(id, await sha256(token), c.get("user").id, t("会議メモの送信（Apps Script）"), expiresAt)
    .run();
  return c.json({ id, token, expiresAt, endpoint: `${originOf(c)}/api/knowledge/ingest` }, 201);
});

const ingestBody = z.object({
  key: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300),
  url: z.url().max(2000).nullish(),
  text: z.string().min(1).max(200_000),
  at: z.number().int().positive().optional(),
});

/** Apps Script から会議メモを受け取る（認証は Authorization: Bearer kumo_ing_…） */
export async function ingestHandler(c: Context<AppEnv>) {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token.startsWith(INGEST_PREFIX)) return c.json({ error: "unauthorized" }, 401);
  const rec = await c.env.DB.prepare("SELECT user_id FROM mcp_tokens WHERE token_hash = ? AND scope = 'ingest' AND expires_at > ?").bind(await sha256(token), Date.now()).first<string>("user_id");
  const row = rec ? await c.env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(rec).first<UserRow>() : null;
  if (!row || !(await resolveAllowedRole(c.env, row.email))) return c.json({ error: "unauthorized" }, 401);
  const parsed = ingestBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
  const b = parsed.data;
  const user = toUser(row);
  await c.env.DB.prepare(
    `INSERT INTO knowledge_inbox (id, user_id, kind, key, title, url, body, occurred_at, created_at) VALUES (?, ?, 'meet', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, kind, key) DO UPDATE SET title = excluded.title, url = excluded.url, body = excluded.body, occurred_at = excluded.occurred_at
     WHERE knowledge_inbox.processed_at IS NULL`,
  )
    .bind(newId(), user.id, b.key, b.title, b.url ?? null, b.text, b.at ?? Date.now(), Date.now())
    .run();
  return c.json({ ok: true });
}
