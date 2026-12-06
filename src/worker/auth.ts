import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { parse as parseCookie } from "hono/utils/cookie";
import type { AppEnv, Env, SessionInfo } from "./env";
import type { Role, User } from "../shared/types";
import { localRedirect } from "../shared/workspace";
import { colorFor, isLocalHost, newId, normEmail, now, parseJson, randomToken, sha256, base64url } from "./lib/util";
import { clientInfo, ensureDeviceId, logAccess, notifyAdmins, touchSession, type ClientInfo } from "./security";
import { DEMO_REPO_URL, isDemo, isGuestEmail } from "./lib/demo-flags";
import { GUEST_SESSION_TTL, INVITE_COOKIE, acceptInvite, guestChannel, hasGuestAccess, isInviteToken, maskEmail, openInvite } from "./guests";
import { matchesTeamAccount, parseTeamSwitch, rememberTeamSource, type TeamSwitch } from "./lib/teams";
import { findWorkspace, workspaceMemberRole, workspacePath } from "./lib/workspaces";

const SESSION_COOKIE = "kumo_session";
const OAUTH_COOKIE = "kumo_oauth";
const TEAM_COOKIE = "kumo_team_switch";
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const sessionCookie = (env: Env) => env.workspaceId ? `${SESSION_COOKIE}_${env.workspaceId}` : SESSION_COOKIE;

export interface UserRow {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  role: string;
  color: string;
  disabled: number;
  last_login_at?: number | null;
  locale?: string | null;
  timezone?: string | null;
}

export const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  name: r.name || r.email.split("@")[0],
  avatarUrl: r.avatar_url,
  role: (r.role as Role) ?? "member",
  color: r.color,
  locale: r.locale ?? null,
  timezone: r.timezone ?? null,
});

const primaryAdmins = (env: Env) => (env.BOOTSTRAP_ADMIN_EMAILS ?? "").split(",").map(normEmail).filter(Boolean);

export async function bootstrapAdmins(env: Env): Promise<string[]> {
  if (!env.workspaceId) return primaryAdmins(env);
  const workspace = await findWorkspace(env, env.workspaceId);
  return workspace ? [workspace.owner_email] : [];
}

const allowedDomainsFromEnv = (env: Env) =>
  (env.ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);

export const devLoginEnabled = (env: Env, url: URL) => env.DEV_LOGIN === "true" && isLocalHost(url);

/** メールアドレスがログインを許可されているか。許可されていればロールを返す */
/**
 * ログインできる人の役割。管理者・メンバー（許可リスト・ドメイン）が先で、どちらでもなければ外部ゲスト（有効な参加があるときだけ）。
 * セッションを読むたびに呼ぶので、許可リストから外す・ゲストの参加をなくすと、次のリクエストからログアウト扱いになる
 */
export async function resolveAllowedRole(env: Env, emailRaw: string): Promise<Role | null> {
  const member = await memberRole(env, emailRaw);
  if (member) return member;
  return (await hasGuestAccess(env, normEmail(emailRaw))) ? "guest" : null;
}

/** 管理者・メンバーとしての役割（外部ゲストは含めない） */
export async function memberRole(env: Env, emailRaw: string): Promise<"admin" | "member" | null> {
  const email = normEmail(emailRaw);
  if (env.workspaceId) return workspaceMemberRole(env, email);
  if (primaryAdmins(env).includes(email)) return "admin";
  // デモのゲストはメンバーとして入れる（デモモードのときだけ）
  if (isDemo(env) && isGuestEmail(email)) return "member";
  const disabled = await env.DB.prepare("SELECT 1 FROM users WHERE email = ? AND disabled = 1").bind(email).first();
  const explicit = await env.DB.prepare("SELECT role FROM allowed_emails WHERE email = ?").bind(email).first<{ role: string }>();
  if (explicit) return explicit.role === "admin" ? "admin" : "member";
  // 管理者に削除されたユーザーはドメイン許可でも入れない（個別に再登録すれば解除）
  if (disabled) return null;
  const domain = email.split("@")[1] ?? "";
  const d = await env.DB.prepare("SELECT role FROM allowed_domains WHERE domain = ?").bind(domain).first<{ role: string }>();
  if (d) return d.role === "admin" ? "admin" : "member";
  if (allowedDomainsFromEnv(env).includes(domain)) return "member";
  return null;
}

export async function upsertUser(env: Env, info: { email: string; name?: string; picture?: string }, role: Role): Promise<User> {
  const email = normEmail(info.email);
  const t = now();
  const row = await env.DB.prepare(`
    INSERT INTO users (id, email, name, avatar_url, role, color, disabled, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(email) DO UPDATE SET name = COALESCE(NULLIF(?, ''), users.name), avatar_url = COALESCE(excluded.avatar_url, users.avatar_url),
      role = excluded.role, disabled = 0, last_login_at = excluded.last_login_at RETURNING *
  `).bind(newId(), email, info.name ?? email.split("@")[0], info.picture ?? null, role, colorFor(email), t, t, info.name ?? "").first<UserRow>();
  return toUser(row!);
}

export async function createSession(c: Context<AppEnv>, user: User, env = c.env) {
  const token = randomToken();
  const id = await sha256(token);
  const t = now();
  // 外部ゲストは短く（延長もしない）
  const ttl = user.role === "guest" ? GUEST_SESSION_TTL : SESSION_TTL;
  const info = clientInfo(c.req.raw);
  const deviceId = ensureDeviceId(c);
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent, ip, country, city, device_id, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, user.id, t + ttl, t, info.userAgent, info.ip, info.country, info.city, deviceId, t)
    .run();
  await logAccess(env, { event: "login", info, userId: user.id, email: user.email, sessionId: id, deviceId });
  c.executionCtx.waitUntil(checkNewLocation(env, user, info).catch((e) => console.warn("checkNewLocation", e)));
  const url = new URL(c.req.url);
  setCookie(c, sessionCookie(env), token, {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: ttl / 1000,
  });
}

/** いつもと違う国からのログインなら管理者に知らせる */
async function checkNewLocation(env: Env, user: User, info: ClientInfo) {
  const { country, city, ip } = info;
  if (!country) return;
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT country FROM access_logs WHERE user_id = ? AND event = 'login' AND country IS NOT NULL AND created_at > ? AND created_at < ?",
  )
    .bind(user.id, now() - 90 * 86400_000, now() - 1000)
    .all<{ country: string }>();
  if (!results.length) return; // 初回ログインは比較対象なし
  if (results.some((r) => r.country === country)) return;
  await notifyAdmins(
    env,
    (t) =>
      city
        ? t("{0}（{1}）が初めての国（{2}・{3}）からログインしました。IP: {4}", user.name, user.email, country, city, ip)
        : t("{0}（{1}）が初めての国（{2}）からログインしました。IP: {3}", user.name, user.email, country, ip),
    await bootstrapAdmins(env),
  );
}

/** 許可されていないアカウントのログインを記録（管理者への通知は同じアドレスで6時間に1回まで） */
async function recordDenied(c: Context<AppEnv>, email: string, reason: string) {
  const info = clientInfo(c.req.raw);
  const deviceId = ensureDeviceId(c);
  const recent = await c.env.DB.prepare("SELECT 1 FROM access_logs WHERE event = 'login_denied' AND email = ? AND created_at > ? LIMIT 1")
    .bind(email, now() - 6 * 3600_000)
    .first();
  await logAccess(c.env, { event: "login_denied", info, email, deviceId, detail: reason });
  if (!recent) {
    const { country, ip } = info;
    c.executionCtx.waitUntil(
      notifyAdmins(
        c.env,
        (t) =>
          country
            ? t("未登録のアカウント（{0}）がログインしようとしました。IP: {1}（{2}）", email, ip, country)
            : t("未登録のアカウント（{0}）がログインしようとしました。IP: {1}", email, ip),
        await bootstrapAdmins(c.env),
      ).catch(() => {}),
    );
  }
}

/** Cookie からセッションを検証する。許可リストから外れたユーザーは無効 */
export async function readSession(env: Env, cookieHeader: string | null | undefined): Promise<SessionInfo | null> {
  if (!cookieHeader) return null;
  const token = parseCookie(cookieHeader, sessionCookie(env))[sessionCookie(env)];
  return token ? readSessionToken(env, token) : null;
}

export async function readSessionToken(env: Env, token: string): Promise<SessionInfo | null> {
  const id = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT s.id AS sid, s.expires_at, s.created_at AS s_created, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<UserRow & { sid: string; expires_at: number; s_created: number }>();
  if (!row || row.expires_at < now() || row.disabled) return null;
  // 許可リストからの削除・ロール変更を即時反映
  const role = await resolveAllowedRole(env, row.email);
  if (!role) return null;
  if (role !== row.role) {
    await env.DB.prepare("UPDATE users SET role = ? WHERE id = ?").bind(role, row.id).run();
    row.role = role;
  }
  // 外部ゲストは、ログインしてから決まった日数で必ずログインし直す（メンバーからゲストになった人の古いセッションも）
  if (role === "guest") {
    if (row.s_created + GUEST_SESSION_TTL < now()) return null;
    return { user: toUser(row), sessionId: id };
  }
  // 期限の半分を切ったら延長
  if (row.expires_at - now() < SESSION_TTL / 2) {
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").bind(now() + SESSION_TTL, id).run();
  }
  return { user: toUser(row), sessionId: id };
}

/** セッションIDが今も有効か（Durable Object からの再検証用） */
export async function isSessionStillValid(env: Env, sessionId: string): Promise<boolean> {
  return (await sessionRole(env, sessionId)) !== null;
}

/** セッションの今の役割（無効なら null）。接続したあとで役割が変わっても、確かめ直すときはこちらを使う */
export async function sessionRole(env: Env, sessionId: string): Promise<Role | null> {
  const row = await env.DB.prepare(
    "SELECT u.email, u.disabled, s.expires_at, s.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?",
  )
    .bind(sessionId)
    .first<{ email: string; disabled: number; expires_at: number; created_at: number }>();
  if (!row || row.disabled || row.expires_at < now()) return null;
  const role = await resolveAllowedRole(env, row.email);
  if (role === "guest" && row.created_at + GUEST_SESSION_TTL < now()) return null;
  return role;
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await readSession(c.env, c.req.header("cookie"));
  if (!session) return c.json({ error: "unauthorized" }, 401);
  c.set("session", session);
  c.set("user", session.user);
  c.executionCtx.waitUntil(touchSession(c.env, session.sessionId, clientInfo(c.req.raw), ensureDeviceId(c)).catch(() => {}));
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user")?.role !== "admin") return c.json({ error: "forbidden" }, 403);
  await next();
};

function appOrigin(c: Context<AppEnv>): string {
  return c.env.APP_URL?.replace(/\/$/, "") || new URL(c.req.url).origin;
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/config", async (c) => {
  const url = new URL(c.req.url);
  const workspace = c.env.workspaceId ? await findWorkspace(c.env, c.env.workspaceId) : null;
  return c.json({
    google: Boolean(c.env.GOOGLE_CLIENT_ID && c.env.GOOGLE_CLIENT_SECRET),
    devLogin: devLoginEnabled(c.env, url),
    teamName: workspace?.name || c.env.TEAM_NAME?.trim().slice(0, 80) || url.host,
    // デモモードなら、ゲストとして試すボタンと案内を出す
    demo: isDemo(c.env) ? { repoUrl: DEMO_REPO_URL } : null,
  });
});

function pendingTeamSwitch(c: Context<AppEnv>, key: string) {
  const pending = parseJson<(TeamSwitch & { key: string }) | null>(getCookie(c, TEAM_COOKIE), null);
  return pending?.key === key ? parseTeamSwitch(pending.account, pending.from) : null;
}

function finishTeamSwitch(c: Context<AppEnv>, user: User, team: TeamSwitch) {
  deleteCookie(c, TEAM_COOKIE, { path: workspacePath(c.env, "/auth") });
  rememberTeamSource(c, user.id, team);
}

// Worker の入口から画面へ移動する。照合用の値は URL フラグメントのままブラウザが引き継ぐ。
authRoutes.get("/team-switch", (c) => c.redirect(workspacePath(c.env, "/team-switch")));

// 切り替え先のセッションを照合し、必要なときに同じアカウントでのログインを案内する。
authRoutes.post("/team-session", async (c) => {
  c.header("Cache-Control", "private, no-store");
  if (isDemo(c.env)) return c.json({ error: "disabled" }, 404);
  const url = new URL(c.req.url);
  const origin = c.req.header("origin");
  if (origin && origin !== url.origin) return c.json({ error: "forbidden" }, 403);
  if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid_team" }, 400);
  const body = await c.req.json<{ account?: unknown; from?: unknown }>().catch(() => null);
  const team = parseTeamSwitch(body?.account, body?.from);
  if (!team) return c.json({ error: "invalid_team" }, 400);
  const session = await readSession(c.env, c.req.header("cookie"));
  if (session && session.user.role !== "guest" && await matchesTeamAccount(team, session.user.email)) {
    rememberTeamSource(c, session.user.id, team);
    return c.json({ login: null });
  }
  const key = randomToken(16);
  setCookie(c, TEAM_COOKIE, JSON.stringify({ ...team, key }), {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Lax",
    path: workspacePath(c.env, "/auth"),
    maxAge: 600,
  });
  return c.json({ login: key });
});

// ---- Google OAuth (Authorization Code + PKCE) ----
interface GoogleState {
  state: string;
  verifier: string;
  returnTo: string;
  workspaceId?: string;
  invite?: string | null;
  team?: string;
  switchAccount?: TeamSwitch | null;
}

function googleState(raw: string | undefined) {
  return parseJson<GoogleState | null>(raw, null);
}

/** すべてのチームで既存の Google コールバック URL を使う。 */
export function googleCallbackWorkspace(request: Request) {
  const raw = parseCookie(request.headers.get("cookie") ?? "", OAUTH_COOKIE)[OAUTH_COOKIE];
  const saved = googleState(raw);
  return saved?.state === new URL(request.url).searchParams.get("state") ? saved?.workspaceId : undefined;
}

authRoutes.get("/google", async (c) => {
  const t = c.get("t");
  if (!c.env.GOOGLE_CLIENT_ID) return c.text(t("Google ログインが設定されていません（GOOGLE_CLIENT_ID）"), 500);
  const state = randomToken(16);
  const verifier = randomToken(32);
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const team = c.req.query("team");
  const switchAccount = team ? pendingTeamSwitch(c, team) : null;
  if (team && !switchAccount) return c.redirect(workspacePath(c.env, "/login?error=team_expired"));
  const returnTo = team ? "/" : localRedirect(c.req.query("return_to"));
  const invite = team ? null : getCookie(c, INVITE_COOKIE) ?? null;
  const saved: GoogleState = { state, verifier, returnTo, team, workspaceId: c.env.workspaceId, invite, switchAccount };
  setCookie(c, OAUTH_COOKIE, JSON.stringify(saved), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/auth",
    maxAge: 600,
  });
  const params = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${appOrigin(c)}/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

authRoutes.get("/google/callback", async (c) => {
  const raw = getCookie(c, OAUTH_COOKIE);
  deleteCookie(c, OAUTH_COOKIE, { path: "/auth" });
  const saved = googleState(raw);
  const failed = (error: string, email?: string) => {
    const params = new URLSearchParams({ error });
    if (email) params.set("email", email);
    if (saved?.team && error !== "team_expired") params.set("team", saved.team);
    return c.redirect(workspacePath(c.env, `/login?${params}`));
  };
  const code = c.req.query("code");
  if (!saved || !code || c.req.query("state") !== saved.state || saved.workspaceId !== c.env.workspaceId) {
    return failed("state");
  }
  const team = saved.team ? saved.switchAccount ?? pendingTeamSwitch(c, saved.team) : null;
  if (saved.team && !team) return failed("team_expired");
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: c.env.GOOGLE_CLIENT_SECRET ?? "",
      redirect_uri: `${appOrigin(c)}/auth/google/callback`,
      grant_type: "authorization_code",
      code_verifier: saved.verifier,
    }),
  });
  if (!tokenRes.ok) {
    await logAccess(c.env, { event: "login_failed", info: clientInfo(c.req.raw), deviceId: ensureDeviceId(c), detail: "token" });
    return failed("token");
  }
  const tok = (await tokenRes.json()) as { access_token?: string };
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${tok.access_token}` },
  });
  if (!infoRes.ok) return failed("userinfo");
  const info = (await infoRes.json()) as { email?: string; email_verified?: boolean; name?: string; picture?: string };
  if (!info.email || !info.email_verified) {
    await logAccess(c.env, { event: "login_failed", info: clientInfo(c.req.raw), email: info.email ?? null, deviceId: ensureDeviceId(c), detail: "unverified" });
    return failed("unverified");
  }
  if (team && !(await matchesTeamAccount(team, info.email))) return failed("team_account");
  // 外部ゲストの招待リンクから来たとき
  const invite = team ? null : saved.invite === undefined ? getCookie(c, INVITE_COOKIE) : saved.invite;
  if (invite) {
    const r = await acceptInvite(c, invite, { email: info.email, name: info.name, picture: info.picture });
    // 違うアカウントで入ったときは、招待を残したまま選び直してもらう
    if (!r.ok) {
      if (r.error !== "invite_email") deleteCookie(c, INVITE_COOKIE, { path: workspacePath(c.env, "/auth") });
      await logAccess(c.env, { event: "login_failed", info: clientInfo(c.req.raw), email: normEmail(info.email), deviceId: ensureDeviceId(c), detail: r.error });
      return c.redirect(workspacePath(c.env, `/login?invite=1&error=${r.error}`));
    }
    deleteCookie(c, INVITE_COOKIE, { path: workspacePath(c.env, "/auth") });
    await createSession(c, r.user);
    return c.redirect(workspacePath(c.env, `/chat/${encodeURIComponent(r.pageId)}`));
  }
  const role = team ? await memberRole(c.env, info.email) : await resolveAllowedRole(c.env, info.email);
  if (!role) {
    await recordDenied(c, normEmail(info.email), "not_allowed");
    return failed("not_allowed", info.email);
  }
  const user = await upsertUser(c.env, { email: info.email, name: info.name, picture: info.picture }, role);
  await createSession(c, user);
  if (team) finishTeamSwitch(c, user, team);
  return c.redirect(workspacePath(c.env, localRedirect(saved.returnTo)));
});

// ---- 外部ゲストの招待リンク ----
/** 招待リンク: トークンを短い間だけクッキーに移し、URL から消してログイン画面へ（Referer や履歴に残さない） */
authRoutes.get("/invite/:token", async (c) => {
  c.header("Referrer-Policy", "no-referrer");
  const token = c.req.param("token");
  const info = clientInfo(c.req.raw);
  // 無効なリンクを何度も試す相手は止める（トークンは推測できない長さだが、念のため）
  const tries = await c.env.DB.prepare("SELECT count(*) AS n FROM access_logs WHERE event = 'login_failed' AND detail = 'invite_invalid' AND ip = ? AND created_at > ?")
    .bind(info.ip, now() - 3600_000)
    .first<number>("n");
  const t = c.get("t");
  if ((tries ?? 0) >= 30) return c.text(t("しばらくしてからもう一度お試しください"), 429);
  if (!isInviteToken(token) || !(await openInvite(c.env, token))) {
    await logAccess(c.env, { event: "login_failed", info, deviceId: ensureDeviceId(c), detail: "invite_invalid" });
    return c.redirect(workspacePath(c.env, "/login?error=invite_invalid"));
  }
  setCookie(c, INVITE_COOKIE, token, { httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: workspacePath(c.env, "/auth"), maxAge: 1800 });
  return c.redirect(workspacePath(c.env, "/login?invite=1"));
});

/** ログイン画面に出す招待の中身（チャンネル名・招待した人・どのメールアドレスで入るか） */
authRoutes.get("/invite-info", async (c) => {
  const token = getCookie(c, INVITE_COOKIE);
  const inv = token ? await openInvite(c.env, token) : null;
  const channel = inv ? await guestChannel(c.env, inv.page_id) : null;
  if (!inv || !channel) return c.json({ invite: null });
  const inviter = await c.env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(inv.invited_by).first<string>("name");
  return c.json({ invite: { channel: channel.title, inviter: inviter ?? "", email: maskEmail(inv.email), expiresAt: inv.expires_at } });
});

// ---- 開発用ログイン（DEV_LOGIN=true かつ localhost のときだけ） ----
authRoutes.post("/dev-login", async (c) => {
  if (!devLoginEnabled(c.env, new URL(c.req.url))) return c.json({ error: "disabled" }, 404);
  const body = await c.req.json<{ email?: string; name?: string; team?: string }>();
  if (!body.email) return c.json({ error: "email required" }, 400);
  const team = body.team ? pendingTeamSwitch(c, body.team) : null;
  if (body.team && !team) return c.json({ error: "team_expired" }, 400);
  if (team && !(await matchesTeamAccount(team, body.email))) return c.json({ error: "team_account" }, 403);
  const invite = team ? null : getCookie(c, INVITE_COOKIE);
  if (invite) {
    const r = await acceptInvite(c, invite, { email: body.email, name: body.name });
    if (!r.ok) return c.json({ error: r.error }, 403);
    deleteCookie(c, INVITE_COOKIE, { path: workspacePath(c.env, "/auth") });
    await createSession(c, r.user);
    return c.json({ ok: true, user: r.user, pageId: r.pageId });
  }
  const role = team ? await memberRole(c.env, body.email) : await resolveAllowedRole(c.env, body.email);
  if (!role) {
    await recordDenied(c, normEmail(body.email), "not_allowed (dev)");
    return c.json({ error: "not_allowed" }, 403);
  }
  const user = await upsertUser(c.env, { email: body.email, name: body.name }, role);
  await createSession(c, user);
  if (team) finishTeamSwitch(c, user, team);
  return c.json({ ok: true, user });
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, sessionCookie(c.env));
  if (token) {
    const sid = await sha256(token);
    const session = await readSessionToken(c.env, token);
    // このログインで登録した通知の端末も消す（ログアウトした端末に通知を送らない）
    await c.env.DB.batch([c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid), c.env.DB.prepare("DELETE FROM push_subscriptions WHERE session_id = ?").bind(sid)]);
    if (session) {
      await logAccess(c.env, { event: "logout", info: clientInfo(c.req.raw), userId: session.user.id, email: session.user.email, sessionId: sid, deviceId: ensureDeviceId(c) });
    }
  }
  deleteCookie(c, sessionCookie(c.env), { path: "/" });
  deleteCookie(c, TEAM_COOKIE, { path: workspacePath(c.env, "/auth") });
  return c.json({ ok: true });
});
