import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import type { User } from "../../shared/types";
import type { ChatActivityItem, ChatBrowseItem, ChatConversation, ChatOverview, ChatSavedItem, ChatThreadItem } from "../../shared/chat";

/** チャット画面の API（/api/chat）。メッセージそのものは useChat（WebSocket） */
export const ChatApi = {
  overview: () => api<ChatOverview>("/api/chat/overview"),
  browse: () => api<ChatBrowseItem[]>("/api/chat/browse"),
  createChannel: (body: { name: string; private?: boolean; topic?: string; members?: string[] }) =>
    api<{ id: string; name: string }>("/api/chat/channels", { method: "POST", json: body }),
  updateChannel: (id: string, body: { name?: string; topic?: string; private?: boolean; everyone?: boolean }) =>
    api(`/api/chat/channels/${encodeURIComponent(id)}`, { method: "PATCH", json: body }),
  join: (id: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/join`, { method: "POST" }),
  leave: (id: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/leave`, { method: "POST" }),
  setMine: (id: string, body: { muted?: boolean; starred?: boolean }) => api(`/api/chat/channels/${encodeURIComponent(id)}/me`, { method: "PATCH", json: body }),
  members: (id: string) => api<{ members: string[]; everyone: boolean }>(`/api/chat/channels/${encodeURIComponent(id)}/members`),
  addMembers: (id: string, userIds: string[]) =>
    api<{ added: string[]; skipped: string[] }>(`/api/chat/channels/${encodeURIComponent(id)}/members`, { method: "POST", json: { userIds } }),
  removeMember: (id: string, userId: string) => api(`/api/chat/channels/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  openDm: (userIds: string[]) => api<{ id: string }>("/api/chat/dms", { method: "POST", json: { userIds } }),
  threads: () => api<ChatThreadItem[]>("/api/chat/threads"),
  activity: () => api<ChatActivityItem[]>("/api/chat/activity"),
  readActivity: (id: string) => api(`/api/chat/activity/${encodeURIComponent(id)}/read`, { method: "POST" }),
  saved: () => api<ChatSavedItem[]>("/api/chat/saved"),
  save: (pageId: string, seq: number) => api("/api/chat/saved", { method: "POST", json: { pageId, seq } }),
  unsave: (pageId: string, seq: number) => api(`/api/chat/saved/${encodeURIComponent(pageId)}/${seq}`, { method: "DELETE" }),
};

/** サイドバー（参加しているチャンネル・DM と未読）。新しいメッセージなどで WorkspaceHub から読み直す */
export function useChatOverview() {
  return useQuery({ queryKey: ["chat-overview"], queryFn: ChatApi.overview, staleTime: 30_000 });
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

/** 見られるチャンネルの一覧（参加していないものも）。名前の表示と # の候補に使う */
export function useChannelList(): { id: string; name: string }[] {
  const overview = useChatOverview().data;
  const browse = useQuery({ queryKey: ["chat-browse"], queryFn: ChatApi.browse, staleTime: 5 * 60_000 });
  return useMemo(() => {
    const map = new Map<string, string>();
    for (const c of browse.data ?? []) map.set(c.id, c.name);
    for (const c of overview?.conversations ?? []) if (!c.dm) map.set(c.id, c.name);
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort(byName);
  }, [browse.data, overview]);
}
