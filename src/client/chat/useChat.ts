import { appPath } from "../lib/workspace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
  const qc = useQueryClient();
  const [store, setStore] = useState<Store>({ all: new Map(), hasMore: false, threads: new Set() });
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [access, setAccess] = useState<Access>("view");
  const [lastRead, setLastRead] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [around, setAround] = useState<{ seq: number; at: number } | null>(null);
  /** 入力中の人（ユーザー ID → スレッドの親・最後に届いた時刻） */
  const [typing, setTyping] = useState<Record<string, { parent: number | null; at: number }>>({});
  /** ピン留めの一覧（開いたときに読み込む） */
  const [pins, setPins] = useState<ChatMessage[] | null>(null);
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

  // 入力中の表示は、届かなくなって 6 秒で消す
  useEffect(() => {
    const timer = setInterval(() => {
      setTyping((ty) => {
        const now = Date.now();
        const keys = Object.keys(ty).filter((u) => now - ty[u].at < 6000);
        return keys.length === Object.keys(ty).length ? ty : Object.fromEntries(keys.map((u) => [u, ty[u]]));
      });
    }, 2000);
    return () => clearInterval(timer);
  }, []);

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
    setTyping({});
    setPins(null);
    const clearAccess = () => {
      setAccess("none");
      setStore({ all: new Map(), hasMore: false, threads: new Set() });
      setPending([]);
      setTyping({});
      setPins(null);
    };
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}${appPath(`/parties/chat-room/${encodeURIComponent(pageId)}`)}`);
      wsRef.current = ws;
      setStatus("connecting");
      ws.onopen = () => {
        if (retry) void qc.invalidateQueries({ queryKey: ["chat-bookmarks", pageId] });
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
          case "msg": {
            const msg = m.message;
            merge([msg]);
            // 書き込んだ人の「入力中」は消す
            setTyping((ty) => {
              if (!ty[msg.userId]) return ty;
              const next = { ...ty };
              delete next[msg.userId];
              return next;
            });
            setPins((ps) => {
              if (!ps) return ps;
              const rest = ps.filter((p) => p.seq !== msg.seq);
              return msg.pinnedAt && !msg.deleted ? [msg, ...rest].sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)) : rest;
            });
            break;
          }
          case "typing":
            if (m.userId !== me) setTyping((ty) => ({ ...ty, [m.userId]: { parent: m.parent, at: Date.now() } }));
            break;
          case "pins":
            setPins(m.messages);
            break;
          case "bookmarks":
            void qc.invalidateQueries({ queryKey: ["chat-bookmarks", pageId] });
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
            if (m.access === "none") {
              clearAccess();
              ws.close(4003, "forbidden");
              break;
            }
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
        if (stopped) return;
        if (ev.code === 4003 || ev.code === 4004) return clearAccess();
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
  }, [pageId, merge, me, qc]);

  const top = useMemo(() => [...store.all.values()].filter((m) => m.parent === null).sort((a, b) => a.seq - b.seq), [store.all]);

  return {
    pageId,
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
    markThreadRead: (parent: number) => raw({ t: "read", seq: 0, parent }),
    recheck: () => raw({ t: "recheck" }),
    typing,
    sendTyping: (parent: number | null) => raw({ t: "typing", parent }),
    pins,
    loadPins: () => raw({ t: "pins" }),
    pin: (seq: number) => raw({ t: "pin", seq }),
  };
}

export type ChatHandle = ReturnType<typeof useChat>;
