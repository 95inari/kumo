import { Hono } from "hono";
import { getServerByName } from "partyserver";
import type { AppEnv, Env } from "./env";
import { H_ACCESS, H_SESSION, H_SHARE, H_USER } from "./env";
import type { Access, User } from "../shared/types";
import { authRoutes, googleCallbackWorkspace, readSession, requireAdmin, requireAuth } from "./auth";
import { isWorkspaceId, workspaceIdFromPath, workspacePrefix } from "../shared/workspace";
import { findWorkspace, roomName, workspaceEnv } from "./lib/workspaces";
import { getPageAccess } from "./access";
import { headerJson } from "./lib/util";
import { canViewWithShareToken } from "./lib/share";
import { pageRoutes } from "./routes/pages";
import { adminRoutes } from "./routes/admin";
import { fileServeRoutes, fileUploadRoutes } from "./routes/files";
import { publicRoutes } from "./routes/public";
import { databaseRoutes } from "./routes/databases";
import { scenarioRoutes } from "./routes/scenario";
import { taskRoutes } from "./routes/tasks";
import { templateRoutes } from "./routes/templates";
import { importRoutes } from "./routes/import";
import { captureRoutes } from "./routes/captures";
import { chatRoutes } from "./routes/chat";
import { runScheduled } from "./cron";
import { blockGuard, pruneSecurity } from "./security";
import { requestLocale, translator } from "./i18n";
import { demoGuard, demoRoutes } from "./demo";
import { connectionRoutes, mcpRoutes } from "./mcp/auth";
import { ingestHandler, knowledgeAdminRoutes, knowledgeUserRoutes } from "./knowledge/routes";
import { guestAdminRoutes, guestGuard } from "./guests";
import { notifyRoutes } from "./notify";
import { teamRoutes } from "./routes/teams";

export { DocRoom } from "./do/DocRoom";
// ボードの部屋は Excalidraw 版で BoardRoomV2 に改名（以前の tldraw 版のインスタンスを確実に入れ替えるため。データは移行で引き継ぐ）
export { BoardRoom as BoardRoomV2 } from "./do/BoardRoom";
export { WorkspaceHub } from "./do/WorkspaceHub";
export { ChatRoom } from "./do/ChatRoom";
export { WorkspaceData } from "./do/WorkspaceData";

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_error", message: err.message }, 500);
});

// このリクエストの言語（エラーや、サーバーで作る文言の言語）
app.use("*", async (c, next) => {
  const locale = requestLocale(c.req.raw);
  c.set("locale", locale);
  c.set("t", translator(locale));
  await next();
});

// ブロックされた IP・端末・国からのアクセスはここで止める（API・ログイン・WebSocket・ファイルすべて）
app.use("*", blockGuard);

app.route("/", mcpRoutes);
app.route("/auth/demo", demoRoutes);
app.route("/auth", authRoutes);
app.route("/files", fileServeRoutes);
app.route("/api/public", publicRoutes);
// 会議メモの受け取り（Apps Script からトークンで。ログインのセッションは使わない）
app.post("/api/knowledge/ingest", demoGuard, ingestHandler);

const api = new Hono<AppEnv>();
api.use("*", requireAuth);
// 外部ゲストは、許可した API だけ（それ以外はすべて 403。guests.ts）
api.use("*", guestGuard);
// デモモードでは、アップロード・取り込み・Web 公開・権限の変更を止める（ふつうの Kumo では何もしない）
for (const path of ["/files", "/files/*", "/import/*", "/pages/:id/share", "/pages/:id/permissions"]) api.use(path, demoGuard);
api.use("/admin/*", requireAdmin);
api.route("/admin/knowledge", knowledgeAdminRoutes);
api.route("/admin/guests", guestAdminRoutes);
api.route("/admin", adminRoutes);
api.route("/files", fileUploadRoutes);
api.route("/databases", databaseRoutes);
api.route("/scenario", scenarioRoutes);
api.route("/tasks", taskRoutes);
api.route("/templates", templateRoutes);
api.route("/import", importRoutes);
api.route("/captures", captureRoutes);
api.route("/chat", chatRoutes);
api.route("/notify", notifyRoutes);
api.use("/teams/*", demoGuard);
api.route("/teams", teamRoutes);
api.use("/knowledge/*", demoGuard);
api.route("/knowledge", knowledgeUserRoutes);
api.route("/ai/connections", connectionRoutes);
api.route("/", pageRoutes);
app.route("/api", api);

// ---------- WebSocket（認証・権限チェック後に Durable Object へ中継） ----------
/** 別サイトからの WebSocket 接続（CSWSH）を拒否 */
function sameOrigin(env: Env, req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // ブラウザ以外（テストスクリプト等）
  const expected = env.APP_URL?.replace(/\/$/, "") || new URL(req.url).origin;
  return origin === expected || origin === new URL(req.url).origin;
}

async function resolveWsAccess(
  env: Env,
  req: Request,
  pageId: string,
): Promise<Identity | Response> {
  if (!sameOrigin(env, req)) return new Response("forbidden origin", { status: 403 });
  const share = new URL(req.url).searchParams.get("share");
  if (share) {
    if (!(await canViewWithShareToken(env, share, pageId))) return new Response("forbidden", { status: 403 });
    return { user: null, access: "view", sessionId: null, share };
  }
  const session = await readSession(env, req.headers.get("cookie"));
  if (!session) return new Response("unauthorized", { status: 401 });
  const { access, exists, archived } = await getPageAccess(env, session.user, pageId);
  if (!exists || access === "none") return new Response("forbidden", { status: 403 });
  // ゴミ箱のページは閲覧のみ
  return { user: session.user, access: archived && access !== "view" ? "view" : access, sessionId: session.sessionId };
}

/** Durable Object に渡す接続の身元（share: 公開リンク経由ならそのトークン） */
interface Identity {
  user: User | null;
  access: Access;
  sessionId: string | null;
  share?: string | null;
}

function withIdentity(req: Request, info: Identity, url?: string) {
  const headers = new Headers(req.headers);
  headers.set(H_USER, info.user ? headerJson(info.user) : "");
  headers.set(H_ACCESS, info.access);
  headers.set(H_SESSION, info.sessionId ?? "");
  headers.set(H_SHARE, info.share ?? "");
  return new Request(url ?? req.url, { method: req.method, headers });
}

app.get("/parties/doc-room/:id", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("expected websocket", 426);
  const id = c.req.param("id");
  const info = await resolveWsAccess(c.env, c.req.raw, id);
  if (info instanceof Response) return info;
  const stub = await getServerByName(c.env.DocRoom, roomName(c.env, id));
  return stub.fetch(withIdentity(c.req.raw, info));
});

app.get("/parties/board-room/:id", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("expected websocket", 426);
  const id = c.req.param("id");
  const info = await resolveWsAccess(c.env, c.req.raw, id);
  if (info instanceof Response) return info;
  const stub = await getServerByName(c.env.BoardRoom, roomName(c.env, id));
  return stub.fetch(withIdentity(c.req.raw, info));
});

app.get("/parties/chat-room/:id", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("expected websocket", 426);
  // チャンネルは公開リンクでは見せない（親ページを Web 公開していても）
  if (new URL(c.req.url).searchParams.has("share")) return c.text("forbidden", 403);
  const id = c.req.param("id");
  const info = await resolveWsAccess(c.env, c.req.raw, id);
  if (info instanceof Response) return info;
  const page = await c.env.DB.prepare("SELECT type FROM pages WHERE id = ?").bind(id).first<string>("type");
  if (page !== "chat") return c.text("not a channel", 400);
  const stub = await getServerByName(c.env.ChatRoom, roomName(c.env, id));
  return stub.fetch(withIdentity(c.req.raw, info));
});

app.get("/parties/workspace-hub/:name", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("expected websocket", 426);
  if (!sameOrigin(c.env, c.req.raw)) return c.text("forbidden origin", 403);
  const session = await readSession(c.env, c.req.header("cookie"));
  if (!session) return c.text("unauthorized", 401);
  const stub = await getServerByName(c.env.WorkspaceHub, roomName(c.env, "main"));
  return stub.fetch(withIdentity(c.req.raw, { user: session.user, access: "view", sessionId: session.sessionId }));
});

app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

const WORKER_PATH = /^\/(?:api|auth|parties|files|mcp|oauth|\.well-known)(?:\/|$)/;
const TEAM_OAUTH_METADATA = /^\/\.well-known\/(oauth-authorization-server|oauth-protected-resource)\/w\/([a-z0-9]{17})(\/mcp)?$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const metadata = TEAM_OAUTH_METADATA.exec(path);
    const callback = path === "/auth/google/callback" ? googleCallbackWorkspace(request) : undefined;
    const id = workspaceIdFromPath(path) ?? metadata?.[2] ?? callback;
    if (!id && !path.startsWith("/w/")) return app.fetch(request, env, ctx);
    if (!id || !isWorkspaceId(id) || !await findWorkspace(env, id)) return new Response("Not found", { status: 404 });
    if (path === workspacePrefix(id)) {
      url.pathname += "/";
      return Response.redirect(url.href, 308);
    }
    if (metadata) url.pathname = `/.well-known/${metadata[1]}${metadata[3] ?? ""}`;
    else if (!callback) url.pathname = path.slice(workspacePrefix(id).length) || "/";
    if (!WORKER_PATH.test(url.pathname)) {
      url.pathname = "/";
      return env.ASSETS ? env.ASSETS.fetch(new Request(url, request)) : new Response("Not found", { status: 404 });
    }
    return app.fetch(new Request(url, request), workspaceEnv(env, id), ctx);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, controller));
    ctx.waitUntil(pruneSecurity(env));
  },
} satisfies ExportedHandler<Env>;
