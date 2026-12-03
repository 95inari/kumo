import { useState } from "react";
import { useNavigate } from "react-router";
import clsx from "clsx";
import { DatabaseZap, FileIcon, Link2, MessageSquareReply, Pencil, SmilePlus, Trash2 } from "lucide-react";
import { QUICK_REACTIONS, type ChatMessage } from "../../shared/chat";
import type { CaptureInfo } from "../../shared/capture";
import type { User } from "../../shared/types";
import { formatDateTime, t } from "../lib/i18n";
import { Avatar, EmojiPicker, Popover, Tag, toast } from "../components/ui";
import { openPeek } from "../database/peek";
import { MessageBody, decodeMentions } from "./body";
import { Composer } from "./Composer";

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export interface MessageActions {
  react: (seq: number, emoji: string) => void;
  edit: (seq: number, body: string) => void;
  remove: (seq: number) => void;
  openThread?: (seq: number) => void;
  capture: (m: ChatMessage, text?: string) => void;
  link: (m: ChatMessage) => string;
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
  inThread?: boolean;
}) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [reactAnchor, setReactAnchor] = useState<HTMLElement | null>(null);
  const [moreEmoji, setMoreEmoji] = useState(false);
  const user = userById(m.userId);
  const mine = m.userId === me;

  if (m.deleted && !m.replyCount) {
    return (
      <div data-chat-seq={m.seq} className={clsx("px-5 py-1 text-[13px] text-faint italic", !grouped && "mt-2")}>
        {t("このメッセージは削除されました")}
      </div>
    );
  }

  return (
    <div
      data-chat-seq={m.seq}
      className={clsx("group relative flex gap-3 px-5 py-0.5 hover:bg-[var(--bg-hover)]", !grouped && "mt-2 pt-1.5", highlight && "bg-amber-100/60 dark:bg-amber-500/15")}
    >
      <div className="w-9 shrink-0">{!grouped ? <Avatar user={user} size={36} /> : <span className="invisible group-hover:visible text-[10px] text-faint leading-6">{timeOf(m.createdAt)}</span>}</div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <span className="font-semibold text-[14px]">{user?.name ?? t("不明なユーザー")}</span>
            <span className="text-[11px] text-faint" title={formatDateTime(m.createdAt)}>
              {timeOf(m.createdAt)}
            </span>
          </div>
        )}
        {editing ? (
          <div className="my-1">
            <EditBox m={m} userById={userById} onDone={() => setEditing(false)} onSave={(body) => actions.edit(m.seq, body)} />
          </div>
        ) : m.deleted ? (
          <div className="text-[13px] text-faint italic">{t("このメッセージは削除されました")}</div>
        ) : (
          <div data-chat-body={m.seq} className="text-[14px] leading-relaxed whitespace-pre-wrap break-words select-text">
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
          <div className="flex flex-wrap gap-1 mt-1">
            {m.reactions.map((r) => (
              <button
                key={r.emoji}
                disabled={!canWrite}
                title={r.users.map((u) => userById(u)?.name ?? u).join(", ")}
                className={clsx("inline-flex items-center gap-1 rounded-full border px-2 text-[12px] leading-[22px]", r.users.includes(me) ? "border-[var(--accent)] bg-[var(--accent)]/10" : "border-c hover-bg")}
                onClick={() => actions.react(m.seq, r.emoji)}
              >
                <span>{r.emoji}</span>
                <span className="tabular-nums text-soft">{r.users.length}</span>
              </button>
            ))}
          </div>
        )}
        {!!captures?.length && (
          <div className="flex flex-wrap gap-1.5 mt-1">
            {captures.map((c) => (
              <button
                key={c.id}
                className="inline-flex items-center gap-1.5 rounded-md border border-c px-2 py-0.5 text-[12px] hover-bg max-w-[320px]"
                title={t("{0} が入れました", userById(c.userId)?.name ?? "")}
                onClick={() => openPeek(navigate, c.rowId)}
              >
                <span>{c.rowIcon ?? "🗂️"}</span>
                <span className="truncate">{c.rowTitle || t("無題")}</span>
                {c.status && <Tag name={c.status.name} color={c.status.color} />}
              </button>
            ))}
          </div>
        )}
        {!inThread && m.replyCount > 0 && actions.openThread && (
          <button className="mt-1 flex items-center gap-2 rounded-md px-1.5 py-0.5 -ml-1.5 hover:bg-[var(--bg)] text-[12.5px]" onClick={() => actions.openThread?.(m.seq)}>
            <span className="flex -space-x-1">
              {m.replyUsers.map((u) => (
                <Avatar key={u} user={userById(u)} size={18} ring />
              ))}
            </span>
            <span className="text-[var(--accent)] font-medium">{t("{0} 件の返信", m.replyCount)}</span>
            {m.lastReplyAt && <span className="text-faint">{formatDateTime(m.lastReplyAt)}</span>}
          </button>
        )}
      </div>

      {/* マウスを乗せたときの操作 */}
      {!editing && !m.deleted && (
        <div className="absolute right-4 -top-3 hidden group-hover:flex items-center rounded-md border border-c bg-[var(--bg)] shadow-sm">
          {canWrite &&
            QUICK_REACTIONS.slice(0, 3).map((e) => (
              <button key={e} className="px-1.5 py-1 hover-bg text-[14px]" onClick={() => actions.react(m.seq, e)}>
                {e}
              </button>
            ))}
          {canWrite && (
            <button className="p-1.5 hover-bg text-soft" title={t("リアクション")} onClick={(e) => setReactAnchor(e.currentTarget)}>
              <SmilePlus size={15} />
            </button>
          )}
          {!inThread && actions.openThread && canWrite && (
            <button className="p-1.5 hover-bg text-soft" title={t("スレッドで返信")} onClick={() => actions.openThread?.(m.seq)}>
              <MessageSquareReply size={15} />
            </button>
          )}
          <button className="p-1.5 hover-bg text-soft" title={t("データベースに入れる")} onClick={() => actions.capture(m)}>
            <DatabaseZap size={15} />
          </button>
          <button
            className="p-1.5 hover-bg text-soft"
            title={t("リンクをコピー")}
            onClick={() => void navigator.clipboard.writeText(actions.link(m)).then(() => toast(t("リンクをコピーしました")))}
          >
            <Link2 size={15} />
          </button>
          {mine && canWrite && (
            <button className="p-1.5 hover-bg text-soft" title={t("編集")} onClick={() => setEditing(true)}>
              <Pencil size={15} />
            </button>
          )}
          {((mine && canWrite) || canModerate) && (
            <button
              className="p-1.5 hover-bg text-red-500"
              title={t("削除")}
              onClick={() => {
                if (confirm(t("このメッセージを削除しますか？"))) actions.remove(m.seq);
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      )}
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

function EditBox({ m, userById, onDone, onSave }: { m: ChatMessage; userById: (id: string) => User | undefined; onDone: () => void; onSave: (body: string) => void }) {
  const [picked] = useState(() => new Map<string, string>());
  const [initial] = useState(() => decodeMentions(m.body, userById, picked));
  return (
    <Composer
      compact
      autoFocus
      placeholder=""
      initial={initial}
      picked={picked}
      onCancel={onDone}
      onSend={(body) => {
        if (body !== m.body) onSave(body);
        onDone();
      }}
    />
  );
}
