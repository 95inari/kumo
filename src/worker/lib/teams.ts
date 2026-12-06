import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { workspaceIdFromPath, workspacePrefix } from "../../shared/workspace";
import { isLocalHost, normEmail, parseJson, randomToken, sha256 } from "./util";
import { workspacePath } from "./workspaces";

const SOURCE_COOKIE = "kumo_team_source";
const ACCOUNT_HASH = /^([\w-]{22})\.([\w-]{43})$/;

export function teamOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && isLocalHost(url))) return url.origin + workspacePrefix(workspaceIdFromPath(url.pathname));
  } catch {
    /* 無効な URL */
  }
  return null;
}

export interface TeamSwitch {
  account: string;
  from: string | null;
}

export function parseTeamSwitch(account: unknown, from: unknown): TeamSwitch | null {
  return typeof account === "string" && ACCOUNT_HASH.test(account) ? { account, from: teamOrigin(from) } : null;
}

export async function teamAccountHash(email: string) {
  const salt = randomToken(16);
  return `${salt}.${await sha256(`${salt}:${normEmail(email)}`)}`;
}

export async function matchesTeamAccount(team: TeamSwitch, email: string) {
  const [, salt, hash] = ACCOUNT_HASH.exec(team.account) ?? [];
  return Boolean(salt && hash === await sha256(`${salt}:${normEmail(email)}`));
}

// 切り替え元は登録候補とし、切り替え先のユーザーが選んだときにだけ一覧へ保存する。
export function rememberTeamSource(c: Context<AppEnv>, userId: string, team: TeamSwitch) {
  const url = new URL(c.req.url);
  if (!team.from || team.from === url.origin) return;
  setCookie(c, SOURCE_COOKIE, JSON.stringify({ userId, origin: team.from }), {
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Lax",
    path: workspacePath(c.env, "/api/teams"),
    maxAge: 86400,
  });
}

export function teamSource(c: Context<AppEnv>, userId: string) {
  const source = parseJson<{ userId?: string; origin?: string } | null>(getCookie(c, SOURCE_COOKIE), null);
  return source?.userId === userId ? teamOrigin(source.origin) : null;
}

export function clearTeamSource(c: Context<AppEnv>, userId: string, origin: string) {
  if (teamSource(c, userId) === origin) deleteCookie(c, SOURCE_COOKIE, { path: workspacePath(c.env, "/api/teams") });
}
