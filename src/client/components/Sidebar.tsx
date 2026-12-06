import { appBase, appPath } from "../lib/workspace";
import { useMemo, useState } from "react";
import { useNavigate, useParams, Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import {
  Bell,
  Building2,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Copy,
  Database,
  FileText,
  Home,
  LayoutDashboard,
  Link2,
  LogOut,
  Monitor,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
  Shield,
  Star,
  StarOff,
  Sun,
  Trash2,
  FolderInput,
  LayoutTemplate,
  ListChecks,
  Gamepad2,
  Download,
  Languages,
  BookOpen,
  MessagesSquare,
  BellRing,
  MonitorSmartphone,
} from "lucide-react";
import type { PageSummary, PageType } from "../../shared/types";
import { Api } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { buildChildren, useCreatePage, usePageActions } from "../lib/hooks";
import { Avatar, MenuButton, type MenuItem } from "./ui";
import { MoveDialog } from "./MoveDialog";
import { LanguageDialog, currentLanguageName } from "./LanguagePicker";
import { t } from "../lib/i18n";
import { AiConnectionsDialog } from "./AiConnectionsDialog";
import { useChatBadge } from "../chat/api";
import { NotifyDialog } from "./NotifyDialog";
import { disableNotifications } from "../lib/notify";
import { openInstallGuide } from "./InstallGuide";
import { TeamsDialog } from "./TeamsDialog";

const EXPANDED_KEY = `kumo-expanded${appBase}`;

function loadExpanded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

export function Sidebar({
  onSearch,
  onTrash,
  onInbox,
  onTemplates,
  onGameProject,
  onImport,
}: {
  onSearch: () => void;
  onTrash: () => void;
  onInbox: () => void;
  onTemplates: () => void;
  onGameProject: () => void;
  onImport: () => void;
}) {
  const { me, pages, favorites, pageById, theme, setSidebarOpen } = useApp();
  const createPage = useCreatePage();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState<Set<string>>(loadExpanded);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const config = useQuery({ queryKey: ["auth-config"], queryFn: Api.authConfig, staleTime: Infinity });
  const teamName = config.data?.demo ? null : config.data?.teamName;
  // チャンネルはチャットの画面にまとめる（ページの一覧には出さない）
  const children = useMemo(() => buildChildren(pages.filter((p) => p.type !== "chat")), [pages]);
  const chatBadge = useChatBadge();
  const notifications = useQuery({ queryKey: ["notifications"], queryFn: Api.notifications, refetchInterval: 60_000 });
  const unread = (notifications.data ?? []).filter((n) => !n.readAt).length;

  const toggle = (id: string, open?: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      const willOpen = open ?? !next.has(id);
      if (willOpen) next.add(id);
      else next.delete(id);
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const newItems = (parentId: string | null): MenuItem[] => [
    { label: t("ドキュメント"), icon: <FileText size={15} />, onClick: () => createPage({ type: "doc", parentId }).then(() => parentId && toggle(parentId, true)) },
    { label: t("ボード（ホワイトボード）"), icon: <LayoutDashboard size={15} />, onClick: () => createPage({ type: "board", parentId }).then(() => parentId && toggle(parentId, true)) },
    { label: t("データベース"), icon: <Database size={15} />, onClick: () => createPage({ type: "database", parentId }).then(() => parentId && toggle(parentId, true)) },
    {
      label: t("ナレッジベース"),
      icon: <BookOpen size={15} />,
      onClick: async () => {
        const { id } = await Api.createKnowledgeBase({ parentId });
        if (parentId) toggle(parentId, true);
        navigate(`/p/${id}`);
      },
    },
    { divider: true, label: "" },
    { label: t("テンプレートから作成…"), icon: <LayoutTemplate size={15} />, onClick: onTemplates },
    { label: t("ゲーム開発プロジェクト…"), icon: <Gamepad2 size={15} />, onClick: onGameProject },
    { label: t("Notion から取り込む…"), icon: <Download size={15} />, onClick: onImport },
  ];

  const roots = children.get(null) ?? [];
  const favPages = favorites.map((id) => pageById(id)).filter(Boolean) as PageSummary[];

  return (
    <div className="h-full flex flex-col bg-soft text-[14px] select-none">
      {/* ヘッダー */}
      <div className="flex items-center gap-2 px-3 h-11 shrink-0">
        <MenuButton
          button={({ onClick }) => (
            <button onClick={onClick} className="flex items-center gap-2 flex-1 min-w-0 rounded px-1.5 py-1 hover-bg">
              <Avatar user={me} size={22} />
              <span className="flex-1 min-w-0 text-left">
                <span className="block truncate font-medium leading-4">{me.name}</span>
                {teamName && <span className="block truncate text-xs text-faint leading-tight">{teamName}</span>}
              </span>
              <ChevronDown size={14} className="text-faint shrink-0" />
            </button>
          )}
          items={[
            { label: <span className="text-faint text-xs">{me.email}</span>, disabled: true },
            ...(teamName ? [{ label: t("チームを切り替える"), icon: <Building2 size={15} />, onClick: () => setTeamsOpen(true) }] : []),
            { divider: true, label: "" },
            { label: t("ライト"), icon: <Sun size={15} />, onClick: () => theme.setMode("light"), hint: theme.mode === "light" ? "✓" : undefined },
            { label: t("ダーク"), icon: <Moon size={15} />, onClick: () => theme.setMode("dark"), hint: theme.mode === "dark" ? "✓" : undefined },
            { label: t("システムに合わせる"), icon: <Monitor size={15} />, onClick: () => theme.setMode("system"), hint: theme.mode === "system" ? "✓" : undefined },
            { divider: true, label: "" },
            { label: t("言語"), icon: <Languages size={15} />, onClick: () => setLanguageOpen(true), hint: currentLanguageName },
            ...(!config.data?.demo ? [{ label: t("AI 連携"), icon: <Link2 size={15} />, onClick: () => setAiOpen(true) }] : []),
            { divider: true, label: "" },
            { label: t("通知"), icon: <BellRing size={15} />, onClick: () => setNotifyOpen(true) },
            { label: t("アプリとして使う"), icon: <MonitorSmartphone size={15} />, onClick: openInstallGuide },
            {
              label: t("ログアウト"),
              icon: <LogOut size={15} />,
              onClick: async () => {
                // このブラウザの通知も止める（ほかの人がログインしたときに届かないように）
                await disableNotifications().catch(() => {});
                await Api.logout();
                location.href = appPath("/login");
              },
            },
          ]}
        />
        <button className="btn btn-ghost p-1 text-faint" title={t("サイドバーを閉じる")} onClick={() => setSidebarOpen(false)}>
          <ChevronsLeft size={18} />
        </button>
        <LanguageDialog open={languageOpen} onClose={() => setLanguageOpen(false)} />
        {aiOpen && <AiConnectionsDialog onClose={() => setAiOpen(false)} />}
        <NotifyDialog open={notifyOpen} onClose={() => setNotifyOpen(false)} />
        {teamsOpen && teamName && <TeamsDialog currentName={teamName} onClose={() => setTeamsOpen(false)} />}
      </div>

      <div className="px-2 space-y-0.5 shrink-0">
        <NavButton icon={<Search size={16} />} label={t("検索")} hint="⌘K" onClick={onSearch} />
        <NavButton icon={<Home size={16} />} label={t("ホーム")} onClick={() => navigate("/")} />
        <NavButton icon={<ListChecks size={16} />} label={t("マイタスク")} onClick={() => navigate("/my-tasks")} />
        <NavButton
          icon={<MessagesSquare size={16} />}
          label={t("チャット")}
          onClick={() => {
            navigate("/chat");
            if (window.innerWidth <= 768) setSidebarOpen(false);
          }}
          badge={chatBadge || undefined}
        />
        <NavButton icon={<Bell size={16} />} label={t("受信トレイ")} onClick={onInbox} badge={unread || undefined} />
        {me.role === "admin" && <NavButton icon={<Shield size={16} />} label={t("管理（ユーザー・足跡）")} onClick={() => navigate("/admin")} />}
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-thin px-2 pt-4 pb-2">
        {favPages.length > 0 && (
          <Section title={t("お気に入り")}>
            {favPages.map((p) => (
              <TreeItem key={"fav-" + p.id} page={p} depth={0} childrenMap={children} expanded={expanded} toggle={toggle} newItems={newItems} keyPrefix="fav" />
            ))}
          </Section>
        )}
        <Section
          title={t("ページ::複数")}
          action={
            <MenuButton
              button={({ onClick }) => (
                <button className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover-bg text-faint" onClick={onClick} title={t("ページを追加")}>
                  <Plus size={14} />
                </button>
              )}
              items={() => newItems(null)}
            />
          }
        >
          {roots.length === 0 && <div className="px-2 py-1 text-faint text-[13px]">{t("ページがありません")}</div>}
          {roots.map((p) => (
            <TreeItem key={p.id} page={p} depth={0} childrenMap={children} expanded={expanded} toggle={toggle} newItems={newItems} />
          ))}
          <RootDropZone />
        </Section>
      </div>

      <div className="px-2 py-2 border-t border-c space-y-0.5 shrink-0">
        <MenuButton
          button={({ onClick }) => <NavButton icon={<Plus size={16} />} label={t("新しいページ")} onClick={(e) => onClick(e!)} />}
          items={() => newItems(null)}
        />
        <NavButton icon={<LayoutTemplate size={16} />} label={t("テンプレート")} onClick={onTemplates} />
        <NavButton icon={<Trash2 size={16} />} label={t("ゴミ箱")} onClick={onTrash} />
      </div>
    </div>
  );
}

function NavButton({ icon, label, hint, onClick, badge }: { icon: React.ReactNode; label: string; hint?: string; onClick: (e?: React.MouseEvent<HTMLElement>) => void; badge?: number }) {
  return (
    <button className="w-full flex items-center gap-2 px-2 py-1 rounded hover-bg text-soft" onClick={(e) => onClick(e)}>
      <span className="w-5 flex justify-center">{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {badge ? <span className="text-[11px] rounded-full bg-red-500 text-white px-1.5 leading-4">{badge}</span> : null}
      {hint && <span className="text-[11px] text-faint">{hint}</span>}
    </button>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <div className="group flex items-center justify-between px-2 py-1 text-[12px] font-medium text-faint">
        <span>{title}</span>
        {action}
      </div>
      <div>{children}</div>
    </div>
  );
}

let dragId: string | null = null;

function RootDropZone() {
  const actions = usePageActions();
  const [over, setOver] = useState(false);
  return (
    <div
      className={clsx("h-4 rounded", over && "bg-[color-mix(in_srgb,var(--accent)_25%,transparent)]")}
      onDragOver={(e) => {
        if (!dragId) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (dragId) void actions.move(dragId, null);
        dragId = null;
      }}
    />
  );
}

function TreeItem({
  page,
  depth,
  childrenMap,
  expanded,
  toggle,
  newItems,
  keyPrefix = "",
}: {
  page: PageSummary;
  depth: number;
  childrenMap: Map<string | null, PageSummary[]>;
  expanded: Set<string>;
  toggle: (id: string, open?: boolean) => void;
  newItems: (parentId: string | null) => MenuItem[];
  keyPrefix?: string;
}) {
  const { id: currentId } = useParams();
  const { favorites, viewers, me, userById, setSidebarOpen } = useApp();
  const actions = usePageActions();
  const [drop, setDrop] = useState<"before" | "after" | "inside" | null>(null);
  const [moving, setMoving] = useState(false);
  const kids = page.type === "database" ? [] : (childrenMap.get(page.id) ?? []);
  const isOpen = expanded.has(keyPrefix + page.id);
  const active = currentId === page.id;
  const isFav = favorites.includes(page.id);
  const others = (viewers[page.id] ?? []).filter((u) => u !== me.id);
  const canEdit = page.access === "edit" || page.access === "full";

  return (
    <div>
      <div
        draggable={canEdit}
        onDragStart={(e) => {
          dragId = page.id;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", page.id);
        }}
        onDragEnd={() => {
          dragId = null;
          setDrop(null);
        }}
        onDragOver={(e) => {
          if (!dragId || dragId === page.id) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - r.top) / r.height;
          setDrop(y < 0.28 ? "before" : y > 0.72 ? "after" : page.type === "database" ? "after" : "inside");
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={(e) => {
          e.preventDefault();
          const id = dragId;
          const where = drop;
          setDrop(null);
          dragId = null;
          if (!id || id === page.id || !where) return;
          if (where === "inside") {
            void actions.move(id, page.id);
            toggle(keyPrefix + page.id, true);
          } else {
            void actions.move(id, page.parentId, where === "before" ? { beforeId: page.id } : { afterId: page.id });
          }
        }}
        className={clsx(
          "group relative flex items-center gap-1 rounded pr-1 h-[30px] cursor-pointer",
          active ? "active-bg font-medium" : "hover-bg",
          drop === "inside" && "ring-2 ring-[var(--accent)]",
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        {drop === "before" && <div className="absolute left-2 right-2 -top-px h-0.5 bg-[var(--accent)]" />}
        {drop === "after" && <div className="absolute left-2 right-2 -bottom-px h-0.5 bg-[var(--accent)]" />}
        <button
          className="h-5 w-5 flex items-center justify-center rounded hover-bg text-faint shrink-0"
          onClick={(e) => {
            e.stopPropagation();
            toggle(keyPrefix + page.id);
          }}
        >
          {page.type === "database" ? (
            <span className="text-[14px] leading-none">{page.icon ?? defaultIcon(page.type)}</span>
          ) : isOpen ? (
            <ChevronDown size={14} />
          ) : (
            <span className="relative">
              <span className="group-hover:hidden text-[14px] leading-none">{page.icon ?? defaultIcon(page.type)}</span>
              <ChevronRight size={14} className="hidden group-hover:block" />
            </span>
          )}
        </button>
        {page.type !== "database" && isOpen && <span className="text-[14px] leading-none -ml-0.5 mr-0.5">{page.icon ?? defaultIcon(page.type)}</span>}
        <Link
          to={`/p/${page.id}`}
          className="flex-1 truncate text-inherit no-underline"
          onClick={() => window.innerWidth <= 768 && setSidebarOpen(false)}
          draggable={false}
        >
          {pageTitle(page)}
        </Link>
        {others.length > 0 && (
          <span className="flex -space-x-1 group-hover:hidden">
            {others.slice(0, 3).map((u) => (
              <Avatar key={u} user={userById(u)} size={16} />
            ))}
          </span>
        )}
        <span className="hidden group-hover:flex items-center">
          <MenuButton
            button={({ onClick }) => (
              <button className="h-5 w-5 flex items-center justify-center rounded hover-bg text-faint" onClick={onClick} title={t("その他::メニュー")}>
                <MoreHorizontal size={14} />
              </button>
            )}
            items={() => [
              { label: isFav ? t("お気に入りから外す") : t("お気に入りに追加"), icon: isFav ? <StarOff size={15} /> : <Star size={15} />, onClick: () => actions.favorite(page.id, !isFav) },
              { label: t("リンクをコピー"), icon: <Link2 size={15} />, onClick: () => actions.copyLink(page.id) },
              { label: t("複製"), icon: <Copy size={15} />, onClick: () => actions.duplicate(page.id), disabled: !canEdit },
              { label: t("移動…"), icon: <FolderInput size={15} />, onClick: () => setMoving(true), disabled: !canEdit },
              { divider: true, label: "" },
              { label: t("ゴミ箱に移動"), icon: <Trash2 size={15} />, danger: true, onClick: () => actions.archive(page.id, currentId), disabled: !canEdit },
            ]}
          />
          {page.type !== "database" && canEdit && (
            <MenuButton
              button={({ onClick }) => (
                <button className="h-5 w-5 flex items-center justify-center rounded hover-bg text-faint" onClick={onClick} title={t("中にページを追加")}>
                  <Plus size={14} />
                </button>
              )}
              items={() => newItems(page.id)}
            />
          )}
        </span>
      </div>
      {isOpen && page.type !== "database" && (
        <div>
          {kids.length === 0 && (
            <div className="text-faint text-[13px] h-[26px] flex items-center" style={{ paddingLeft: 30 + depth * 14 }}>
              {t("中にページはありません")}
            </div>
          )}
          {kids.map((k) => (
            <TreeItem key={k.id} page={k} depth={depth + 1} childrenMap={childrenMap} expanded={expanded} toggle={toggle} newItems={newItems} keyPrefix={keyPrefix} />
          ))}
        </div>
      )}
      <MoveDialog open={moving} onClose={() => setMoving(false)} page={page} />
    </div>
  );
}

export type { PageType };
