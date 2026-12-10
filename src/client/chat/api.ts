import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import type { User, UserGroup } from "../../shared/types";
import type { ChatActivityItem, ChatBookmark, ChatBookmarkDraft, ChatBookmarkPosition, ChatBrowseItem, ChatChannelDetail, ChatConversation, ChatOverview, ChatSavedItem, ChatThreadItem, GuestInvite, GuestSettings } from "../../shared/chat";
import { useApp } from "../lib/app";

/** チャット画面の API（/api/chat）。メッセージそのものは useChat（WebSocket） */
/** チャンネルの通知の段階: すべてのメッセージ / メンションと自分のスレッドへの返信（標準）/ オフ（メンションだけ） */
export type NotifyLevel = "all" | "default" | "off";

const bookmarksPath = (pageId: string) => `/api/chat/channels/${encodeURIComponent(pageId)}/bookmarks`;

export const ChatApi = {
  groups: () => api<Pick<UserGroup, "id" | "name">[]>("/api/chat/groups"),
  overview: () => api<ChatOverview>("/api/chat/overview"),
  browse: () => api<ChatBrowseItem[]>("/api/chat/browse"),
  createChannel: (body: { name: string; private?: boolean; topic?: string; members?: string[] }) =>
    api<{ id: string; name: string }>("/api/chat/channels", { method: "POST", json: body }),
  channel: (id: string) => api<ChatChannelDetail>(`/api/chat/channels/${encodeURIComponent(id)}`),
  bookmarks: (pageId: string, signal: AbortSignal) => api<ChatBookmark[]>(bookmarksPath(pageId), { signal }),
  createBookmark: (pageId: string, json: ChatBookmarkDraft) => api<{ id: string }>(bookmarksPath(pageId), { method: "POST", json }),
  editBookmark: (pageId: string, id: string, json: { name: string; folderId: string | null }) =>
    api(`${bookmarksPath(pageId)}/${encodeURIComponent(id)}`, { method: "PATCH", json }),
  moveBookmark: (pageId: string, id: string, json: ChatBookmarkPosition) =>
    api(`${bookmarksPath(pageId)}/${encodeURIComponent(id)}/position`, { method: "PATCH", json }),
  deleteBookmark: (pageId: string, id: string) => api(`${bookmarksPath(pageId)}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  invites: (id: string) => api<GuestInvite[]>(`/api/chat/channels/${encodeURIComponent(id)}/invites`),
  createInvite: (id: string, body: { email: string; days: 7 | 30 | 90 | null }) =>
    api<{ id: string; url: string; expiresAt: number }>(`/api/chat/channels/${encodeURIComponent(id)}/invites`, { method: "POST", json: body }),
  revokeInvite: (id: string, inviteId: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" }),
  updateChannel: (id: string, body: { name?: string; topic?: string; private?: boolean; everyone?: boolean; guests?: boolean }) =>
    api(`/api/chat/channels/${encodeURIComponent(id)}`, { method: "PATCH", json: body }),
  join: (id: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/join`, { method: "POST" }),
  leave: (id: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/leave`, { method: "POST" }),
  /** サイドバーの並び順（ids の順に並べる。reset で名前順に戻す） */
  setOrder: (ids: string[], reset = false) => api("/api/chat/order", { method: "PUT", json: { ids, reset } }),
  setMine: (id: string, body: { muted?: boolean; starred?: boolean; notify?: NotifyLevel }) => api(`/api/chat/channels/${encodeURIComponent(id)}/me`, { method: "PATCH", json: body }),
  members: (id: string) => api<{ members: string[]; everyone: boolean }>(`/api/chat/channels/${encodeURIComponent(id)}/members`),
  addMembers: (id: string, userIds: string[]) =>
    api<{ added: string[]; skipped: string[] }>(`/api/chat/channels/${encodeURIComponent(id)}/members`, { method: "POST", json: { userIds } }),
  removeMember: (id: string, userId: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  openDm: (userIds: string[]) => api<{ id: string }>("/api/chat/dms", { method: "POST", json: { userIds } }),
  threads: () => api<ChatThreadItem[]>("/api/chat/threads"),
  starThread: (pageId: string, root: number, starred: boolean) => api("/api/chat/threads/star", { method: "POST", json: { pageId, root, starred } }),
  activity: () => api<ChatActivityItem[]>("/api/chat/activity"),
  readActivity: (id: string) => api(`/api/chat/activity/${encodeURIComponent(id)}/read`, { method: "POST" }),
  saved: () => api<ChatSavedItem[]>("/api/chat/saved"),
  save: (pageId: string, seq: number) => api("/api/chat/saved", { method: "POST", json: { pageId, seq } }),
  unsave: (pageId: string, seq: number) => api(`/api/chat/saved/${encodeURIComponent(pageId)}/${seq}`, { method: "DELETE" }),
};

/** @ の候補に出すグループ。メンバーの一覧は管理画面だけが取得する。 */
export function useChatGroups() {
  const { me } = useApp();
  return useQuery({ queryKey: ["chat-groups"], queryFn: ChatApi.groups, staleTime: 30_000, enabled: me.role !== "guest" }).data;
}

/** サイドバー（参加しているチャンネル・DM と未読）。新しいメッセージなどで WorkspaceHub から読み直す */
export function useChatOverview() {
  return useQuery({ queryKey: ["chat-overview"], queryFn: ChatApi.overview, staleTime: 30_000 });
}

export function useChatBrowse() {
  const { me } = useApp();
  const enabled = me.role !== "guest";
  const { data, isLoading } = useQuery({ queryKey: ["chat-browse"], queryFn: ChatApi.browse, staleTime: 30_000, enabled });
  return { data: enabled ? data : undefined, isLoading };
}

/** Kumo のサイドバーの「チャット」に出す数: 未読の DM・メンション・返信のあるスレッド */
export function useChatBadge(): number {
  const o = useChatOverview().data;
  if (!o) return 0;
  let n = o.threadsUnread;
  for (const c of o.conversations) n += c.dm ? (c.muted ? 0 : c.unreadCount) : c.mentions;
  return n;
}

/** 保存したメッセージ（pageId:seq の集合）と、保存する・外す */
export function useSaved() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["chat-saved"], queryFn: ChatApi.saved, staleTime: 60_000 });
  const keys = useMemo(() => new Set((q.data ?? []).map((s) => `${s.pageId}:${s.seq}`)), [q.data]);
  const toggle = useCallback(
    async (pageId: string, seq: number) => {
      const on = !keys.has(`${pageId}:${seq}`);
      await (on ? ChatApi.save(pageId, seq) : ChatApi.unsave(pageId, seq));
      await qc.invalidateQueries({ queryKey: ["chat-saved"] });
      return on;
    },
    [keys, qc],
  );
  return { items: q.data, isLoading: q.isLoading, has: (pageId: string, seq: number) => keys.has(`${pageId}:${seq}`), toggle };
}

/** 会話の表示名: チャンネルは名前、DM は自分以外の参加者の名前 */
export function conversationName(c: Pick<ChatConversation, "dm" | "name" | "members">, me: User, userById: (id: string) => User | undefined): string {
  if (!c.dm) return c.name;
  const others = c.members.filter((u) => u !== me.id);
  if (!c.members.length) return c.name;
  if (!others.length) return t("{0}（自分）", me.name);
  return others.map((u) => userById(u)?.name ?? "?").join(", ");
}

/** 一覧の並び: スターなし・ありはそれぞれ、チャンネルは名前順、DM は新しい順 */
export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
/** ドラッグで並べた順（並べていないものは後ろに名前順） */
export const byPosition = (a: { name: string; position: number | null }, b: { name: string; position: number | null }) =>
  (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) || byName(a, b);

/** 外部ゲストの管理（管理者） */
export interface GuestAdmin {
  settings: GuestSettings;
  demo: boolean;
  guests: { id: string; name: string; email: string; lastLoginAt: number | null; channels: { id: string; name: string; expiresAt: number | null; joinedAt: number; invitedBy: string | null }[] }[];
  invites: { id: string; email: string; channel: { id: string; name: string }; invitedBy: string | null; createdAt: number; expiresAt: number }[];
}
export const GuestAdminApi = {
  get: () => api<GuestAdmin>("/api/admin/guests"),
  saveSettings: (s: GuestSettings) => api("/api/admin/guests/settings", { method: "PUT", json: s }),
  remove: (userId: string) => api(`/api/admin/guests/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  revokeInvite: (id: string) => api(`/api/admin/guests/invites/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** 見られるチャンネルの一覧（参加していないものも）。名前の表示と # の候補に使う */
export function useChannelList(): { id: string; name: string }[] {
  const overview = useChatOverview().data;
  // 外部ゲストは、参加しているチャンネルだけ（チャンネルを探す API は使えない）
  const browse = useChatBrowse();
  return useMemo(() => {
    const map = new Map<string, string>();
    for (const c of browse.data ?? []) if (c.canView) map.set(c.id, c.name);
    for (const c of overview?.conversations ?? []) if (!c.dm) map.set(c.id, c.name);
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort(byName);
  }, [browse.data, overview]);
}

/** スレッドのお気に入り（一覧から引く）と、お気に入りにする・外す */
export function useThreadStar(pageId: string, root: number) {
  const qc = useQueryClient();
  const threads = useQuery({ queryKey: ["chat-threads"], queryFn: ChatApi.threads, staleTime: 10_000 });
  const starred = !!threads.data?.some((x) => x.pageId === pageId && x.root === root && x.starred);
  const toggle = async () => {
    await ChatApi.starThread(pageId, root, !starred);
    await qc.invalidateQueries({ queryKey: ["chat-threads"] });
    return !starred;
  };
  return { starred, toggle };
}
