import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatClientMessage, ChatFile, ChatMessage, ChatServerMessage } from "../../shared/chat";
import type { Access } from "../../shared/types";

/**
 * チャンネルの部屋（ChatRoom）へのつなぎ。自動で再接続し、送信中のメッセージは再接続後に送り直す
 * （サーバーは同じ ID の送信を二度は保存しない）。
 */
export interface PendingMessage {
  id: string;
  body: string;
  parent: number | null;
  files: ChatFile[];
  createdAt: number;
}

interface Store {
  all: Map<number, ChatMessage>;
  hasMore: boolean;
  /** スレッドを読み込み済みの親 */
  threads: Set<number>;
}

export function useChat(pageId: string, me: string) {
  const [store, setStore] = useState<Store>({ all: new Map(), hasMore: false, threads: new Set() });
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [access, setAccess] = useState<Access>("view");
  const [lastRead, setLastRead] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [around, setAround] = useState<{ seq: number; at: number } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pendingRef = useRef<PendingMessage[]>([]);
  pendingRef.current = pending;

  const merge = useCallback((messages: ChatMessage[], patch?: Partial<Omit<Store, "all">>) => {
    setStore((s) => {
      const all = new Map(s.all);
      for (const m of messages) all.set(m.seq, m);
      return { ...s, ...patch, all };
    });
    const mine = new Set(messages.filter((m) => m.userId === me).map((m) => m.id));
    if (mine.size) setPending((ps) => ps.filter((p) => !mine.has(p.id)));
  }, [me]);

  const raw = useCallback((msg: ChatClientMessage) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  useEffect(() => {
    let stopped = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    setStore({ all: new Map(), hasMore: false, threads: new Set() });
    setPending([]);
    setLastRead(null);
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/parties/chat-room/${encodeURIComponent(pageId)}`);
      wsRef.current = ws;
      setStatus("connecting");
      ws.onopen = () => {
        retry = 0;
        setStatus("connected");
        // 切れている間に送れなかったものを送り直す
        for (const p of pendingRef.current) ws.send(JSON.stringify({ t: "send", id: p.id, body: p.body, parent: p.parent, files: p.files } satisfies ChatClientMessage));
      };
      ws.onmessage = (ev) => {
        let m: ChatServerMessage;
        try {
          m = JSON.parse(ev.data as string) as ChatServerMessage;
        } catch {
          return;
        }
        switch (m.t) {
          case "init":
            setAccess(m.access);
            setLastRead((r) => r ?? m.lastRead);
            setStore((s) => {
              const all = new Map(s.all);
              for (const x of m.messages) all.set(x.seq, x);
              // 前に古いものまで読み込んでいたら、その「さらに前」の有無はそのまま
              const oldest = Math.min(...[...s.all.values()].filter((x) => x.parent === null).map((x) => x.seq));
              const hasMore = s.all.size && oldest < (m.messages[0]?.seq ?? Infinity) ? s.hasMore : m.hasMore;
              return { ...s, all, hasMore };
            });
            break;
          case "msg":
            merge([m.message]);
            break;
          case "history":
            if (m.parent !== null) {
              const parent = m.parent;
              setStore((s) => ({ ...s, threads: new Set([...s.threads, parent]) }));
              merge(m.messages);
            } else {
              merge(m.messages, m.around !== undefined ? {} : { hasMore: m.hasMore });
              if (m.around !== undefined) setAround({ seq: m.around, at: Date.now() });
            }
            break;
          case "access":
            setAccess(m.archived && m.access !== "view" ? "view" : m.access);
            break;
          case "error":
            setError(m.message);
            if (m.id) setPending((ps) => ps.filter((p) => p.id !== m.id));
            break;
        }
      };
      ws.onclose = (ev) => {
        setStatus("disconnected");
        if (stopped || ev.code === 4003 || ev.code === 4004) return;
        retry = Math.min(retry + 1, 6);
        timer = setTimeout(connect, 500 * 2 ** retry);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [pageId, merge]);

  const top = useMemo(() => [...store.all.values()].filter((m) => m.parent === null).sort((a, b) => a.seq - b.seq), [store.all]);

  return {
    status,
    access,
    lastRead,
    error,
    clearError: () => setError(null),
    messages: top,
    hasMore: store.hasMore,
    pending,
    around,
    byId: (seq: number) => store.all.get(seq),
    thread: (parent: number) => [...store.all.values()].filter((m) => m.parent === parent).sort((a, b) => a.seq - b.seq),
    threadLoaded: (parent: number) => store.threads.has(parent),
    send: (body: string, parent: number | null, files: ChatFile[] = []) => {
      const p: PendingMessage = { id: crypto.randomUUID(), body, parent, files, createdAt: Date.now() };
      setPending((ps) => [...ps, p]);
      raw({ t: "send", id: p.id, body, parent, files });
    },
    edit: (seq: number, body: string) => raw({ t: "edit", seq, body }),
    remove: (seq: number) => raw({ t: "delete", seq }),
    react: (seq: number, emoji: string) => raw({ t: "react", seq, emoji }),
    loadOlder: () => {
      const oldest = top[0]?.seq;
      if (oldest !== undefined) raw({ t: "history", before: oldest });
    },
    loadThread: (parent: number) => raw({ t: "history", parent }),
    jumpTo: (seq: number) => raw({ t: "history", around: seq }),
    markRead: (seq: number) => raw({ t: "read", seq }),
    recheck: () => raw({ t: "recheck" }),
  };
}

export type ChatHandle = ReturnType<typeof useChat>;
