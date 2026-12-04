import { useState } from "react";
import { useNavigate } from "react-router";
import clsx from "clsx";
import { Bookmark, BookmarkCheck, DatabaseZap, FileIcon, Link2, MessageSquareReply, MoreHorizontal, Pencil, Pin, PinOff, SmilePlus, Trash2 } from "lucide-react";
import { QUICK_REACTIONS, type ChatMessage } from "../../shared/chat";
import type { CaptureInfo } from "../../shared/capture";
import type { User } from "../../shared/types";
import { formatDateTime, t } from "../lib/i18n";
import { Avatar, EmojiPicker, Menu, Popover, Tag, toast, type MenuItem } from "../components/ui";
import { openPeek } from "../database/peek";
import { MessageBody, decodeMentions } from "./body";
import { Composer } from "./Composer";

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export interface MessageActions {
  react: (seq: number, emoji: string) => void;
  edit: (seq: number, body: string) => void;
  remove: (seq: number) => void;
  openThread?: (seq: number) => void;
  /** データベースに入れる（外部ゲストには無い） */
  capture?: (m: ChatMessage, text?: string) => void;
  link: (m: ChatMessage) => string;
  /** ピン留め（外部ゲストには無い） */
  pin?: (seq: number) => void;
  save: (m: ChatMessage) => void;
  isSaved: (seq: number) => boolean;
  startEdit: (seq: number) => void;
  stopEdit: () => void;
  channelName: (id: string) => string | undefined;
  channels: { id: string; name: string }[];
}

/** メッセージ 1 件（grouped: 直前と同じ人の続きなら名前とアイコンを省く） */
export function MessageItem({
  m,
  me,
  userById,
  grouped,
  canWrite,
  canModerate,
  highlight,
  captures,
  actions,
  editing,
  inThread,
}: {
  m: ChatMessage;
  me: string;
  userById: (id: string) => User | undefined;
  grouped: boolean;
  canWrite: boolean;
  canModerate: boolean;
  highlight?: boolean;
  captures?: CaptureInfo[];
  actions: MessageActions;
  editing?: boolean;
  inThread?: boolean;
}) {
  const navigate = useNavigate();
  const [reactAnchor, setReactAnchor] = useState<HTMLElement | null>(null);
  const [moreEmoji, setMoreEmoji] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const user = userById(m.userId);
  const mine = m.userId === me;
  const saved = actions.isSaved(m.seq);
  const pinned = !!m.pinnedAt;
  // ピン留め・保存の印があるときは、名前とアイコンも出す
  const showHead = !grouped || pinned || saved;

  if (m.deleted && !m.replyCount) {
    return (
      <div data-chat-seq={m.seq} className={clsx("px-5 py-1 text-[13px] text-faint italic", !grouped && "mt-2")}>
        {t("このメッセージは削除されました")}
      </div>
    );
  }

  const copyLink = () => void navigator.clipboard.writeText(actions.link(m)).then(() => toast(t("リンクをコピーしました")));
  const menuItems: MenuItem[] = [
    ...(canWrite && actions.pin ? [{ label: pinned ? t("ピン留めを外す") : t("チャンネルにピン留め"), icon: pinned ? <PinOff size={15} /> : <Pin size={15} />, onClick: () => actions.pin?.(m.seq) }] : []),
    { label: saved ? t("保存を外す") : t("あとで読むに保存"), icon: saved ? <BookmarkCheck size={15} /> : <Bookmark size={15} />, onClick: () => actions.save(m) },
    { label: t("リンクをコピー"), icon: <Link2 size={15} />, onClick: copyLink },
    ...(actions.capture ? [{ label: t("データベースに入れる"), icon: <DatabaseZap size={15} />, onClick: () => actions.capture?.(m) }] : []),
    ...(mine && canWrite ? [{ divider: true, label: "" }, { label: t("メッセージを編集"), icon: <Pencil size={15} />, onClick: () => actions.startEdit(m.seq), hint: "↑" }] : []),
    ...((mine && canWrite) || canModerate
      ? [
          ...(mine && canWrite ? [] : [{ divider: true, label: "" }]),
          {
            label: t("メッセージを削除"),
            icon: <Trash2 size={15} />,
            danger: true,
            onClick: () => {
              if (confirm(t("このメッセージを削除しますか？"))) actions.remove(m.seq);
            },
          },
        ]
      : []),
  ];

  return (
    <div
      data-chat-seq={m.seq}
      className={clsx(
        "group relative flex gap-3 px-5 py-0.5",
        !editing && "hover:bg-[var(--bg-hover)]",
        showHead && "mt-2 pt-1.5",
        highlight && "bg-amber-100/60 dark:bg-amber-500/15",
        !highlight && pinned && "bg-amber-50/70 dark:bg-amber-500/[0.07]",
        !highlight && !pinned && saved && "bg-[color-mix(in_srgb,var(--accent)_6%,transparent)]",
        editing && "bg-amber-50/60 dark:bg-amber-500/10",
      )}
    >
      <div className="w-9 shrink-0">
        {(pinned || saved) && <div className="h-[18px]" />}
        {showHead ? <Avatar user={user} size={36} /> : <span className="invisible group-hover:visible text-[10px] text-faint leading-6">{timeOf(m.createdAt)}</span>}
      </div>
      <div className="min-w-0 flex-1">
        {(pinned || saved) && (
          <div className="flex items-center gap-3 text-[11.5px] text-soft h-[18px] -ml-0.5">
            {pinned && (
              <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400">
                <Pin size={12} /> {t("{0} がピン留め", userById(m.pinnedBy ?? "")?.name ?? "")}
              </span>
            )}
            {saved && (
              <span className="flex items-center gap-1 text-[var(--accent)]">
                <Bookmark size={12} /> {t("あとで読む")}
              </span>
            )}
          </div>
        )}
        {showHead && (
          <div className="flex items-baseline gap-2">
            <span className="font-bold text-[14.5px]">{user?.name ?? t("不明なユーザー")}</span>
            {user?.role === "guest" && <GuestBadge />}
            <span className="text-[11px] text-faint" title={formatDateTime(m.createdAt)}>
              {timeOf(m.createdAt)}
            </span>
          </div>
        )}
        {editing ? (
          <div className="my-1">
            <EditBox m={m} userById={userById} actions={actions} />
          </div>
        ) : m.deleted ? (
          <div className="text-[13px] text-faint italic">{t("このメッセージは削除されました")}</div>
        ) : (
          <div data-chat-body={m.seq} className="text-[14.5px] leading-[1.55] whitespace-pre-wrap break-words select-text">
            <MessageBody body={m.body} userById={userById} me={me} />
            {m.editedAt && <span className="text-[11px] text-faint ml-1">{t("（編集済み）")}</span>}
          </div>
        )}
        {m.files.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-1">
            {m.files.map((f) =>
              f.type.startsWith("image/") ? (
                <a key={f.url} href={f.url} target="_blank" rel="noreferrer">
                  <img src={f.url} alt={f.name} className="max-h-64 max-w-[min(360px,100%)] rounded-md border border-c object-contain" loading="lazy" />
                </a>
              ) : (
                <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-md border border-c px-3 py-2 text-[13px] hover-bg max-w-xs">
                  <FileIcon size={16} className="text-faint shrink-0" />
                  <span className="truncate">{f.name}</span>
                </a>
              ),
            )}
          </div>
        )}
        {m.reactions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 mt-1">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                disabled={!canWrite}
                title={t("{0} がリアクション", r.users.map((u) => userById(u)?.name ?? u).join(", "))}
                className={clsx(
                  "inline-flex items-center gap-1 rounded-full border px-2 text-[12px] leading-[22px]",
                  r.users.includes(me) ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]" : "border-c bg-soft hover:border-[color-mix(in_srgb,var(--fg)_30%,transparent)]",
                )}
                onClick={() => actions.react(m.seq, r.emoji)}
              >
                <span>{r.emoji}</span>
                <span className={clsx("tabular-nums", r.users.includes(me) ? "text-[var(--accent)] font-medium" : "text-soft")}>{r.users.length}</span>
              </button>
            ))}
            {canWrite && (
              <button className="inline-flex items-center rounded-full border border-c bg-soft px-1.5 leading-[22px] text-faint opacity-0 group-hover:opacity-100 hover:text-[var(--fg)]" title={t("リアクションを追加")} onClick={(e) => setReactAnchor(e.currentTarget)}>
                <SmilePlus size={14} />
              </button>
            )}
          </div>
        )}
        {!!captures?.length && (
          <div className="flex flex-wrap gap-1.5 mt-1">
            {captures.map((c) => (
              <button
                key={c.id}
                // スマホの幅では、行の名前を省略して収める（はみ出すとスレッドが横にずれる）
                className="inline-flex items-center gap-1.5 rounded-md border border-c px-2 py-0.5 text-[12px] hover-bg max-w-[min(320px,100%)]"
                title={t("{0} が入れました", userById(c.userId)?.name ?? "")}
                onClick={() => openPeek(navigate, c.rowId)}
              >
                <span className="shrink-0">{c.rowIcon ?? "🗂️"}</span>
                <span className="truncate min-w-0">{c.rowTitle || t("無題")}</span>
                {c.status && (
                  <span className="shrink-0">
                    <Tag name={c.status.name} color={c.status.color} />
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        {!inThread && m.replyCount > 0 && actions.openThread && (
          <button
            className="group/thread mt-1 flex items-center gap-2 rounded-md border border-transparent px-1.5 py-0.5 -ml-1.5 hover:border-c hover:bg-[var(--bg)] text-[12.5px] max-w-full"
            onClick={() => actions.openThread?.(m.seq)}
          >
            <span className="flex -space-x-1">
              {m.replyUsers.map((u) => (
                <Avatar key={u} user={userById(u)} size={20} />
              ))}
            </span>
            <span className="text-[var(--accent)] font-semibold">{t("{0} 件の返信", m.replyCount)}</span>
            {m.lastReplyAt && <span className="text-faint group-hover/thread:hidden">{t("最終返信 {0}", formatDateTime(m.lastReplyAt))}</span>}
            <span className="text-faint hidden group-hover/thread:inline">{t("スレッドを表示")}</span>
          </button>
        )}
      </div>

      {/* マウスを乗せたときの操作 */}
      {!editing && !m.deleted && (
        <div
          className={clsx(
            "absolute right-4 -top-4 items-center rounded-lg border border-c bg-[var(--bg)] shadow-sm p-0.5 z-10",
            menuAnchor || reactAnchor ? "flex" : "hidden group-hover:flex",
          )}
        >
          {canWrite &&
            QUICK_REACTIONS.slice(0, 3).map((e) => (
              <button key={e} className="w-7 h-7 rounded hover-bg text-[15px]" title={t("{0} でリアクション", e)} onClick={() => actions.react(m.seq, e)}>
                {e}
              </button>
            ))}
          {canWrite && (
            <ToolButton title={t("リアクションを追加")} onClick={(e) => setReactAnchor(e.currentTarget)}>
              <SmilePlus size={16} />
            </ToolButton>
          )}
          {!inThread && actions.openThread && canWrite && (
            <ToolButton title={t("スレッドで返信")} onClick={() => actions.openThread?.(m.seq)}>
              <MessageSquareReply size={16} />
            </ToolButton>
          )}
          <ToolButton title={saved ? t("保存を外す") : t("あとで読むに保存")} onClick={() => actions.save(m)} active={saved}>
            {saved ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
          </ToolButton>
          {actions.capture && (
            <ToolButton title={t("データベースに入れる")} onClick={() => actions.capture?.(m)}>
              <DatabaseZap size={16} />
            </ToolButton>
          )}
          <ToolButton title={t("その他")} onClick={(e) => setMenuAnchor(e.currentTarget)}>
            <MoreHorizontal size={16} />
          </ToolButton>
        </div>
      )}
      <Popover anchor={menuAnchor} open={!!menuAnchor} onClose={() => setMenuAnchor(null)} placement="bottom-end">
        <Menu items={menuItems} onClose={() => setMenuAnchor(null)} />
      </Popover>
      <Popover
        anchor={reactAnchor}
        open={!!reactAnchor}
        onClose={() => {
          setReactAnchor(null);
          setMoreEmoji(false);
        }}
        placement="bottom-end"
      >
        {moreEmoji ? (
          <EmojiPicker
            onPick={(e) => {
              actions.react(m.seq, e);
              setReactAnchor(null);
              setMoreEmoji(false);
            }}
          />
        ) : (
          <div className="flex items-center gap-0.5 p-1">
            {QUICK_REACTIONS.map((e) => (
              <button
                key={e}
                className="px-1.5 py-1 rounded hover-bg text-[18px]"
                onClick={() => {
                  actions.react(m.seq, e);
                  setReactAnchor(null);
                }}
              >
                {e}
              </button>
            ))}
            <button className="px-2 py-1 rounded hover-bg text-xs text-soft" onClick={() => setMoreEmoji(true)}>
              {t("その他…")}
            </button>
          </div>
        )}
      </Popover>
    </div>
  );
}

/** 外部ゲストの印（名前の横・メンバーの一覧） */
export function GuestBadge() {
  return (
    <span className="text-[10.5px] font-medium rounded border border-sky-300 text-sky-700 bg-sky-50 dark:border-sky-800 dark:text-sky-300 dark:bg-sky-950/40 px-1 leading-4" title={t("ワークスペースの外の人です")}>
      {t("外部ゲスト")}
    </span>
  );
}

function ToolButton({ title, onClick, active, children }: { title: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button className={clsx("w-7 h-7 rounded flex items-center justify-center hover-bg", active ? "text-[var(--accent)]" : "text-soft")} title={title} aria-label={title} onClick={onClick}>
      {children}
    </button>
  );
}

function EditBox({ m, userById, actions }: { m: ChatMessage; userById: (id: string) => User | undefined; actions: MessageActions }) {
  const [picked] = useState(() => new Map<string, string>());
  const [channels] = useState(() => new Map<string, string>());
  const [initial] = useState(() => decodeMentions(m.body, userById, picked, actions.channelName, channels));
  return (
    <>
      <Composer
        compact
        autoFocus
        placeholder=""
        initial={initial}
        picked={picked}
        pickedChannels={channels}
        channels={actions.channels}
        onCancel={actions.stopEdit}
        onSend={(body) => {
          if (body !== m.body) actions.edit(m.seq, body);
          actions.stopEdit();
        }}
      />
      <div className="text-[11px] text-faint mt-1">{t("Esc でキャンセル・Shift+Enter で保存")}</div>
    </>
  );
}
