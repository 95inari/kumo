import { Hono } from "hono";
import type { AppEnv } from "../env";
import type { AllowedDomain, AllowedEmail, Role } from "../../shared/types";
import { normEmail, now } from "../lib/util";
import { bootstrapAdmins, toUser, type UserRow } from "../auth";
import { disconnectUsers, notify } from "../hub";
import type { AccessLog, ActiveSession, BlockKind, BlockRule, SecuritySummary } from "../../shared/types";
import { clientInfo, deviceIdFrom, findBlock, invalidateBlocks, ipMatches, isValidIpRule, logAccess, type BlockRow } from "../security";
import { newId } from "../lib/util";
import { primaryEnv } from "../lib/workspaces";
import { userGroupRoutes } from "./userGroups";

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.route("/groups", userGroupRoutes);

const ROLES: Role[] = ["admin", "member"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

adminRoutes.get("/allowed", async (c) => {
  const { workspaceId, DB } = c.env;
  const bootstrap = await bootstrapAdmins(c.env);
  if (workspaceId) {
    const { results } = await primaryEnv(c.env).DB.prepare(`
      SELECT email, role, added_by, created_at FROM workspace_emails
      WHERE workspace_id = ? AND role <> 'blocked' ORDER BY created_at DESC
    `).bind(workspaceId).all<{ email: string; role: Role; added_by: string | null; created_at: number }>();
    const emails = [...bootstrap, ...results.map((entry) => entry.email)];
    const local = await DB.prepare("SELECT * FROM users WHERE email IN (SELECT value FROM json_each(?))").bind(JSON.stringify(emails)).all<UserRow>();
    const users = new Map(local.results.map((user) => [user.email, user]));
    const out: (AllowedEmail & { bootstrap?: boolean })[] = results.filter((entry) => !bootstrap.includes(entry.email)).map((entry) => {
      const user = users.get(entry.email);
      return { email: entry.email, role: entry.role, addedBy: entry.added_by, createdAt: entry.created_at, user: user ? toUser(user) : null, lastLoginAt: user?.last_login_at ?? null };
    });
    for (const email of bootstrap) {
      const user = users.get(email);
      out.unshift({ email, role: "admin", addedBy: null, createdAt: 0, user: user ? toUser(user) : null, lastLoginAt: user?.last_login_at ?? null, bootstrap: true });
    }
    return c.json(out);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT u.*, a.email AS a_email, a.role AS a_role, a.added_by AS a_added_by, a.created_at AS a_created
     FROM allowed_emails a LEFT JOIN users u ON u.email = a.email ORDER BY a.created_at DESC`,
  ).all<Record<string, unknown>>();
  const out: (AllowedEmail & { bootstrap?: boolean })[] = results.map((r) => ({
    email: r.a_email as string,
    role: r.a_role as Role,
    addedBy: (r.a_added_by as string) ?? null,
    createdAt: r.a_created as number,
    user: r.id ? toUser(r as unknown as UserRow) : null,
    lastLoginAt: (r.last_login_at as number) ?? null,
  }));
  // 環境変数で指定された初期管理者も一覧に出す（削除不可）
  for (const email of bootstrap) {
    if (out.some((o) => o.email === email)) continue;
    const u = await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<UserRow>();
    out.unshift({ email, role: "admin", addedBy: null, createdAt: 0, user: u ? toUser(u) : null, lastLoginAt: u?.last_login_at ?? null, bootstrap: true });
  }
  return c.json(out);
});

adminRoutes.post("/allowed", async (c) => {
  const t = c.get("t");
  const body = await c.req.json<{ emails?: string[]; email?: string; role?: Role }>();
  const role: Role = body.role && ROLES.includes(body.role) ? body.role : "member";
  const emails = [...new Set([...(body.emails ?? []), ...(body.email ? [body.email] : [])].map(normEmail))].filter((e) => EMAIL_RE.test(e));
  if (!emails.length) return c.json({ error: t("有効なメールアドレスがありません") }, 400);
  const me = c.get("user");
  const { workspaceId } = c.env;
  const db = primaryEnv(c.env).DB;
  await db.batch(emails.map((email) => workspaceId
    ? db.prepare(`INSERT INTO workspace_emails (workspace_id, email, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, email) DO UPDATE SET role = excluded.role`).bind(workspaceId, email, role, me.id, now())
    : db.prepare(`INSERT INTO allowed_emails (email, role, added_by, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET role = excluded.role`).bind(email, role, me.id, now())));
  await c.env.DB.batch(emails.map((e) => c.env.DB.prepare("UPDATE users SET role = ?, disabled = 0 WHERE email = ?").bind(role, e)));
  await notify(c.env, { type: "users" });
  return c.json({ ok: true, added: emails });
});

adminRoutes.patch("/allowed/:email", async (c) => {
  const t = c.get("t");
  const email = normEmail(decodeURIComponent(c.req.param("email")));
  const { role } = await c.req.json<{ role: Role }>();
  if (!ROLES.includes(role)) return c.json({ error: "invalid role" }, 400);
  if (email === c.get("user").email && role !== "admin") return c.json({ error: t("自分自身の管理者権限は外せません") }, 400);
  const { workspaceId, DB } = c.env;
  const updateUser = DB.prepare("UPDATE users SET role = ? WHERE email = ?").bind(role, email);
  if (workspaceId) {
    if (role !== "admin" && (await bootstrapAdmins(c.env)).includes(email)) return c.json({ error: "forbidden" }, 403);
    await primaryEnv(c.env).DB.prepare("UPDATE workspace_emails SET role = ? WHERE workspace_id = ? AND email = ? AND role <> 'blocked'")
      .bind(role, workspaceId, email).run();
    await updateUser.run();
  } else {
    await DB.batch([DB.prepare("UPDATE allowed_emails SET role = ? WHERE email = ?").bind(role, email), updateUser]);
  }
  await notify(c.env, { type: "users" });
  return c.json({ ok: true });
});

adminRoutes.delete("/allowed/:email", async (c) => {
  const t = c.get("t");
  const email = normEmail(decodeURIComponent(c.req.param("email")));
  if (email === c.get("user").email) return c.json({ error: t("自分自身は削除できません") }, 400);
  const { workspaceId, DB } = c.env;
  const u = await DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
  const stmts: D1PreparedStatement[] = [];
  if (workspaceId) {
    if ((await bootstrapAdmins(c.env)).includes(email)) return c.json({ error: "forbidden" }, 403);
    await primaryEnv(c.env).DB.prepare(`INSERT INTO workspace_emails (workspace_id, email, role, added_by, created_at) VALUES (?, ?, 'blocked', ?, ?)
      ON CONFLICT(workspace_id, email) DO UPDATE SET role = 'blocked'`).bind(workspaceId, email, c.get("user").id, now()).run();
  } else {
    stmts.push(DB.prepare("DELETE FROM allowed_emails WHERE email = ?").bind(email));
  }
  if (u) {
    stmts.push(c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id));
    stmts.push(DB.prepare("DELETE FROM user_group_members WHERE user_id = ?").bind(u.id));
    // ドメイン許可でも入れなくする（再登録・再ログインで解除される）
    stmts.push(c.env.DB.prepare("UPDATE users SET disabled = 1 WHERE id = ?").bind(u.id));
  }
  if (stmts.length) await DB.batch(stmts);
  if (u) await disconnectUsers(c.env, [u.id]);
  await notify(c.env, { type: "users" });
  return c.json({ ok: true });
});

adminRoutes.get("/domains", async (c) => {
  const { workspaceId } = c.env;
  const db = primaryEnv(c.env).DB;
  const query = workspaceId
    ? db.prepare("SELECT domain, role, created_at FROM workspace_domains WHERE workspace_id = ? ORDER BY domain").bind(workspaceId)
    : db.prepare("SELECT domain, role, created_at FROM allowed_domains ORDER BY domain");
  const { results } = await query.all<{ domain: string; role: Role; created_at: number }>();
  return c.json(results.map((r): AllowedDomain => ({ domain: r.domain, role: r.role, createdAt: r.created_at })));
});

adminRoutes.post("/domains", async (c) => {
  const t = c.get("t");
  const { domain, role } = await c.req.json<{ domain: string; role?: Role }>();
  const d = (domain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return c.json({ error: t("ドメインの形式が正しくありません") }, 400);
  const { workspaceId } = c.env;
  const db = primaryEnv(c.env).DB;
  const r = role && ROLES.includes(role) ? role : "member";
  await (workspaceId
    ? db.prepare(`INSERT INTO workspace_domains (workspace_id, domain, role, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(workspace_id, domain) DO UPDATE SET role = excluded.role`).bind(workspaceId, d, r, now())
    : db.prepare(`INSERT INTO allowed_domains (domain, role, added_by, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(domain) DO UPDATE SET role = excluded.role`).bind(d, r, c.get("user").id, now())).run();
  return c.json({ ok: true });
});

adminRoutes.delete("/domains/:domain", async (c) => {
  const { workspaceId } = c.env;
  const db = primaryEnv(c.env).DB;
  const domain = c.req.param("domain").toLowerCase();
  await (workspaceId
    ? db.prepare("DELETE FROM workspace_domains WHERE workspace_id = ? AND domain = ?").bind(workspaceId, domain)
    : db.prepare("DELETE FROM allowed_domains WHERE domain = ?").bind(domain)).run();
  return c.json({ ok: true });
});

// =====================================================================
// アクセスの足跡・端末・ブロック
// =====================================================================

const userFrom = (r: Record<string, unknown>, prefix = "u_") =>
  r[`${prefix}id`]
    ? toUser({
        id: r[`${prefix}id`] as string,
        email: r[`${prefix}email`] as string,
        name: (r[`${prefix}name`] as string) ?? "",
        avatar_url: (r[`${prefix}avatar`] as string) ?? null,
        role: (r[`${prefix}role`] as string) ?? "member",
        color: (r[`${prefix}color`] as string) ?? "#999",
        disabled: 0,
      })
    : null;

const USER_COLS = (alias: string, prefix = "u_") =>
  `${alias}.id AS ${prefix}id, ${alias}.email AS ${prefix}email, ${alias}.name AS ${prefix}name, ${alias}.avatar_url AS ${prefix}avatar, ${alias}.role AS ${prefix}role, ${alias}.color AS ${prefix}color`;

adminRoutes.get("/security/summary", async (c) => {
  const t = now();
  const day = t - 86400_000;
  const [sessions, logins, denied, blocked, blocks] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ? AND (last_seen_at IS NULL OR last_seen_at > ?)").bind(t, t - 30 * 86400_000).first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM access_logs WHERE event = 'login' AND created_at > ?").bind(day).first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM access_logs WHERE event IN ('login_denied', 'login_failed') AND created_at > ?").bind(day).first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM access_logs WHERE event = 'blocked' AND created_at > ?").bind(day).first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM blocks WHERE expires_at IS NULL OR expires_at > ?").bind(t).first<{ n: number }>(),
  ]);
  const out: SecuritySummary = {
    activeSessions: sessions?.n ?? 0,
    logins24h: logins?.n ?? 0,
    denied24h: denied?.n ?? 0,
    blocked24h: blocked?.n ?? 0,
    activeBlocks: blocks?.n ?? 0,
  };
  return c.json(out);
});

adminRoutes.get("/security/logs", async (c) => {
  const event = c.req.query("event");
  const q = (c.req.query("q") ?? "").trim();
  const userId = c.req.query("userId");
  const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
  const limit = Math.min(Number(c.req.query("limit") ?? 100), 200);
  const where: string[] = ["l.created_at < ?"];
  const args: unknown[] = [before];
  if (event === "problem") where.push("l.event IN ('login_denied', 'login_failed', 'blocked')");
  else if (event === "guest") where.push("l.event IN ('guest_invited', 'guest_joined', 'guest_removed', 'invite_revoked')");
  else if (event) {
    where.push("l.event = ?");
    args.push(event);
  }
  if (userId) {
    where.push("l.user_id = ?");
    args.push(userId);
  }
  if (q) {
    where.push("(l.email LIKE ? OR l.ip LIKE ? OR l.city LIKE ? OR l.as_org LIKE ? OR l.country = ? OR u.name LIKE ?)");
    const like = `%${q}%`;
    args.push(like, like, like, like, q.toUpperCase(), like);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT l.*, ${USER_COLS("u")},
       CASE WHEN l.event = 'login' AND l.country IS NOT NULL
         AND EXISTS (SELECT 1 FROM access_logs p WHERE p.user_id = l.user_id AND p.event = 'login' AND p.created_at < l.created_at)
         AND NOT EXISTS (SELECT 1 FROM access_logs p WHERE p.user_id = l.user_id AND p.event = 'login' AND p.country = l.country AND p.created_at < l.created_at)
       THEN 1 ELSE 0 END AS new_country
     FROM access_logs l LEFT JOIN users u ON u.id = l.user_id
     WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC LIMIT ?`,
  )
    .bind(...args, limit + 1)
    .all<Record<string, unknown>>();
  const more = results.length > limit;
  const logs: AccessLog[] = results.slice(0, limit).map((r) => {
    // flags は画面が照合に使う値（表示するときに画面で訳す）
    const flags: string[] = [];
    if (r.new_country) flags.push("初めての国"); // i18n-ignore
    if (r.event === "login_denied") flags.push("未登録"); // i18n-ignore
    if (r.event === "blocked") flags.push("ブロック"); // i18n-ignore
    if (r.event === "login_failed") flags.push("失敗"); // i18n-ignore
    return {
      id: r.id as string,
      userId: (r.user_id as string) ?? null,
      email: (r.email as string) ?? null,
      user: userFrom(r),
      sessionId: (r.session_id as string) ?? null,
      deviceId: (r.device_id as string) ?? null,
      event: r.event as AccessLog["event"],
      ip: (r.ip as string) ?? null,
      country: (r.country as string) ?? null,
      region: (r.region as string) ?? null,
      city: (r.city as string) ?? null,
      asn: (r.asn as number) ?? null,
      asOrg: (r.as_org as string) ?? null,
      userAgent: (r.user_agent as string) ?? null,
      detail: (r.detail as string) ?? null,
      createdAt: r.created_at as number,
      flags,
    };
  });
  return c.json({ logs, nextBefore: more ? logs[logs.length - 1].createdAt : null });
});

adminRoutes.get("/security/sessions", async (c) => {
  const mySid = c.get("session").sessionId;
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, ${USER_COLS("u")} FROM sessions s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.expires_at > ? ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT 300`,
  )
    .bind(now())
    .all<Record<string, unknown>>();
  const out: ActiveSession[] = results.map((r) => ({
    id: r.id as string,
    user: userFrom(r),
    ip: (r.ip as string) ?? null,
    country: (r.country as string) ?? null,
    city: (r.city as string) ?? null,
    deviceId: (r.device_id as string) ?? null,
    userAgent: (r.user_agent as string) ?? null,
    createdAt: r.created_at as number,
    lastSeenAt: (r.last_seen_at as number) ?? null,
    expiresAt: r.expires_at as number,
    current: r.id === mySid,
  }));
  return c.json(out);
});

adminRoutes.delete("/security/sessions/:id", async (c) => {
  const t = c.get("t");
  const id = c.req.param("id");
  if (id === c.get("session").sessionId) return c.json({ error: t("今使っているセッションは切断できません（ログアウトを使ってください）") }, 400);
  const s = await c.env.DB.prepare("SELECT s.user_id, u.email, s.device_id FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?")
    .bind(id)
    .first<{ user_id: string; email: string; device_id: string | null }>();
  if (!s) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
  await logAccess(c.env, {
    event: "session_revoked",
    info: clientInfo(c.req.raw),
    userId: s.user_id,
    email: s.email,
    sessionId: id,
    deviceId: s.device_id,
    detail: `by ${c.get("user").email}`,
  });
  return c.json({ ok: true });
});

adminRoutes.post("/security/users/:id/logout-all", async (c) => {
  const t = c.get("t");
  const id = c.req.param("id");
  const mySid = c.get("session").sessionId;
  const u = await c.env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(id).first<{ email: string }>();
  if (!u) return c.json({ error: "not_found" }, 404);
  const r = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?").bind(id, mySid).run();
  await logAccess(c.env, { event: "session_revoked", info: clientInfo(c.req.raw), userId: id, email: u.email, detail: t("全端末 by {0}", c.get("user").email) });
  return c.json({ ok: true, count: r.meta.changes ?? 0 });
});

adminRoutes.get("/security/blocks", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT b.*, ${USER_COLS("u")},
       (SELECT COUNT(*) FROM access_logs l WHERE l.event = 'blocked' AND l.detail LIKE b.kind || ':' || b.value || ' %' AND l.created_at > ?) AS hits
     FROM blocks b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.created_at DESC`,
  )
    .bind(now() - 7 * 86400_000)
    .all<Record<string, unknown>>();
  const out: BlockRule[] = results.map((r) => ({
    id: r.id as string,
    kind: r.kind as BlockKind,
    value: r.value as string,
    reason: (r.reason as string) ?? "",
    createdBy: userFrom(r),
    createdAt: r.created_at as number,
    expiresAt: (r.expires_at as number) ?? null,
    hits: (r.hits as number) ?? 0,
  }));
  return c.json(out);
});

adminRoutes.post("/security/blocks", async (c) => {
  const t = c.get("t");
  const body = await c.req.json<{ kind: BlockKind; value: string; reason?: string; hours?: number | null }>();
  const kind = body.kind;
  let value = (body.value ?? "").trim();
  if (kind === "ip") {
    if (!isValidIpRule(value)) return c.json({ error: t("IP アドレスの形式が正しくありません（例: 203.0.113.5 / 203.0.113.0/24）") }, 400);
  } else if (kind === "device") {
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(value)) return c.json({ error: t("端末IDの形式が正しくありません") }, 400);
  } else if (kind === "country") {
    value = value.toUpperCase();
    if (!/^[A-Z]{2}$/.test(value)) return c.json({ error: t("国コードは2文字で指定してください（例: CN, RU, US）") }, 400);
  } else {
    return c.json({ error: "invalid kind" }, 400);
  }
  // 自分自身を締め出さない
  const me = clientInfo(c.req.raw);
  const myDevice = deviceIdFrom(c.req.raw);
  const draft: BlockRow = { id: "x", kind, value, reason: "", created_by: null, created_at: 0, expires_at: null };
  if (findBlock([draft], me, myDevice)) return c.json({ error: t("今あなたが使っている IP・端末・国はブロックできません") }, 400);

  const hours = body.hours && body.hours > 0 ? Math.min(body.hours, 24 * 365) : null;
  const at = now();
  const id = newId();
  await c.env.DB.prepare(
    `INSERT INTO blocks (id, kind, value, reason, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(kind, value) DO UPDATE SET reason = excluded.reason, created_by = excluded.created_by, created_at = excluded.created_at, expires_at = excluded.expires_at`,
  )
    .bind(id, kind, value, (body.reason ?? "").slice(0, 200), c.get("user").id, at, hours ? at + hours * 3600_000 : null)
    .run();

  // 該当する端末・IP でログイン中のセッションはすぐ切る（リアルタイム接続も1分以内に切れる）
  const { results: sessions } = await c.env.DB.prepare("SELECT id, ip, device_id, country FROM sessions WHERE expires_at > ?")
    .bind(at)
    .all<{ id: string; ip: string | null; device_id: string | null; country: string | null }>();
  const kill = sessions.filter((s) =>
    kind === "device" ? s.device_id === value : kind === "ip" ? !!s.ip && ipMatches(s.ip, value) : s.country?.toUpperCase() === value,
  );
  if (kill.length) await c.env.DB.batch(kill.map((s) => c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(s.id)));
  invalidateBlocks(c.env);
  await logAccess(c.env, { event: "block_added", info: me, userId: c.get("user").id, email: c.get("user").email, detail: `${kind}:${value} ${body.reason ?? ""}`.trim() });
  return c.json({ ok: true, revokedSessions: kill.length });
});

adminRoutes.delete("/security/blocks/:id", async (c) => {
  const b = await c.env.DB.prepare("SELECT * FROM blocks WHERE id = ?").bind(c.req.param("id")).first<BlockRow>();
  if (!b) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("DELETE FROM blocks WHERE id = ?").bind(b.id).run();
  invalidateBlocks(c.env);
  await logAccess(c.env, { event: "block_removed", info: clientInfo(c.req.raw), userId: c.get("user").id, email: c.get("user").email, detail: `${b.kind}:${b.value}` });
  return c.json({ ok: true });
});
