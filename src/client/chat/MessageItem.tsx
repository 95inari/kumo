import { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import clsx from "clsx";
import { Bookmark, BookmarkCheck, Copy, DatabaseZap, FileIcon, Link2, MessageSquareReply, MoreHorizontal, Pencil, Pin, PinOff, SmilePlus, Trash2 } from "lucide-react";
import { QUICK_REACTIONS, type ChatMessage } from "../../shared/chat";
import type { CaptureInfo } from "../../shared/capture";
import type { User } from "../../shared/types";
import { formatDateTime, t } from "../lib/i18n";
import { Avatar, EmojiPicker, Menu, Popover, Sheet, Tag, toast, type MenuItem } from "../components/ui";
import { openPeek } from "../database/peek";
import { ChatNames, MessageBody, decodeMentions, type GroupMention } from "./body";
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
  const names = useContext(ChatNames);
  const [reactAnchor, setReactAnchor] = useState<HTMLElement | null>(null);
  const [moreEmoji, setMoreEmoji] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  // スマホ: 長押しで下から出す操作（actions: リアクションと操作の一覧、react: リアクションだけ、emoji: 絵文字をすべて）
  const [sheet, setSheet] = useState<false | "actions" | "react" | "emoji">(false);
  const longPress = useLongPress(() => setSheet("actions"));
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
  const closeSheet = () => setSheet(false);
  const copyText = () =>
    void navigator.clipboard.writeText(decodeMentions(m.body, userById, names)).then(() => toast(t("テキストをコピーしました")));
  const sheetItems: MenuItem[] = [
    ...(!inThread && actions.openThread && canWrite ? [{ label: t("スレッドで返信"), icon: <MessageSquareReply size={15} />, onClick: () => actions.openThread?.(m.seq) }] : []),
    ...(m.body ? [{ label: t("テキストをコピー"), icon: <Copy size={15} />, onClick: copyText }] : []),
    // 「↑」で編集はキーボードの操作なので、スマホでは出さない
    ...menuItems.map((it) => ({ ...it, hint: undefined })),
  ];
  const reactedByMe = (e: string) => m.reactions.some((r) => r.emoji === e && r.users.includes(me));
  const touchUi = () => matchMedia("(hover: none)").matches;

  return (
    <div
      data-chat-seq={m.seq}
      {...(!editing && !m.deleted ? longPress : {})}
      className={clsx(
        "group relative flex gap-3 px-5 py-0.5",
        !editing && "hover:bg-[var(--bg-hover)]",
        // スマホでは長押しで操作を出すので、文字の選択・リンクのプレビューは出さない（文字は「テキストをコピー」で写せる）
        !editing && "touch:select-none touch:[-webkit-touch-callout:none]",
        sheet && "bg-[var(--bg-hover)]",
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
          <div data-chat-body={m.seq} className="text-[14.5px] leading-[1.55] whitespace-pre-wrap break-words select-text touch:select-none">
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
              <button
                className="inline-flex items-center rounded-full border border-c bg-soft px-1.5 leading-[22px] text-faint opacity-0 group-hover:opacity-100 touch:opacity-100 hover:text-[var(--fg)]"
                title={t("リアクションを追加")}
                aria-label={t("リアクションを追加")}
                onClick={(e) => (touchUi() ? setSheet("react") : setReactAnchor(e.currentTarget))}
              >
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
      {/* ポータルで出すので、中の操作は行の長押しに数えない（useLongPress で除く） */}
      <Sheet open={!!sheet} onClose={closeSheet} label={t("メッセージの操作")}>
        {sheet === "emoji" ? (
          <div className="flex justify-center">
            <EmojiPicker
              onPick={(e) => {
                actions.react(m.seq, e);
                closeSheet();
              }}
            />
          </div>
        ) : (
          <>
            {canWrite && (
              <div className="grid gap-1 px-3 py-2" style={{ gridTemplateColumns: `repeat(${QUICK_REACTIONS.length + 1}, minmax(0, 1fr))` }}>
                {QUICK_REACTIONS.map((e) => (
                  <button
                    key={e}
                    className={clsx(
                      "aspect-square max-h-11 rounded-full flex items-center justify-center text-[22px] leading-none",
                      reactedByMe(e) ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] ring-1 ring-[var(--accent)]" : "bg-soft",
                    )}
                    aria-label={t("{0} でリアクション", e)}
                    onClick={() => {
                      actions.react(m.seq, e);
                      closeSheet();
                    }}
                  >
                    {e}
                  </button>
                ))}
                <button className="aspect-square max-h-11 rounded-full flex items-center justify-center bg-soft text-soft" aria-label={t("リアクションを追加")} onClick={() => setSheet("emoji")}>
                  <SmilePlus size={20} />
                </button>
              </div>
            )}
            {sheet === "actions" && (
              <div className={clsx("px-1 [&_.menu-item]:py-3 [&_.menu-item]:text-[15px]", canWrite && "border-t border-c")}>
                <Menu items={sheetItems} onClose={closeSheet} />
              </div>
            )}
          </>
        )}
      </Sheet>
    </div>
  );
}

/** 指で長押ししたら onLongPress を呼ぶ（指が動いたら取り消す）。長押しのあとの、指を離したときのタップと端末のメニューは止める */
function useLongPress(onLongPress: () => void) {
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(
    () => () => {
      if (press.current) clearTimeout(press.current.timer);
    },
    [],
  );
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      fired.current = false;
      // ポップオーバーなど、ポータルで出したものの中は数えない
      if (e.pointerType !== "touch" || !e.isPrimary || !e.currentTarget.contains(e.target as Node)) return;
      cancel();
      const { clientX: x, clientY: y } = e;
      press.current = {
        x,
        y,
        timer: window.setTimeout(() => {
          press.current = null;
          fired.current = true;
          // Android は指に短く伝える（一度も画面を押していないうちは、ブラウザーが止めるので呼ばない）
          if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(10);
          onLongPress();
        }, 450),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // 長押しで出したあと、指を離してもリンクやボタンを押したことにしない
    onTouchEnd: (e: React.TouchEvent) => {
      if (fired.current) e.preventDefault();
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (fired.current || press.current) e.preventDefault();
    },
  };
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
  const names = useContext(ChatNames);
  const [picked] = useState(() => new Map<string, string>());
  const [channels] = useState(() => new Map<string, string>());
  const [{ text, groups }] = useState(() => {
    const groups: GroupMention[] = [];
    const text = decodeMentions(m.body, userById, { ...names, users: picked, channels, groups });
    return { text, groups };
  });
  return (
    <>
      <Composer
        compact
        autoFocus
        placeholder=""
        initial={text}
        picked={picked}
        pickedChannels={channels}
        groupMentions={groups}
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
