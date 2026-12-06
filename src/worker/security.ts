import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Env } from "./env";
import type { AccessEvent, BlockKind } from "../shared/types";
import { newId, now, randomToken } from "./lib/util";
import { notify } from "./hub";
import { translator, userLocale, type Translate } from "./i18n";
import { workspacePath } from "./lib/workspaces";

/**
 * アクセスの足跡とブロック。
 * 料金がかからないよう、Cloudflare が無料で付けてくれる情報（IP・国・回線）と D1 だけを使い、
 * 書き込みは「ログイン/ログアウト/ブロック」などの出来事と、セッションの最終アクセス（5分に1回まで）に絞る。
 */

const DEVICE_COOKIE = "kumo_device";
const TOUCH_INTERVAL = 5 * 60 * 1000;
const BLOCK_CACHE_MS = 20 * 1000;
const BLOCKED_LOG_INTERVAL = 10 * 60 * 1000;
export const LOG_RETENTION_DAYS = 90;

export interface ClientInfo {
  ip: string;
  country: string | null;
  region: string | null;
  city: string | null;
  asn: number | null;
  asOrg: string | null;
  userAgent: string | null;
}

export function clientInfo(req: Request): ClientInfo {
  const cf = (req as Request & { cf?: Record<string, unknown> }).cf;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    ip: req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? "127.0.0.1",
    country: str(cf?.country),
    region: str(cf?.region),
    city: str(cf?.city),
    asn: typeof cf?.asn === "number" ? (cf.asn as number) : null,
    asOrg: str(cf?.asOrganization),
    userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
  };
}

export function deviceIdFrom(req: Request): string | null {
  const m = (req.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${DEVICE_COOKIE}=([A-Za-z0-9_-]{10,64})`));
  return m ? m[1] : null;
}

/** 端末ID（長期 Cookie）。なければ発行する */
export function ensureDeviceId(c: Context<AppEnv>): string {
  const existing = getCookie(c, DEVICE_COOKIE);
  if (existing && /^[A-Za-z0-9_-]{10,64}$/.test(existing)) return existing;
  const id = randomToken(16);
  setCookie(c, DEVICE_COOKIE, id, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 400, // ブラウザの上限（400日）
  });
  return id;
}

// ---------- ブロック ----------
export interface BlockRow {
  id: string;
  kind: BlockKind;
  value: string;
  reason: string;
  created_by: string | null;
  created_at: number;
  expires_at: number | null;
}

const blockCache = new Map<string, { at: number; rows: BlockRow[] }>();

export function invalidateBlocks(env: Env) {
  blockCache.delete(env.workspaceId ?? "");
}

async function activeBlocks(env: Env): Promise<BlockRow[]> {
  const workspace = env.workspaceId ?? "";
  const cached = blockCache.get(workspace);
  if (cached && Date.now() - cached.at < BLOCK_CACHE_MS) return cached.rows;
  const { results } = await env.DB.prepare("SELECT * FROM blocks WHERE expires_at IS NULL OR expires_at > ?").bind(now()).all<BlockRow>();
  if (blockCache.size >= 256) blockCache.clear();
  blockCache.set(workspace, { at: Date.now(), rows: results });
  return results;
}

function ipv4ToInt(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function ipv6ToBig(ip: string): bigint | null {
  if (!ip.includes(":")) return null;
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (s.includes(".")) return null; // IPv4 埋め込みは対象外
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  if (tail === undefined && h.length !== 8) return null;
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n);
}

/** IP が「IP」または「CIDR（例: 203.0.113.0/24, 2001:db8::/32）」に含まれるか */
export function ipMatches(ip: string, rule: string): boolean {
  const [base, bitsRaw] = rule.split("/");
  if (bitsRaw === undefined) return ip === base || ip.toLowerCase() === base.toLowerCase();
  const bits = Number(bitsRaw);
  const a4 = ipv4ToInt(ip);
  const b4 = ipv4ToInt(base);
  if (a4 !== null && b4 !== null) {
    if (!(bits >= 0 && bits <= 32)) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (a4 & mask) >>> 0 === (b4 & mask) >>> 0;
  }
  const a6 = ipv6ToBig(ip);
  const b6 = ipv6ToBig(base);
  if (a6 !== null && b6 !== null) {
    if (!(bits >= 0 && bits <= 128)) return false;
    const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
    return (a6 & mask) === (b6 & mask);
  }
  return false;
}

export function isValidIpRule(rule: string): boolean {
  const [base, bits] = rule.split("/");
  const v4 = ipv4ToInt(base) !== null;
  const v6 = ipv6ToBig(base) !== null;
  if (!v4 && !v6) return false;
  if (bits === undefined) return true;
  const n = Number(bits);
  return Number.isInteger(n) && n >= (v4 ? 8 : 16) && n <= (v4 ? 32 : 128);
}

export function findBlock(rows: BlockRow[], info: ClientInfo, deviceId: string | null): BlockRow | null {
  for (const r of rows) {
    if (r.kind === "ip" && ipMatches(info.ip, r.value)) return r;
    if (r.kind === "device" && deviceId && r.value === deviceId) return r;
    if (r.kind === "country" && info.country && r.value.toUpperCase() === info.country.toUpperCase()) return r;
  }
  return null;
}

// ---------- 足跡 ----------
export async function logAccess(
  env: Env,
  e: {
    event: AccessEvent;
    info?: ClientInfo;
    userId?: string | null;
    email?: string | null;
    sessionId?: string | null;
    deviceId?: string | null;
    detail?: string | null;
  },
) {
  const i = e.info;
  await env.DB.prepare(
    `INSERT INTO access_logs (id, user_id, email, session_id, device_id, event, ip, country, region, city, asn, as_org, user_agent, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      newId(),
      e.userId ?? null,
      e.email ?? null,
      e.sessionId ?? null,
      e.deviceId ?? null,
      e.event,
      i?.ip ?? null,
      i?.country ?? null,
      i?.region ?? null,
      i?.city ?? null,
      i?.asn ?? null,
      i?.asOrg ?? null,
      i?.userAgent ?? null,
      e.detail ?? null,
      now(),
    )
    .run();
}

const lastTouch = new Map<string, number>();

/** セッションの最終アクセス・IP・端末を更新（同じセッションは5分に1回まで） */
export async function touchSession(env: Env, sessionId: string, info: ClientInfo, deviceId: string | null) {
  const t = Date.now();
  if ((lastTouch.get(sessionId) ?? 0) > t - TOUCH_INTERVAL) return;
  lastTouch.set(sessionId, t);
  if (lastTouch.size > 5000) lastTouch.clear();
  await env.DB.prepare(
    `UPDATE sessions SET last_seen_at = ?, ip = ?, country = ?, city = ?, user_agent = COALESCE(?, user_agent), device_id = COALESCE(device_id, ?)
     WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`,
  )
    .bind(t, info.ip, info.country, info.city, info.userAgent, deviceId, sessionId, t - TOUCH_INTERVAL)
    .run();
}

/** 管理者全員に受信トレイで知らせる（文面は管理者それぞれの言語で作る） */
export async function notifyAdmins(env: Env, body: (t: Translate) => string, extraBootstrap: string[] = []) {
  const { results } = await env.DB.prepare("SELECT id, locale FROM users WHERE role = 'admin' AND disabled = 0").all<{ id: string; locale: string | null }>();
  const admins = new Map(results.map((r) => [r.id, r.locale]));
  for (const email of extraBootstrap) {
    const u = await env.DB.prepare("SELECT id, locale FROM users WHERE email = ?").bind(email).first<{ id: string; locale: string | null }>();
    if (u) admins.set(u.id, u.locale);
  }
  if (!admins.size) return;
  await env.DB.batch(
    [...admins].map(([uid, locale]) =>
      env.DB.prepare("INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, NULL, NULL, 'security', ?, ?)").bind(
        newId(),
        uid,
        body(translator(userLocale(env, locale))).slice(0, 300),
        now(),
      ),
    ),
  );
  for (const uid of admins.keys()) await notify(env, { type: "notifications", userId: uid });
}

const blockedLogAt = new Map<string, number>();

/** すべての Worker ルートの手前でブロックを判定する */
export const blockGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const req = c.req.raw;
  const isUpgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
  const path = new URL(req.url).pathname;
  // 通常のリクエストでは端末IDを発行しておく（WebSocket の 101 応答にはヘッダーを足せない）
  const deviceId = isUpgrade ? deviceIdFrom(req) : path.startsWith("/auth") || path.startsWith("/api") ? ensureDeviceId(c) : deviceIdFrom(req);
  const info = clientInfo(req);
  const rows = await activeBlocks(c.env);
  const hit = rows.length ? findBlock(rows, info, deviceId) : null;
  if (!hit) return next();

  // ブロックされたアクセスも足跡に残す（同じ IP/端末は10分に1回まで）
  const key = `${c.env.workspaceId ?? ""}|${info.ip}|${deviceId ?? ""}`;
  if ((blockedLogAt.get(key) ?? 0) < Date.now() - BLOCKED_LOG_INTERVAL) {
    blockedLogAt.set(key, Date.now());
    if (blockedLogAt.size > 5000) blockedLogAt.clear();
    c.executionCtx.waitUntil(logAccess(c.env, { event: "blocked", info, deviceId, detail: `${hit.kind}:${hit.value} ${path}` }).catch(() => {}));
  }
  if (!isUpgrade && (path === "/auth/google" || path === "/auth/google/callback")) return c.redirect(workspacePath(c.env, "/blocked"));
  const t = c.get("t");
  return c.json({ error: "blocked", message: t("このアクセスは管理者によってブロックされています") }, 403);
};

/** 古い足跡・期限切れのセッションとブロックを消す（毎日の定期実行から呼ぶ） */
export async function pruneSecurity(env: Env) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM access_logs WHERE created_at < ?").bind(t - LOG_RETENTION_DAYS * 86400_000),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t),
    env.DB.prepare("DELETE FROM mcp_tokens WHERE expires_at < ?").bind(t),
    env.DB.prepare("DELETE FROM blocks WHERE expires_at IS NOT NULL AND expires_at < ?").bind(t),
  ]);
}
