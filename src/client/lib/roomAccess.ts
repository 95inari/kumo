import type YProvider from "y-partyserver/provider";
import type { Access } from "../../shared/types";

/**
 * ドキュメント・ボードの接続の権限（サーバー側は worker/lib/room.ts）。
 * サーバーが「編集できる」と言うまでは編集させない。言う前の変更はサーバーで捨てられ、保存されないため
 */

export interface RoomAccess {
  access: Access;
  /** ゴミ箱にあるので閲覧のみ */
  archived: boolean;
  /** 開いている間に変わった（false: つないだとき・確かめ直したときの、いまの権限） */
  changed: boolean;
}

export function parseRoomAccess(raw: string): RoomAccess | null {
  let m: { kind?: unknown; access?: unknown; archived?: unknown } | null = null;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || (m.kind !== "access" && m.kind !== "access-now") || typeof m.access !== "string") return null;
  return { access: m.access as Access, archived: m.archived === true, changed: m.kind === "access" };
}

export const canWriteAccess = (a: Access) => a === "edit" || a === "full";

/** ページの権限が変わったと分かったとき、サーバーにも確かめ直してもらう（返事は parseRoomAccess で受ける） */
export function requestRecheck(provider: YProvider | null | undefined) {
  if (provider?.wsconnected) provider.sendMessage(JSON.stringify({ kind: "recheck" }));
}
