import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export interface ChatUnread {
  pageId: string;
  unread: boolean;
  mentions: number;
}

const EMPTY = new Map<string, ChatUnread>();

/** チャンネルごとの未読（サイドバーの太字・メンションの数）。新しいメッセージが届くと WorkspaceHub 経由で読み直す */
export function useChatUnread(): Map<string, ChatUnread> {
  const q = useQuery({
    queryKey: ["chat-unread"],
    queryFn: async () => new Map((await api<ChatUnread[]>("/api/chat/unread")).map((u) => [u.pageId, u])),
    staleTime: 60_000,
  });
  return q.data ?? EMPTY;
}
