import { appPath } from "../lib/workspace";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import clsx from "clsx";
import { ArrowDownAZ, AtSign, BellRing, Bookmark, ChevronDown, ChevronRight, Globe, Hash, Languages, Lock, LogOut, Menu as MenuIcon, MessagesSquare, MonitorSmartphone, Plus, Search, SquarePen, Star } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatOverview } from "../../shared/chat";
import type { ChatConversation } from "../../shared/chat";
import { useApp } from "../lib/app";
import { Api } from "../lib/api";
import { LanguageDialog } from "../components/LanguagePicker";
import { NotifyDialog } from "../components/NotifyDialog";
import { openInstallGuide } from "../components/InstallGuide";
import { disableNotifications } from "../lib/notify";
import { t } from "../lib/i18n";
import { Avatar, MenuButton, Spinner } from "../components/ui";
import { ChatApi, byPosition, conversationName, useChatBrowse, useChatOverview } from "./api";
import { toast } from "../components/ui";
import { BrowseChannelsDialog, CreateChannelDialog, NewDmDialog } from "./dialogs";
import { PresenceAvatar } from "./presence";

const FOLD_KEY = "kumo.chat.folded";

function loadFolded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** チャット画面の左の一覧: スレッド・アクティビティ・保存済み、チャンネル、ダイレクトメッセージ */
export function ChatSidebar({ current }: { current: string | null }) {
  const { me, userById, sidebarOpen, setSidebarOpen } = useApp();
  const overview = useChatOverview();
  const browse = useChatBrowse();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<null | "create" | "browse" | "dm">(null);
  const [folded, setFolded] = useState<Set<string>>(loadFolded);
  const [filter, setFilter] = useState("");
  const [languageOpen, setLanguageOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  // 外部ゲストは、参加しているチャンネルだけ（作る・探す・DM はなし）
  const guest = me.role === "guest";
  const convs = overview.data?.conversations ?? [];
  const named = convs.map((c) => ({ ...c, name: conversationName(c, me, userById) }));
  const q = filter.trim().toLowerCase();
  const shown = q ? named.filter((c) => c.name.toLowerCase().includes(q)) : named;
  const starred = shown.filter((c) => c.starred).sort(byPosition);
  const channels = shown.filter((c) => !c.dm && !c.starred).sort(byPosition);
  const joined = new Set(convs.map((c) => c.id));
  const unjoined = (browse.data ?? []).filter((c) => !c.joined && !joined.has(c.id) && (!q || c.name.toLowerCase().includes(q)));
  const unjoinedFolded = !q && folded.has("unjoined");
  const shownUnjoined = unjoinedFolded ? unjoined.filter((c) => c.id === current) : unjoined;
  // ドラッグで並べ替え（絞り込み中は並べ替えない）
  const qc = useQueryClient();
  const sortable = !q;
  const reorder = (ids: string[]) => {
    const pos = new Map(ids.map((id, i) => [id, i]));
    qc.setQueryData<ChatOverview>(["chat-overview"], (o) => (o ? { ...o, conversations: o.conversations.map((c) => (pos.has(c.id) ? { ...c, position: pos.get(c.id)! } : c)) } : o));
    void ChatApi.setOrder(ids).catch((e: Error) => {
      toast(e.message, "error");
      void qc.invalidateQueries({ queryKey: ["chat-overview"] });
    });
  };
  const resetOrder = () =>
    void ChatApi.setOrder([], true)
      .then(() => qc.invalidateQueries({ queryKey: ["chat-overview"] }))
      .then(() => toast(t("名前順に並べ直しました")))
      .catch((e: Error) => toast(e.message, "error"));
  const dms = shown.filter((c) => c.dm && !c.starred).sort((a, b) => b.lastAt - a.lastAt);

  const fold = (id: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });

  const channelMenu = [
    { label: t("チャンネルを作成"), icon: <Plus size={15} />, onClick: () => setDialog("create") },
    { label: t("チャンネルを探す"), icon: <Search size={15} />, onClick: () => setDialog("browse") },
    ...(convs.some((c) => c.position !== null) ? [{ divider: true, label: "" }, { label: t("名前順に並べ直す"), icon: <ArrowDownAZ size={15} />, onClick: resetOrder }] : []),
  ];

  return (
    <div className="h-full w-full flex flex-col bg-[color-mix(in_srgb,var(--accent)_3%,var(--bg))]">
      <div className="h-[52px] shrink-0 flex items-center gap-1 px-2 border-b border-c">
        {!sidebarOpen && !guest && (
          <button className="btn btn-ghost p-1.5" onClick={() => setSidebarOpen(true)} title={t("サイドバーを開く")} aria-label={t("サイドバーを開く")}>
            <MenuIcon size={18} />
          </button>
        )}
        <span className="flex-1 flex items-center gap-2 px-1.5 font-bold text-[16px]">
          <MessagesSquare size={18} className="text-[var(--accent)]" />
          {t("チャット")}
        </span>
        {guest ? <GuestMenu onLanguage={() => setLanguageOpen(true)} onNotify={() => setNotifyOpen(true)} /> : (
          <button className="btn btn-ghost p-1.5" title={t("新しいメッセージ")} aria-label={t("新しいメッセージ")} onClick={() => setDialog("dm")}>
            <SquarePen size={17} />
          </button>
        )}
        <LanguageDialog open={languageOpen} onClose={() => setLanguageOpen(false)} />
        {guest && <NotifyDialog open={notifyOpen} onClose={() => setNotifyOpen(false)} />}
      </div>
      <div className="px-2 pt-2 shrink-0">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input h-8 pl-7 text-[13px]" value={filter} placeholder={t("会話を絞り込む")} onChange={(e) => setFilter(e.target.value)} aria-label={t("会話を絞り込む")} />
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto scrollbar-thin px-2 py-2 text-[14px]">
        <SectionLink to="/chat/threads" icon={<MessagesSquare size={16} />} label={t("スレッド::複数")} active={current === "threads"} count={overview.data?.threadsUnread ?? 0} />
        <SectionLink to="/chat/activity" icon={<AtSign size={16} />} label={t("アクティビティ")} active={current === "activity"} count={overview.data?.activityUnread ?? 0} badge />
        <SectionLink to="/chat/saved" icon={<Bookmark size={16} />} label={t("あとで読む")} active={current === "saved"} count={0} />

        {overview.isLoading && (
          <div className="py-6 flex justify-center">
            <Spinner />
          </div>
        )}
        {starred.length > 0 && (
          <Group id="starred" title={t("スター付き")} icon={<Star size={11} />} folded={folded} onFold={fold} items={starred} current={current} onReorder={sortable ? reorder : undefined} />
        )}
        {overview.data && (
          <>
            <Group
              id="channels"
              title={t("チャンネル::複数")}
              folded={folded}
              onFold={fold}
              items={channels}
              current={current}
              onReorder={sortable ? reorder : undefined}
              action={
                guest ? undefined : <MenuButton
                  button={({ onClick }) => (
                    <button className="p-0.5 rounded hover-bg text-faint opacity-0 group-hover:opacity-100 touch:opacity-100" onClick={onClick} title={t("チャンネルを追加")} aria-label={t("チャンネルを追加")}>
                      <Plus size={14} />
                    </button>
                  )}
                  items={channelMenu}
                />
              }
              footer={
                guest ? undefined : <MenuButton
                  button={({ onClick }) => (
                    <button className="w-full flex items-center gap-2 h-[30px] px-2 rounded-md hover-bg text-soft" onClick={onClick}>
                      <span className="w-5 h-5 rounded bg-soft border border-c flex items-center justify-center">
                        <Plus size={12} />
                      </span>
                      {t("チャンネルを追加")}
                    </button>
                  )}
                  items={channelMenu}
                />
              }
            />
            {unjoined.length > 0 && (
              <div className="mt-4">
                <GroupHeading title={t("未参加のチャンネル")} collapsed={unjoinedFolded} onToggle={() => fold("unjoined")} />
                <div className="space-y-px">
                  {shownUnjoined.map((c) => (
                    <SectionLink key={c.id} to={`/chat/${c.id}`} icon={c.private ? <Lock size={14} /> : <Hash size={15} />} label={c.name} active={current === c.id} count={0} />
                  ))}
                </div>
              </div>
            )}
            {!guest && <Group
              id="dms"
              title={t("ダイレクトメッセージ")}
              folded={folded}
              onFold={fold}
              items={dms}
              current={current}
              action={
                <button className="p-0.5 rounded hover-bg text-faint opacity-0 group-hover:opacity-100 touch:opacity-100" onClick={() => setDialog("dm")} title={t("新しいメッセージ")} aria-label={t("新しいメッセージ")}>
                  <Plus size={14} />
                </button>
              }
              footer={
                <button className="w-full flex items-center gap-2 h-[30px] px-2 rounded-md hover-bg text-soft" onClick={() => setDialog("dm")}>
                  <span className="w-5 h-5 rounded bg-soft border border-c flex items-center justify-center">
                    <Plus size={12} />
                  </span>
                  {t("メッセージを送る相手を選ぶ")}
                </button>
              }
            />}
          </>
        )}
      </nav>
      {dialog === "create" && <CreateChannelDialog onClose={() => setDialog(null)} />}
      {dialog === "browse" && <BrowseChannelsDialog onClose={() => setDialog(null)} onCreate={() => setDialog("create")} />}
      {dialog === "dm" && <NewDmDialog onClose={() => setDialog(null)} />}
      {/* 一覧の項目のキーボード操作: ⌥↑↓ で前後の会話へ */}
      <KeyNav ids={[...starred, ...channels, ...shownUnjoined, ...dms].map((c) => c.id)} current={current} onGo={(id) => navigate(`/chat/${id}`)} />
    </div>
  );
}

/** 外部ゲストのアカウントのメニュー（言語・通知・アプリとして使う・ログアウトだけ） */
function GuestMenu({ onLanguage, onNotify }: { onLanguage: () => void; onNotify: () => void }) {
  const { me } = useApp();
  return (
    <MenuButton
      placement="bottom-end"
      button={({ onClick }) => (
        <button className="rounded-full hover:ring-2 hover:ring-[var(--border)]" onClick={onClick} title={me.name} aria-label={t("アカウント")}>
          <Avatar user={me} size={26} />
        </button>
      )}
      items={[
        { label: <span className="text-faint text-xs">{me.email}</span>, disabled: true },
        { label: <span className="text-faint text-xs">{t("外部ゲストとして参加しています")}</span>, disabled: true },
        { divider: true, label: "" },
        { label: t("言語"), icon: <Languages size={15} />, onClick: onLanguage },
        { label: t("通知"), icon: <BellRing size={15} />, onClick: onNotify },
        { label: t("アプリとして使う"), icon: <MonitorSmartphone size={15} />, onClick: openInstallGuide },
        {
          label: t("ログアウト"),
          icon: <LogOut size={15} />,
          onClick: async () => {
            await disableNotifications().catch(() => {});
            await Api.logout();
            location.href = appPath("/login");
          },
        },
      ]}
    />
  );
}

function SectionLink({ to, icon, label, active, count, badge }: { to: string; icon: React.ReactNode; label: string; active: boolean; count: number; badge?: boolean }) {
  return (
    <Link
      to={to}
      className={clsx(
        "flex items-center gap-2 h-[30px] px-2 rounded-md",
        active ? "bg-[var(--accent)] text-white" : count > 0 ? "font-semibold hover-bg" : "text-soft hover-bg",
      )}
    >
      <span className="w-5 flex justify-center">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {count > 0 && (badge ? <CountBadge n={count} /> : <span className={clsx("h-2 w-2 rounded-full", active ? "bg-white" : "bg-[var(--accent)]")} />)}
    </Link>
  );
}

function GroupHeading({ title, icon, action, collapsed, onToggle }: {
  title: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="group flex items-center gap-1 px-1 h-7 text-[13px] text-soft">
      <button className="flex items-center gap-1 flex-1 min-w-0 rounded px-1 py-0.5 hover-bg text-left font-medium" onClick={onToggle} aria-expanded={!collapsed}>
        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        {icon}
        <span className="truncate">{title}</span>
      </button>
      {action}
    </div>
  );
}

function Group({
  id,
  title,
  icon,
  folded,
  onFold,
  items,
  current,
  action,
  footer,
  onReorder,
}: {
  id: string;
  title: string;
  icon?: React.ReactNode;
  folded: Set<string>;
  onFold: (id: string) => void;
  items: ChatConversation[];
  current: string | null;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  /** ドラッグで並べ替えたとき（並べ替えた後の、このまとまりの ID の順） */
  onReorder?: (ids: string[]) => void;
}) {
  const isFolded = folded.has(id);
  // たたんでいても、未読と開いている会話は出す
  const visible = isFolded ? items.filter((c) => c.id === current || (c.unread && !c.muted) || c.mentions > 0) : items;
  const sortable = !!onReorder && !isFolded && visible.length > 1;
  const [over, setOver] = useState<{ id: string; where: "before" | "after" } | null>(null);
  const drop = (target: string, where: "before" | "after") => {
    const dragged = dragging;
    dragging = null;
    setOver(null);
    if (!dragged || dragged.group !== id || dragged.id === target || !onReorder) return;
    const ids = visible.map((c) => c.id).filter((x) => x !== dragged.id);
    ids.splice(ids.indexOf(target) + (where === "after" ? 1 : 0), 0, dragged.id);
    onReorder(ids);
  };
  return (
    <div className="mt-4">
      <GroupHeading title={title} icon={icon} action={action} collapsed={isFolded} onToggle={() => onFold(id)} />
      <div className="space-y-px">
        {visible.map((c) =>
          sortable ? (
            <div
              key={c.id}
              className="relative"
              draggable
              onDragStart={(e) => {
                dragging = { group: id, id: c.id };
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", c.id);
              }}
              onDragEnd={() => {
                dragging = null;
                setOver(null);
              }}
              onDragOver={(e) => {
                if (!dragging || dragging.group !== id || dragging.id === c.id) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                const where = e.clientY - r.top < r.height / 2 ? "before" : "after";
                if (over?.id !== c.id || over.where !== where) setOver({ id: c.id, where });
              }}
              onDragLeave={() => setOver((o) => (o?.id === c.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                drop(c.id, over?.id === c.id ? over.where : "before");
              }}
            >
              {over?.id === c.id && <div className={clsx("absolute left-2 right-2 h-0.5 bg-[var(--accent)] rounded z-10", over.where === "before" ? "-top-px" : "-bottom-px")} />}
              <ConversationRow c={c} active={c.id === current} />
            </div>
          ) : (
            <ConversationRow key={c.id} c={c} active={c.id === current} />
          ),
        )}
        {!isFolded && footer}
      </div>
    </div>
  );
}

/** いまドラッグしている会話（同じまとまりの中だけで並べ替える） */
let dragging: { group: string; id: string } | null = null;

function ConversationRow({ c, active }: { c: ChatConversation; active: boolean }) {
  const { me, userById, online } = useApp();
  const bold = (c.unread && !c.muted) || c.mentions > 0;
  const count = c.dm ? (c.muted ? 0 : c.unreadCount) : c.mentions;
  const others = c.members.filter((u) => u !== me.id);
  return (
    <Link
      to={`/chat/${c.id}`}
      draggable={false}
      className={clsx(
        "flex items-center gap-2 h-[30px] px-2 rounded-md",
        active ? "bg-[var(--accent)] text-white" : bold ? "font-semibold hover-bg" : "text-soft hover-bg",
        c.muted && !active && "opacity-55",
      )}
    >
      <span className="w-5 flex justify-center shrink-0">
        {c.dm ? (
          others.length > 1 ? (
            <span className={clsx("h-5 w-5 rounded text-[11px] font-semibold flex items-center justify-center", active ? "bg-white/25" : "bg-soft border border-c")}>{others.length}</span>
          ) : others.length === 1 ? (
            <PresenceAvatar user={userById(others[0])} online={online.has(others[0])} size={18} />
          ) : (
            <Avatar user={me} size={18} />
          )
        ) : c.guests ? (
          <Globe size={14} aria-label={t("外部ゲストが参加できるチャンネル")} />
        ) : c.private ? (
          <Lock size={14} />
        ) : (
          <Hash size={15} />
        )}
      </span>
      <span className="flex-1 truncate">{c.name}</span>
      {count > 0 && <CountBadge n={count} active={active} />}
    </Link>
  );
}

function CountBadge({ n, active }: { n: number; active?: boolean }) {
  return (
    <span className={clsx("min-w-[18px] text-center text-[11px] font-semibold rounded-full px-1.5 leading-[18px]", active ? "bg-white text-[var(--accent)]" : "bg-red-500 text-white")}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

/** ⌥↑・⌥↓ で前後の会話へ（Slack と同じ操作） */
function KeyNav({ ids, current, onGo }: { ids: string[]; current: string | null; onGo: (id: string) => void }) {
  useKeyNav(ids, current, onGo);
  return null;
}

function useKeyNav(ids: string[], current: string | null, onGo: (id: string) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || !ids.length) return;
      e.preventDefault();
      const i = current ? ids.indexOf(current) : -1;
      const next = e.key === "ArrowDown" ? ids[(i + 1) % ids.length] : ids[(i - 1 + ids.length) % ids.length];
      if (next) onGo(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids, current, onGo]);
}
