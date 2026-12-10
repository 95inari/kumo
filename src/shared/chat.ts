/**
 * チャンネル（Slack 風のチャット）の、画面と ChatRoom（Durable Object）のやりとり。
 * WebSocket の文字列メッセージで、JSON の t が種類。
 *
 * 本文はプレーンテキスト。メンションは <@ユーザーID>、グループは <@&グループID> を使う。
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
  /** ピン留めした時刻と人 */
  pinnedAt: number | null;
  pinnedBy: string | null;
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
  /** parent を付けるとスレッドを読んだ（スレッドの一覧の未読を消す） */
  | { t: "read"; seq: number; parent?: number }
  /** 入力中（数秒おきに送る） */
  | { t: "typing"; parent?: number | null }
  /** ピン留めする・外す */
  | { t: "pin"; seq: number }
  /** ピン留めの一覧 */
  | { t: "pins" }
  /** 権限が変わったので確かめ直してほしい */
  | { t: "recheck" };

export type ChatServerMessage =
  | { t: "init"; messages: ChatMessage[]; hasMore: boolean; access: Access; lastRead: number; archived: boolean }
  | { t: "msg"; message: ChatMessage }
  | { t: "history"; parent: number | null; messages: ChatMessage[]; hasMore: boolean; around?: number }
  | { t: "access"; access: Access; archived: boolean }
  | { t: "typing"; userId: string; parent: number | null }
  | { t: "pins"; messages: ChatMessage[] }
  | { t: "bookmarks" }
  | { t: "error"; message: string; id?: string };

// ===== チャット画面の API（/api/chat） =====

/** サイドバーに出す会話（参加しているチャンネルと DM） */
export interface ChatConversation {
  id: string;
  /** チャンネル名（DM は参加者の名前を並べたもの。表示は members から作る） */
  name: string;
  dm: boolean;
  /** 非公開チャンネル（招待された人だけ） */
  private: boolean;
  /** 全員が参加するチャンネル（抜けられない） */
  everyone: boolean;
  topic: string;
  /** DM の参加者（自分を含む） */
  members: string[];
  createdBy: string | null;
  /** 外部ゲストを招待できるチャンネル */
  guests: boolean;
  /** 通知をオフ（メンションだけ知らせる） */
  muted: boolean;
  /** チャンネルの新しいメッセージをすべて知らせる（muted と同時にはオンにならない。DM は常に false） */
  notifyAll: boolean;
  starred: boolean;
  /** サイドバーでドラッグして並べた順（null なら名前順） */
  position: number | null;
  unread: boolean;
  /** 未読のメッセージの数（だいたい） */
  unreadCount: number;
  /** 未読のメンションの数 */
  mentions: number;
  lastAt: number;
}

export interface ChatOverview {
  conversations: ChatConversation[];
  /** 未読の返信があるスレッドの数 */
  threadsUnread: number;
  /** 未読のメンション・返信の数 */
  activityUnread: number;
}

/** チャンネルを探す（/api/chat/browse） */
export interface ChatBrowseItem {
  id: string;
  name: string;
  private: boolean;
  everyone: boolean;
  canView: boolean;
  topic: string;
  memberCount: number | null;
  joined: boolean;
  createdAt?: number;
  createdBy?: string | null;
}

/** 参加しているスレッド（/api/chat/threads） */
export interface ChatThreadItem {
  pageId: string;
  name: string;
  dm: boolean;
  root: number;
  rootUserId: string | null;
  rootText: string;
  lastText: string;
  lastUserId: string | null;
  lastReplyAt: number;
  unread: boolean;
  /** お気に入り */
  starred: boolean;
}

/** メンション・返信（/api/chat/activity） */
export interface ChatActivityItem {
  id: string;
  kind: "mention" | "reply";
  pageId: string;
  name: string;
  dm: boolean;
  anchor: string | null;
  actorId: string | null;
  body: string;
  readAt: number | null;
  createdAt: number;
}

/** 保存したメッセージ（/api/chat/saved） */
export interface ChatSavedItem {
  pageId: string;
  name: string;
  dm: boolean;
  seq: number;
  parent: number | null;
  text: string;
  authorId: string | null;
  messageAt: number;
  savedAt: number;
}

/** 会話 1 つの情報（/api/chat/channels/:id）。会話の画面のヘッダーと詳細に使う */
export type ChatBookmarkDraft = { name: string } & (
  | { kind: "folder" }
  | { kind: "thread"; folderId: string | null; root: number; reply: number | null }
);

export type ChatBookmark = ChatBookmarkDraft & { id: string };

export type ChatBookmarkPosition = { folderId: string | null } & (
  | { side: "end" }
  | { side: "before" | "after"; anchorId: string }
);

export interface ChatChannelDetail {
  id: string;
  name: string;
  dm: boolean;
  private: boolean;
  everyone: boolean;
  /** 外部ゲストを招待できる */
  guests: boolean;
  topic: string;
  createdBy: string | null;
  createdAt: number;
  access: Access;
  archived: boolean;
  /** 非公開・全員参加・外部ゲストの切り替えと、人を外すことができる（作った人か管理者） */
  owner: boolean;
  /** 外部ゲストを招待できる（管理者が機能をオンにしていて、招待できる人に入っている） */
  canInviteGuests: boolean;
}

/** 外部ゲストの招待（トークンは作ったときに一度だけ返す） */
export interface GuestInvite {
  id: string;
  email: string;
  invitedBy: string | null;
  createdAt: number;
  expiresAt: number;
  accessDays: number | null;
  acceptedAt: number | null;
  revokedAt: number | null;
}

/** 外部ゲストの設定（管理者） */
export interface GuestSettings {
  /** 外部ゲストを使う（既定はオフ） */
  enabled: boolean;
  /** 招待できる人: owners = 管理者とチャンネルを作った人 / admins = 管理者だけ */
  inviters: "owners" | "admins";
  /** ゲストの人数の上限 */
  maxGuests: number;
  /** 招待できるメールのドメイン（空ならどこでも） */
  allowDomains: string[];
  /** 招待できないメールのドメイン */
  denyDomains: string[];
}

/** チャンネル名: 前後の空白と先頭の # を除き、空白は - に、英字は小文字に（80 文字まで） */
export function channelName(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim().replace(/\s+/g, "-").toLowerCase().slice(0, 80);
}

/** メッセージへの目印（?m=）: スレッドの返信は 親/返信 */
export const messageAnchor = (m: { seq: number; parent: number | null }) => (m.parent ? `${m.parent}/${m.seq}` : String(m.seq));

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g;
export const GROUP_MENTION = /<@&([A-Za-z0-9_-]{1,64})>/g;

/** 本文に含まれるメンションのユーザー ID */
export function mentionIds(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((m) => m[1]))];
}

/** コードの中の記法は書き方の例として扱い、通知しない。 */
export function groupMentionIds(body: string): string[] {
  const text = body.replace(/```[\s\S]*?```|`[^`\n]+`/g, "");
  return [...new Set([...text.matchAll(GROUP_MENTION)].map((m) => m[1]))];
}

/** 本文のメンションを @名前 にした文字列（検索・通知・取り込み用） */
export function plainBody(body: string, nameOf: (id: string) => string | undefined, groupNameOf?: (id: string) => string | undefined): string {
  return body.replace(/<@(&?)([A-Za-z0-9_-]{1,64})>/g, (_, group: string, id: string) => `@${(group ? groupNameOf?.(id) : nameOf(id)) ?? id}`);
}
