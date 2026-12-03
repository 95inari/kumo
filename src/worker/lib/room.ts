import type { Env } from "../env";
import { H_ACCESS, H_SESSION, H_SHARE, H_USER } from "../env";
import type { Access, User } from "../../shared/types";
import { getPageAccess } from "../access";
import { sessionRole } from "../auth";
import { canViewWithShareToken } from "./share";

/**
 * DocRoom / BoardRoom で共通の、接続ごとの権限の扱い。
 *
 * 画面とのやりとり（WebSocket の文字列メッセージ）:
 *   サーバー → 画面 { kind: "access", access, archived? }      開いている間に権限が変わった（以前の版の画面も受け取る）
 *   サーバー → 画面 { kind: "access-now", access, archived? }  いまの権限（つないだとき・確かめ直しを頼まれたとき）
 *   画面 → サーバー { kind: "recheck" }                       ページの権限が変わったと分かったので、確かめ直してほしい
 * 画面はサーバーが「編集できる」と言うまで編集させない（言う前の変更はサーバーで捨てられ、保存されないため）
 */

export interface ConnState {
  user: User | null; // 公開リンク経由なら null
  access: Access;
  sessionId: string | null;
  /** 公開リンク経由ならそのトークン */
  share: string | null;
}

export function connStateFrom(h: Headers): ConnState {
  const userRaw = h.get(H_USER);
  return {
    user: userRaw ? (JSON.parse(userRaw) as User) : null,
    access: (h.get(H_ACCESS) as Access) ?? "view",
    sessionId: h.get(H_SESSION),
    share: h.get(H_SHARE) || null,
  };
}

export const canWrite = (s: ConnState | null) => !!s && (s.access === "edit" || s.access === "full");

export function accessMessage(kind: "access" | "access-now", access: Access, archived = false): string {
  return JSON.stringify(archived ? { kind, access, archived } : { kind, access });
}

/** 画面から届いた文字列メッセージが「確かめ直して」か */
export function isRecheckRequest(message: string): boolean {
  try {
    return (JSON.parse(message) as { kind?: unknown } | null)?.kind === "recheck";
  } catch {
    return false;
  }
}

export type Recheck = { close: [code: number, reason: string] } | { access: Access; archived: boolean; role?: User["role"] };

/**
 * 接続のセッション・権限を確かめ直す。
 * shareOk: 同じ公開リンクで見ている人の分は、まとめて1回だけ調べる
 */
export async function recheckConnection(env: Env, pageId: string, s: ConnState, shareOk: Map<string, Promise<boolean>>): Promise<Recheck> {
  if (!s.user) {
    // 公開リンク: 公開が止められていたら切る
    if (!s.share) return { access: s.access, archived: false };
    if (!shareOk.has(s.share)) shareOk.set(s.share, canViewWithShareToken(env, s.share, pageId));
    return (await shareOk.get(s.share)) ? { access: s.access, archived: false } : { close: [4003, "share revoked"] };
  }
  const role = s.sessionId ? await sessionRole(env, s.sessionId) : s.user.role;
  if (!role) return { close: [4001, "session revoked"] };
  const { access, archived } = await getPageAccess(env, { ...s.user, role }, pageId);
  if (access === "none") return { close: [4003, "forbidden"] };
  // ゴミ箱のページは閲覧のみ（接続したときと同じ扱い）
  return { access: archived ? "view" : access, archived, role };
}
