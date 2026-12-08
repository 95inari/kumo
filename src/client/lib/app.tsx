import { appPath } from "./workspace";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Api } from "./api";
import { handleNotice, listenNotificationClicks, refreshNotifications } from "./notify";
import { prepareSound } from "./sound";
import { t } from "./i18n";
import type { HubEvent, PageSummary, User } from "../../shared/types";

// ---------- テーマ ----------
export type ThemeMode = "light" | "dark" | "system";

function applyTheme(mode: ThemeMode) {
  const dark = mode === "dark" || (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  return dark;
}

export function useThemeState() {
  const [mode, setMode] = useState<ThemeMode>(() => {
    try {
      return (localStorage.getItem("kumo-theme") as ThemeMode) || "system";
    } catch {
      return "system";
    }
  });
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    setIsDark(applyTheme(mode));
    try {
      localStorage.setItem("kumo-theme", mode);
    } catch {
      /* ignore */
    }
    if (mode !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const fn = () => setIsDark(applyTheme("system"));
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [mode]);
  return { mode, setMode, isDark };
}

// ---------- アプリ全体のコンテキスト ----------
interface AppCtx {
  me: User;
  users: User[];
  userById: (id: string | null | undefined) => User | undefined;
  pages: PageSummary[];
  pageById: (id: string | null | undefined) => PageSummary | undefined;
  favorites: string[];
  viewers: Record<string, string[]>;
  online: Set<string>;
  setViewingPage: (pageId: string | null) => void;
  theme: ReturnType<typeof useThemeState>;
  sidebarOpen: boolean;
  setSidebarOpen: (v: boolean) => void;
  hubConnected: boolean;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside provider");
  return v;
}

export function AppProvider({ me, children }: { me: User; children: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // 通知: 端末の通知を押したら、その会話へ。起動したときに、プッシュの登録をこのログインに結びつけ直す
  useEffect(() => {
    void refreshNotifications(me.id);
    // 通知音を鳴らせるよう、最初の操作で音の準備をしておく
    prepareSound();
    return listenNotificationClicks((url) => navigateRef.current(url));
  }, [me.id]);
  const theme = useThemeState();
  const usersQ = useQuery({ queryKey: ["users"], queryFn: Api.users });
  // 外部ゲストはページの一覧を使えない（チャットだけ）
  const pagesQ = useQuery({ queryKey: ["pages"], queryFn: Api.pages, enabled: me.role !== "guest" });
  const [viewers, setViewers] = useState<Record<string, string[]>>({});
  const [hubConnected, setHubConnected] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 768);
  const wsRef = useRef<WebSocket | null>(null);
  const viewingRef = useRef<string | null>(null);

  // WorkspaceHub への接続（自動再接続）
  useEffect(() => {
    let stopped = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}${appPath("/parties/workspace-hub/main")}`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setHubConnected(true);
        ws.send(JSON.stringify({ type: "presence", pageId: viewingRef.current }));
        // 切断中の変更を取りこぼさないように再取得
        void qc.invalidateQueries({ queryKey: ["pages"] });
      };
      ws.onmessage = (ev) => {
        let e: HubEvent;
        try {
          e = JSON.parse(ev.data as string) as HubEvent;
        } catch {
          return;
        }
        switch (e.type) {
          case "presence":
            setViewers(e.viewers);
            break;
          case "pages":
            void qc.invalidateQueries({ queryKey: ["pages"] });
            void qc.invalidateQueries({ queryKey: ["page"] });
            void qc.invalidateQueries({ queryKey: ["chat-channel"] });
            void qc.invalidateQueries({ queryKey: ["chat-browse"] });
            void qc.invalidateQueries({ queryKey: ["chat-overview"] });
            void qc.invalidateQueries({ queryKey: ["notifications"] });
            void qc.invalidateQueries({ queryKey: ["recents"] });
            void qc.invalidateQueries({ queryKey: ["trash"] });
            void qc.invalidateQueries({ queryKey: ["templates"] });
            break;
          case "database":
            void qc.invalidateQueries({ queryKey: ["database", e.databaseId] });
            void qc.invalidateQueries({ queryKey: ["database-any"] });
            break;
          case "notifications":
            if (!e.userId || e.userId === me.id) {
              void qc.invalidateQueries({ queryKey: ["notifications"] });
              void qc.invalidateQueries({ queryKey: ["chat-overview"] });
              void qc.invalidateQueries({ queryKey: ["chat-activity"] });
            }
            break;
          case "chat":
            // 会話に新しいメッセージ（サイドバーの未読・スレッドの一覧を読み直す）
            void qc.invalidateQueries({ queryKey: ["chat-overview"] });
            if (e.parent) void qc.invalidateQueries({ queryKey: ["chat-threads"] });
            break;
          case "notice":
            handleNotice(e, (url) => navigateRef.current(url));
            break;
          case "chat-sync":
            // ほかの端末で読んだ・招待された・チャンネルの設定が変わった など
            void qc.invalidateQueries({ queryKey: ["chat-overview"] });
            if (e.membershipChanged) void qc.invalidateQueries({ queryKey: ["chat-browse"] });
            void qc.invalidateQueries({ queryKey: ["chat-channel", e.pageId] });
            void qc.invalidateQueries({ queryKey: ["chat-members", e.pageId] });
            void qc.invalidateQueries({ queryKey: ["chat-threads"] });
            void qc.invalidateQueries({ queryKey: ["chat-activity"] });
            break;
          case "users":
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["chat-groups"] });
            break;
        }
      };
      ws.onclose = () => {
        setHubConnected(false);
        if (stopped) return;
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
  }, [qc, me.id]);

  const setViewingPage = useCallback((pageId: string | null) => {
    viewingRef.current = pageId;
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "presence", pageId }));
  }, []);

  const value = useMemo<AppCtx>(() => {
    const users = usersQ.data ?? [me];
    const umap = new Map(users.map((u) => [u.id, u]));
    const pages = pagesQ.data?.pages ?? [];
    const pmap = new Map(pages.map((p) => [p.id, p]));
    return {
      me,
      users,
      userById: (id) => (id ? umap.get(id) : undefined),
      pages,
      pageById: (id) => (id ? pmap.get(id) : undefined),
      favorites: pagesQ.data?.favorites ?? [],
      viewers,
      online: new Set(viewers["__online__"] ?? []),
      setViewingPage,
      theme,
      sidebarOpen,
      setSidebarOpen,
      hubConnected,
    };
  }, [me, usersQ.data, pagesQ.data, viewers, setViewingPage, theme, sidebarOpen, hubConnected]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** 公開ページ（ログインなし）用の最小コンテキスト */
export function StaticAppProvider({ pages, children }: { pages: PageSummary[]; children: ReactNode }) {
  const theme = useThemeState();
  const guest: User = { id: "guest", email: "", name: t("ゲスト"), avatarUrl: null, role: "member", color: "#888" };
  const value = useMemo<AppCtx>(() => {
    const pmap = new Map(pages.map((p) => [p.id, p]));
    return {
      me: guest,
      users: [],
      userById: () => undefined,
      pages,
      pageById: (id) => (id ? pmap.get(id) : undefined),
      favorites: [],
      viewers: {},
      online: new Set(),
      setViewingPage: () => {},
      theme,
      sidebarOpen: false,
      setSidebarOpen: () => {},
      hubConnected: false,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, theme]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const pageTitle =(p: { title?: string | null } | undefined | null) => (p?.title?.trim() ? p.title : t("無題"));

export const defaultIcon = (type: string) => (type === "board" ? "🎨" : type === "database" ? "🗂️" : type === "chat" ? "💬" : "📄");
