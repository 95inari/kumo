import { AuthorizationError, CimdFetchError, getOAuthApi, insufficientScope, OAuthAuthorizationServer, OAuthProvider, OAuthResourceServer, type OAuthProviderOptions, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { html } from "hono/html";
import type { AppEnv, Env } from "../env";
import { readSession } from "../auth";
import { isDemo } from "../lib/demo-flags";
import { newId, randomToken, sha256 } from "../lib/util";
import { handleMcp, type McpGrant } from "./server";
import { workspacePath, workspaceUrl } from "../lib/workspaces";

const PAGE_SCOPE = "kumo:pages";
const TOKEN_PREFIX = "kumo_mcp_";
const originOf = (c: Context<AppEnv>) => new URL(c.env.APP_URL || c.req.url).origin;
const endpointOf = (c: Context<AppEnv>) => workspaceUrl(c.env, c.req.url) + "/mcp";

function endpoints(base: string) {
  return {
    authorizeEndpoint: base + "/oauth/authorize",
    tokenEndpoint: base + "/oauth/token",
    clientRegistrationEndpoint: base + "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [PAGE_SCOPE, "offline_access"],
  };
}

function resourceHandler(req: Request, env: Env, { auth, props }: OAuthResourceContext<McpGrant>) {
  if (auth.clientId && !auth.scope.includes(PAGE_SCOPE)) return insufficientScope(auth, [PAGE_SCOPE]);
  return handleMcp(req, env, props);
}

async function personalGrant(env: Env, token: string, resource: string) {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const record = await env.DB.prepare("SELECT user_id, can_write FROM mcp_tokens WHERE token_hash = ? AND expires_at > ? AND scope = 'mcp'")
    .bind(await sha256(token), Date.now()).first<{ user_id: string; can_write: number }>();
  return record ? { audience: resource, props: { userId: record.user_id, canWrite: !!record.can_write } } : null;
}

function options(origin: string): OAuthProviderOptions<Env> {
  const resource = origin + "/mcp";
  return {
    apiRoute: "/mcp",
    apiHandler: { fetch: (req, env, ctx) => resourceHandler(req, env, ctx as OAuthResourceContext<McpGrant>) },
    defaultHandler: { fetch: () => new Response(null, { status: 404 }) },
    ...endpoints(origin),
    requiredScopes: [PAGE_SCOPE],
    resourceMetadata: { resource, authorization_servers: [origin], resource_name: "Kumo" },
    resolveExternalToken: ({ env, token }) => personalGrant(env, token, resource),
  };
}

function teamAuthorization(c: Context<AppEnv>) {
  const issuer = workspaceUrl(c.env, c.req.url);
  return new OAuthAuthorizationServer<Env>({ ...endpoints(issuer), issuer, resources: [endpointOf(c)], cookiePrefix: `__Host-kumo-${c.env.workspaceId}-` });
}

function oauthApi(c: Context<AppEnv>) {
  return c.env.workspaceId ? teamAuthorization(c).getOAuthApi(c.env) : getOAuthApi(options(originOf(c)), c.env);
}

function oauthRequest(c: Context<AppEnv>) {
  if (!c.env.workspaceId) return c.req.raw;
  const url = new URL(c.req.url);
  if (url.pathname === "/.well-known/oauth-authorization-server") url.pathname += workspacePath(c.env, "");
  else if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) url.pathname = "/.well-known/oauth-protected-resource" + workspacePath(c.env, "/mcp");
  else url.pathname = workspacePath(c.env, url.pathname);
  return new Request(url, c.req.raw);
}

const guard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isDemo(c.env)) return c.json({ error: "demo", message: c.get("t")("デモでは使えない機能です。自分の環境に立てると使えます。") }, 403);
  await next();
};

// The app owns the consent page. The provider handles discovery, registrations, PKCE, refresh and revocation.
export const mcpRoutes = new Hono<AppEnv>();
mcpRoutes.on(["GET", "POST"], "/oauth/authorize", guard, async (c) => {
  const req = oauthRequest(c);
  const oauth = oauthApi(c);
  const session = await readSession(c.env, c.req.header("cookie"));
  if (!session) {
    if (req.method === "POST") return c.json({ error: "session_expired" }, 401);
    return c.redirect(workspacePath(c.env, `/login?return_to=${encodeURIComponent("/oauth/authorize" + new URL(req.url).search)}`));
  }
  // 外部ゲストは AI 連携を使えない
  if (session.user.role === "guest") return c.json({ error: "forbidden" }, 403);
  const t = c.get("t");
  try {
    if (req.method === "GET") {
      const auth = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(auth);
      const { handle, headers } = await oauth.beginConsent(auth);
      headers.set("Content-Type", "text/html; charset=utf-8");
      headers.set("Cache-Control", "no-store");
      // Keep Origin on the consent form POST while hiding the referrer from the OAuth client.
      headers.set("Referrer-Policy", "same-origin");
      headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      const page = html`<!doctype html><html lang="${c.get("locale")}"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1"><title>Kumo · ${t("AI 連携")}</title>
        <style>html{color-scheme:light dark;font:16px/1.6 system-ui}body{max-width:30rem;margin:12vh auto;padding:1.5rem}h1{font-size:1.5rem}p{overflow-wrap:anywhere}button{font:inherit;padding:.4rem 1rem;margin-right:.5rem;cursor:pointer}small{overflow-wrap:anywhere}</style>
        <main><h1>Kumo · ${t("AI 連携")}</h1><p>${t("接続先")} <strong>${details.clientName}</strong><br>
        ${details.clientDomain ? html`<br>${details.clientDomain}` : ""}<br>
        <small>OAuth redirect · ${details.redirectUri}</small></p><p>${session.user.email}<br>${t("このアカウントが閲覧できるページの検索と読み取りを許可します。")}</p>
        <form method="post" action="${workspacePath(c.env, "/oauth/authorize")}">
        <input type="hidden" name="handle" value="${handle}"><input type="hidden" name="subject" value="${session.user.id}">
        <label><input type="checkbox" name="write" value="yes"> ${t("ページの作成・編集も許可する")}</label>
        <p><button name="action" value="allow">${t("許可する")}</button><button name="action" value="deny">${t("キャンセル")}</button></p></form></main></html>`;
      return new Response(String(page), { headers });
    }
    if (req.headers.get("origin") !== originOf(c)) return c.json({ error: "invalid_origin" }, 403);
    const form = await req.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("subject") !== session.user.id) return c.json({ error: "account_changed" }, 403);
    if (form.get("action") === "deny") {
      const { headers } = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 303, headers });
    }
    if (form.get("action") !== "allow") return c.json({ error: "invalid_request" }, 400);
    const { request, headers } = await oauth.approveConsent(req, handle);
    const details = await oauth.describeConsent(request);
    const canWrite = form.get("write") === "yes";
    const generation = await c.env.DB.prepare("SELECT mcp_grant_generation FROM users WHERE id = ? AND disabled = 0").bind(session.user.id).first<number>("mcp_grant_generation");
    if (generation === null) return c.json({ error: "access_denied" }, 403);
    const { redirectTo } = await oauth.completeAuthorization({
      request, userId: session.user.id, scope: [PAGE_SCOPE, ...request.scope.filter((s) => s === "offline_access")],
      metadata: { name: details.clientName, canWrite, generation }, props: { userId: session.user.id, canWrite, generation },
    });
    headers.set("Location", redirectTo);
    return new Response(null, { status: 303, headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return c.redirect(error.redirectTo);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) return c.text(error.message, 400);
    throw error;
  }
});

for (const path of ["/mcp", "/oauth/register", "/oauth/token", "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
  mcpRoutes.all(path, guard, (c) => {
    const origin = originOf(c);
    const requestOrigin = c.req.header("origin");
    if (path === "/mcp" && requestOrigin && requestOrigin !== origin) return c.json({ error: "invalid_origin" }, 403);
    const ctx = c.executionCtx as ExecutionContext;
    if (!c.env.workspaceId) return new OAuthProvider(options(origin)).fetch(c.req.raw, c.env, ctx);
    const auth = teamAuthorization(c);
    const request = oauthRequest(c);
    if (path !== "/mcp" && !path.startsWith("/.well-known/oauth-protected-resource")) return auth.fetch(request, c.env, ctx);
    const resource = endpointOf(c);
    return new OAuthResourceServer<Env, McpGrant>({
      resourceMetadata: { resource, authorization_servers: [workspaceUrl(c.env, c.req.url)], resource_name: "Kumo" },
      requiredScopes: [PAGE_SCOPE],
      handler: { fetch: resourceHandler },
      validateToken: (env) => (audience, token) => token.startsWith(TOKEN_PREFIX) ? personalGrant(env, token, audience) : auth.validateToken<McpGrant>(audience, token, env),
    }).fetch(request, c.env, ctx);
  });
}

// Mounted behind requireAuth. A personal token can only be used at /mcp, never as a browser session.
export const connectionRoutes = new Hono<AppEnv>();
connectionRoutes.use("*", guard, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && origin && origin !== originOf(c)) return c.json({ error: "invalid_origin" }, 403);
  await next();
});
connectionRoutes.get("/", async (c) => {
  const userId = c.get("user").id;
  const oauth = oauthApi(c);
  const generation = await c.env.DB.prepare("SELECT mcp_grant_generation FROM users WHERE id = ?").bind(userId).first<number>("mcp_grant_generation");
  const tokens = await c.env.DB.prepare("SELECT id, name, can_write, expires_at, scope FROM mcp_tokens WHERE user_id = ? AND expires_at > ? ORDER BY expires_at DESC")
    .bind(userId, Date.now()).all<{ id: string; name: string; can_write: number; expires_at: number; scope: string }>();
  const connections = tokens.results.map((r) => ({ kind: "token", id: r.id, name: r.name, canWrite: !!r.can_write, expiresAt: r.expires_at as number | null, scope: r.scope }));
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(userId, { cursor });
    for (const grant of page.items) {
      if (grant.metadata?.generation !== generation) continue;
      connections.push({ kind: "oauth", id: grant.id, name: grant.metadata.name, canWrite: grant.metadata.canWrite,
        expiresAt: grant.expiresAt ? grant.expiresAt * 1000 : null, scope: "mcp" });
    }
    cursor = page.cursor;
  } while (cursor);
  return c.json({ endpoint: endpointOf(c), connections });
});
connectionRoutes.post("/tokens", async (c) => {
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "expected_json" }, 415);
  const body = await c.req.json<{ name?: string; canWrite?: boolean }>().catch(() => null);
  if (!body || typeof body.name !== "string" || !body.name.trim() || body.name.length > 100 || typeof body.canWrite !== "boolean") return c.json({ error: "invalid_request" }, 400);
  const token = TOKEN_PREFIX + randomToken();
  const expiresAt = Date.now() + 30 * 86400_000;
  const id = newId();
  await c.env.DB.prepare("INSERT INTO mcp_tokens (id, token_hash, user_id, name, can_write, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, await sha256(token), c.get("user").id, body.name.trim(), Number(body.canWrite), expiresAt).run();
  return c.json({ id, token, expiresAt }, 201);
});
connectionRoutes.delete("/:kind/:id", async (c) => {
  const { kind, id } = c.req.param();
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return c.json({ error: "invalid_id" }, 400);
  const userId = c.get("user").id;
  if (kind === "token") await c.env.DB.prepare("DELETE FROM mcp_tokens WHERE id = ? AND user_id = ?").bind(id, userId).run();
  else if (kind === "oauth") await oauthApi(c).revokeGrant(id, userId);
  else return c.json({ error: "invalid_kind" }, 400);
  return c.json({ ok: true });
});
