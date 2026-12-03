/**
 * チャンネル（Slack 風のチャット）の、画面と ChatRoom（Durable Object）のやりとり。
 * WebSocket の文字列メッセージで、JSON の t が種類。
 *
 * 本文はプレーンテキスト。メンションは <@ユーザーID> の形で埋め込む（表示するときに名前にする）。
 */
import type { Access } from "./types";

export interface ChatFile {
  url: string;
  name: string;
  size: number;
  type: string;
}

export interface ChatReaction {
  emoji: string;
  users: string[];
}

export interface ChatMessage {
  /** チャンネルの中の通し番号（スレッドの返信も同じ番号の列） */
  seq: number;
  /** 送った画面が付けた ID（送信中の表示と重ならないように） */
  id: string;
  /** スレッドの返信なら親メッセージの番号 */
  parent: number | null;
  userId: string;
  body: string;
  files: ChatFile[];
  createdAt: number;
  editedAt: number | null;
  deleted: boolean;
  replyCount: number;
  lastReplyAt: number | null;
  /** 返信した人（最近の 3 人まで） */
  replyUsers: string[];
  reactions: ChatReaction[];
}

export const CHAT_PAGE = 50;
export const CHAT_MAX_BODY = 8000;
export const CHAT_MAX_FILES = 10;
/** すぐ押せるリアクション */
export const QUICK_REACTIONS = ["👍", "❤️", "😄", "🎉", "👀", "✅", "🙏", "🔥"];

export type ChatClientMessage =
  | { t: "send"; id: string; body: string; parent?: number | null; files?: ChatFile[] }
  | { t: "edit"; seq: number; body: string }
  | { t: "delete"; seq: number }
  | { t: "react"; seq: number; emoji: string }
  /** before: これより古いもの / parent: スレッドの返信 / around: その番号の前後 */
  | { t: "history"; before?: number; parent?: number; around?: number }
  | { t: "read"; seq: number }
  /** 権限が変わったので確かめ直してほしい */
  | { t: "recheck" };

export type ChatServerMessage =
  | { t: "init"; messages: ChatMessage[]; hasMore: boolean; access: Access; lastRead: number; archived: boolean }
  | { t: "msg"; message: ChatMessage }
  | { t: "history"; parent: number | null; messages: ChatMessage[]; hasMore: boolean; around?: number }
  | { t: "access"; access: Access; archived: boolean }
  | { t: "error"; message: string; id?: string };

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g;

/** 本文に含まれるメンションのユーザー ID */
export function mentionIds(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((m) => m[1]))];
}

/** 本文のメンションを @名前 にした文字列（検索・通知・取り込み用） */
export function plainBody(body: string, nameOf: (id: string) => string | undefined): string {
  return body.replace(MENTION, (_, id: string) => `@${nameOf(id) ?? id}`);
}
