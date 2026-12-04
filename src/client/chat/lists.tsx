import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AtSign, Bookmark, BookmarkX, ChevronLeft, CornerDownRight, Hash, Menu as MenuIcon, MessageSquareReply, MessagesSquare, Star } from "lucide-react";
import { messageAnchor } from "../../shared/chat";
import type { User } from "../../shared/types";
import { useApp } from "../lib/app";
import { formatDateTime, t } from "../lib/i18n";
import { Avatar, Spinner, toast } from "../components/ui";
import { ChatApi, conversationName, useChatOverview, useSaved } from "./api";
import { stripFormatting } from "./body";

/** 会話の名前（DM は参加者の名前。サイドバーの一覧から引く） */
function useConversationLabel() {
  const { me, userById } = useApp();
  const overview = useChatOverview().data;
  return (pageId: string, name: string, dm: boolean) => {
    const conv = overview?.conversations.find((c) => c.id === pageId);
    if (dm) return conv ? conversationName(conv, me, userById) : name;
    return `#${conv?.name ?? name}`;
  };
}

function ListHeader({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  const { sidebarOpen, setSidebarOpen } = useApp();
  const navigate = useNavigate();
  useEffect(() => {
    document.title = `${title} - Kumo`;
  }, [title]);
  return (
    <div className="h-[52px] shrink-0 flex items-center gap-1 px-2 sm:px-3 border-b border-c">
      {!sidebarOpen && (
        <button className="btn btn-ghost p-1.5 hidden md:inline-flex" onClick={() => setSidebarOpen(true)} aria-label={t("サイドバーを開く")}>
          <MenuIcon size={18} />
        </button>
      )}
      <button className="btn btn-ghost p-1.5 md:hidden" onClick={() => navigate("/chat")} aria-label={t("戻る")}>
        <ChevronLeft size={18} />
      </button>
      <span className="flex items-center gap-2 font-bold text-[16px] px-1.5">
        {icon}
        {title}
      </span>
      <span className="flex-1" />
      {children}
    </div>
  );
}

function Empty({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="py-20 px-6 text-center text-soft text-[14px]">
      <div className="mx-auto mb-3 h-12 w-12 rounded-xl bg-soft border border-c flex items-center justify-center text-faint">{icon}</div>
      {text}
    </div>
  );
}

function Loading() {
  return (
    <div className="py-16 flex justify-center">
      <Spinner />
    </div>
  );
}

/** 参加しているスレッド（新しい返信の順）と、お気に入りのスレッド */
export function ThreadsView() {
  const { userById } = useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const label = useConversationLabel();
  const [filter, setFilter] = useState<"all" | "starred">(() => (localStorage.getItem("kumo.chat.threads") === "starred" ? "starred" : "all"));
  const q = useQuery({ queryKey: ["chat-threads"], queryFn: ChatApi.threads, staleTime: 10_000 });
  const items = (q.data ?? []).filter((x) => filter === "all" || x.starred);
  const choose = (f: typeof filter) => {
    setFilter(f);
    localStorage.setItem("kumo.chat.threads", f);
  };
  const star = (pageId: string, root: number, on: boolean) =>
    void ChatApi.starThread(pageId, root, on)
      .then(() => qc.invalidateQueries({ queryKey: ["chat-threads"] }))
      .then(() => toast(on ? t("スレッドをお気に入りにしました") : t("スレッドをお気に入りから外しました")))
      .catch((e: Error) => toast(e.message, "error"));
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <ListHeader icon={<MessagesSquare size={18} />} title={t("スレッド::複数")}>
        <div className="flex rounded-md border border-c p-0.5 text-[12.5px]">
          {(
            [
              ["all", t("すべて")],
              ["starred", t("お気に入り")],
            ] as const
          ).map(([id, text]) => (
            <button key={id} className={clsx("px-2.5 py-0.5 rounded flex items-center gap-1", filter === id ? "active-bg font-medium" : "text-soft hover-bg")} onClick={() => choose(id)}>
              {id === "starred" && <Star size={12} className={clsx(filter === id && "fill-amber-400 text-amber-400")} />}
              {text}
            </button>
          ))}
        </div>
      </ListHeader>
      <div className="flex-1 overflow-y-auto scrollbar-thin">
        <div className="max-w-[760px] mx-auto p-4 space-y-3">
          {q.isLoading ? (
            <Loading />
          ) : !items.length ? (
            filter === "starred" ? (
              <Empty icon={<Star size={22} />} text={t("お気に入りのスレッドはまだありません。スレッドの ☆ を押すと、ここにまとまり、新しい返信も届きます。")} />
            ) : (
              <Empty icon={<MessagesSquare size={22} />} text={t("参加しているスレッドはまだありません。メッセージにスレッドで返信すると、ここに新しい返信がまとまります。")} />
            )
          ) : (
            items.map((x) => (
              <div
                key={`${x.pageId}:${x.root}`}
                role="button"
                tabIndex={0}
                className={clsx("w-full text-left rounded-xl border p-3.5 hover-bg cursor-pointer", x.unread ? "border-[var(--accent)]" : "border-c")}
                onClick={() => navigate(`/chat/${x.pageId}?thread=${x.root}`)}
                onKeyDown={(e) => e.key === "Enter" && navigate(`/chat/${x.pageId}?thread=${x.root}`)}
              >
                <div className="flex items-center gap-2 text-[12.5px] text-soft mb-2">
                  {x.unread && <span className="h-2 w-2 rounded-full bg-[var(--accent)]" aria-label={t("未読")} />}
                  <span className="font-semibold text-[var(--fg)]">{label(x.pageId, x.name, x.dm)}</span>
                  <span className="flex-1" />
                  <span>{formatDateTime(x.lastReplyAt)}</span>
                  <button
                    className="p-1 -m-1 rounded hover-bg"
                    title={x.starred ? t("お気に入りから外す") : t("お気に入りにする")}
                    aria-label={x.starred ? t("お気に入りから外す") : t("お気に入りにする")}
                    aria-pressed={x.starred}
                    onClick={(e) => {
                      e.stopPropagation();
                      star(x.pageId, x.root, !x.starred);
                    }}
                  >
                    <Star size={15} className={clsx(x.starred ? "fill-amber-400 text-amber-400" : "text-faint")} />
                  </button>
                </div>
                <Line user={userById(x.rootUserId ?? "")} text={x.rootText} />
                {x.lastText && (
                  <div className="mt-2 pl-3 border-l-2 border-c">
                    <Line user={userById(x.lastUserId ?? "")} text={x.lastText} small icon={<CornerDownRight size={13} className="text-faint" />} />
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function Line({ user, text, small, icon }: { user?: User; text: string; small?: boolean; icon?: React.ReactNode }) {
  return (
    <div className="flex gap-2.5 min-w-0">
      {icon}
      <Avatar user={user} size={small ? 22 : 28} />
      <div className="min-w-0 flex-1">
        <div className={clsx("font-semibold", small ? "text-[12.5px]" : "text-[13.5px]")}>{user?.name ?? t("不明なユーザー")}</div>
        <div className={clsx("text-soft break-words line-clamp-2 whitespace-pre-wrap", small ? "text-[12.5px]" : "text-[13.5px]")}>{stripFormatting(text)}</div>
      </div>
    </div>
  );
}

/** メンションと返信 */
export function ActivityView() {
  const { userById } = useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const label = useConversationLabel();
  const [filter, setFilter] = useState<"all" | "mention" | "reply">("all");
  const q = useQuery({ queryKey: ["chat-activity"], queryFn: ChatApi.activity, staleTime: 10_000 });
  const items = (q.data ?? []).filter((x) => filter === "all" || x.kind === filter);
  const open = (x: NonNullable<typeof q.data>[number]) => {
    if (!x.readAt) {
      void ChatApi.readActivity(x.id).then(() => {
        void qc.invalidateQueries({ queryKey: ["chat-activity"] });
        void qc.invalidateQueries({ queryKey: ["chat-overview"] });
      });
    }
    navigate(`/chat/${x.pageId}${x.anchor ? `?m=${x.anchor}` : ""}`);
  };
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <ListHeader icon={<AtSign size={18} />} title={t("アクティビティ")}>
        <div className="flex rounded-md border border-c p-0.5 text-[12.5px]">
          {(
            [
              ["all", t("すべて")],
              ["mention", t("メンション")],
              ["reply", t("スレッドの返信")],
            ] as const
          ).map(([id, text]) => (
            <button key={id} className={clsx("px-2.5 py-0.5 rounded", filter === id ? "active-bg font-medium" : "text-soft hover-bg")} onClick={() => setFilter(id)}>
              {text}
            </button>
          ))}
        </div>
      </ListHeader>
      <div className="flex-1 overflow-y-auto scrollbar-thin">
        <div className="max-w-[760px] mx-auto py-2">
          {q.isLoading ? (
            <Loading />
          ) : !items.length ? (
            <Empty icon={<AtSign size={22} />} text={t("メンションやスレッドへの返信が届くと、ここに出ます。")} />
          ) : (
            items.map((x) => {
              const actor = userById(x.actorId ?? "");
              return (
                <button key={x.id} className={clsx("w-full text-left flex gap-3 px-4 py-3 hover-bg border-b border-c", !x.readAt && "bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]")} onClick={() => open(x)}>
                  <div className="relative shrink-0">
                    <Avatar user={actor} size={36} />
                    <span className="absolute -right-1 -bottom-1 h-5 w-5 rounded-full bg-[var(--bg)] border border-c flex items-center justify-center text-soft">
                      {x.kind === "mention" ? <AtSign size={11} /> : <MessageSquareReply size={11} />}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12.5px] text-soft">
                      <span className="truncate">
                        {x.kind === "mention" ? t("{0} がメンションしました", actor?.name ?? "") : t("{0} がスレッドで返信しました", actor?.name ?? "")}
                        {" · "}
                        <span className="font-medium text-[var(--fg)]">{label(x.pageId, x.name, x.dm)}</span>
                      </span>
                      <span className="flex-1" />
                      <span className="shrink-0">{formatDateTime(x.createdAt)}</span>
                      {!x.readAt && <span className="h-2 w-2 rounded-full bg-[var(--accent)] shrink-0" aria-label={t("未読")} />}
                    </div>
                    <div className="text-[14px] mt-0.5 break-words line-clamp-3 whitespace-pre-wrap">{stripFormatting(x.body)}</div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

/** あとで読む（保存したメッセージ） */
export function SavedView() {
  const { userById } = useApp();
  const navigate = useNavigate();
  const label = useConversationLabel();
  const saved = useSaved();
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <ListHeader icon={<Bookmark size={18} />} title={t("あとで読む")} />
      <div className="flex-1 overflow-y-auto scrollbar-thin">
        <div className="max-w-[760px] mx-auto py-2">
          {saved.isLoading ? (
            <Loading />
          ) : !saved.items?.length ? (
            <Empty icon={<Bookmark size={22} />} text={t("メッセージの🔖から保存すると、ここにまとまります。あとで読みたいものや、やることのメモに。")} />
          ) : (
            saved.items.map((x) => {
              const author = userById(x.authorId ?? "");
              return (
                <div key={`${x.pageId}:${x.seq}`} className="group flex gap-3 px-4 py-3 hover-bg border-b border-c cursor-pointer" onClick={() => navigate(`/chat/${x.pageId}?m=${messageAnchor(x)}`)}>
                  <Avatar user={author} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12.5px] text-soft">
                      <span className="font-semibold text-[var(--fg)]">{author?.name ?? t("不明なユーザー")}</span>
                      <span className="flex items-center gap-0.5 truncate">
                        {!x.dm && <Hash size={11} />}
                        {label(x.pageId, x.name, x.dm).replace(/^#/, "")}
                      </span>
                      <span className="flex-1" />
                      <span className="shrink-0">{formatDateTime(x.messageAt)}</span>
                    </div>
                    <div className="text-[14px] mt-0.5 break-words line-clamp-4 whitespace-pre-wrap">{stripFormatting(x.text)}</div>
                  </div>
                  <button
                    className="btn btn-ghost p-1.5 self-start text-faint opacity-0 group-hover:opacity-100 touch:opacity-100"
                    title={t("保存を外す")}
                    aria-label={t("保存を外す")}
                    onClick={(e) => {
                      e.stopPropagation();
                      void saved
                        .toggle(x.pageId, x.seq)
                        .then(() => toast(t("保存を外しました")))
                        .catch((err: Error) => toast(err.message, "error"));
                    }}
                  >
                    <BookmarkX size={15} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
