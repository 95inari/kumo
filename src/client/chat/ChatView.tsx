import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { DatabaseZap, Hash, X } from "lucide-react";
import { plainBody, type ChatMessage } from "../../shared/chat";
import type { CaptureInfo } from "../../shared/capture";
import type { Page, User } from "../../shared/types";
import { pageTitle, useApp } from "../lib/app";
import { formatDate, t } from "../lib/i18n";
import { Spinner } from "../components/ui";
import { CaptureApi } from "../capture/api";
import { openCapture } from "../capture/host";
import { useChat, type ChatHandle } from "./useChat";
import { MessageItem, type MessageActions } from "./MessageItem";
import { Composer } from "./Composer";

const GROUP_MS = 5 * 60 * 1000;
const dayOf = (ms: number) => new Date(ms).toDateString();

/** チャンネル（Slack 風のチャット）の画面。右側にスレッドを開ける */
export function ChatView({ page, canEdit, onStatus }: { page: Page; canEdit: boolean; onStatus?: (s: "connecting" | "connected" | "disconnected") => void }) {
  const { me, userById: userOf } = useApp();
  const chat = useChat(page.id, me.id);
  const userById = useCallback((id: string) => userOf(id), [userOf]);
  const [params, setParams] = useSearchParams();
  const [thread, setThread] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const canWrite = canEdit && (chat.access === "edit" || chat.access === "full");
  const canModerate = chat.access === "full";

  useEffect(() => onStatus?.(chat.status), [chat.status, onStatus]);
  // 離れるときにサイドバーの未読を読み直す（読んだところはサーバーに送ってある）
  const qc = useQueryClient();
  useEffect(() => () => void setTimeout(() => qc.invalidateQueries({ queryKey: ["chat-unread"] }), 300), [page.id, qc]);
  // ページの権限が変わったら、部屋にも確かめ直してもらう
  const lastCanEdit = useRef(canEdit);
  useEffect(() => {
    if (lastCanEdit.current === canEdit) return;
    lastCanEdit.current = canEdit;
    chat.recheck();
  }, [canEdit, chat]);

  // このチャンネルから取り込んだ行（メッセージの下に出す）
  const prefix = `chat:${page.id}:`;
  const captures = useQuery({ queryKey: ["captures", "source", prefix], queryFn: () => CaptureApi.forSource(prefix), staleTime: 15_000 });
  const capturesBySeq = useMemo(() => {
    const m = new Map<number, CaptureInfo[]>();
    for (const c of captures.data ?? []) {
      const seq = Number(c.sourceRef.slice(prefix.length));
      m.set(seq, [...(m.get(seq) ?? []), c]);
    }
    return m;
  }, [captures.data, prefix]);

  const channelName = pageTitle(page);
  const actions: MessageActions = {
    react: chat.react,
    edit: chat.edit,
    remove: chat.remove,
    openThread: (seq) => {
      setThread(seq);
      if (!chat.threadLoaded(seq)) chat.loadThread(seq);
    },
    capture: (m, text) => capture(m, text),
    link: (m) => `${location.origin}/p/${page.id}?m=${m.parent ? `${m.parent}/${m.seq}` : m.seq}`,
  };
  const capture = (m: ChatMessage, text?: string) => {
    const author = userById(m.userId)?.name ?? "";
    openCapture(text ?? plainBody(m.body, (id) => userById(id)?.name), {
      kind: "chat",
      ref: `chat:${page.id}:${m.seq}`,
      url: `/p/${page.id}?m=${m.parent ? `${m.parent}/${m.seq}` : m.seq}`,
      label: `#${channelName} · ${author}`,
    });
  };

  // ---- スクロール: 下にいるときは新しいメッセージで下へ。上の方で古いものを読み込む ----
  const lastSeq = chat.messages.at(-1)?.seq ?? 0;
  const firstSeq = chat.messages[0]?.seq ?? 0;
  const prevFirst = useRef(firstSeq);
  const prevHeight = useRef(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (firstSeq < prevFirst.current && prevHeight.current) {
      // 古いメッセージを上に足したときは、見ている位置を保つ
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = firstSeq;
    prevHeight.current = el.scrollHeight;
  }, [firstSeq, lastSeq, chat.pending.length, chat.messages]);

  // 最新を見ていれば既読にする
  const readSent = useRef(0);
  useEffect(() => {
    if (!lastSeq || !atBottom.current || document.hidden || lastSeq <= readSent.current) return;
    readSent.current = lastSeq;
    chat.markRead(lastSeq);
  }, [lastSeq, chat]);

  // ---- ?m=番号（または 親/返信）で、そのメッセージへ飛ぶ ----
  const target = params.get("m");
  useEffect(() => {
    if (!target || chat.status !== "connected") return;
    const [a, b] = target.split("/").map(Number);
    if (!a) return;
    if (b) {
      setThread(a);
      chat.loadThread(a);
    }
    if (!chat.byId(a)) chat.jumpTo(a);
    setHighlight(b || a);
    // 一度だけ飛ぶ（URL から外す）
    const next = new URLSearchParams(params);
    next.delete("m");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, chat.status]);
  useEffect(() => {
    if (!highlight) return;
    const el = listRef.current?.querySelector(`[data-chat-seq="${highlight}"]`) ?? document.querySelector(`[data-thread-seq="${highlight}"]`);
    if (el) {
      atBottom.current = false;
      el.scrollIntoView({ block: "center" });
    }
    const timer = setTimeout(() => setHighlight(null), 2500);
    return () => clearTimeout(timer);
  }, [highlight, chat.messages, chat.around]);

  // ---- 範囲選択 → 「データベースに入れる」ボタン ----
  const sel = useSelectionCapture(listRef, (seq, text) => {
    const m = chat.byId(seq);
    if (m) capture(m, text);
  });

  const firstUnread = chat.lastRead !== null ? chat.messages.find((m) => m.seq > chat.lastRead! && m.userId !== me.id)?.seq : undefined;

  return (
    <div className="flex-1 min-h-0 flex">
      <div className="flex-1 min-w-0 flex flex-col">
        <div
          ref={listRef}
          className="flex-1 overflow-y-auto scrollbar-thin pb-3"
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (el.scrollTop < 120 && chat.hasMore) {
              prevHeight.current = el.scrollHeight;
              chat.loadOlder();
            }
            if (atBottom.current && lastSeq > readSent.current) {
              readSent.current = lastSeq;
              chat.markRead(lastSeq);
            }
          }}
        >
          {chat.status !== "connected" && chat.messages.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <>
              {!chat.hasMore && (
                <div className="px-5 pt-8 pb-4">
                  <div className="h-12 w-12 rounded-lg bg-soft flex items-center justify-center mb-3">
                    <Hash size={26} className="text-soft" />
                  </div>
                  <div className="text-xl font-bold">{t("#{0} へようこそ", channelName)}</div>
                  <div className="text-soft text-sm mt-1">
                    {t("チャンネルの始まりです。メッセージの一部を選ぶと、データベースの行や項目にそのまま入れられます。")}
                  </div>
                </div>
              )}
              {chat.hasMore && (
                <div className="py-3 flex justify-center">
                  <button className="btn text-xs" onClick={() => chat.loadOlder()}>
                    {t("さらに前を読み込む")}
                  </button>
                </div>
              )}
              {chat.messages.map((m, i) => {
                const prev = chat.messages[i - 1];
                const newDay = !prev || dayOf(prev.createdAt) !== dayOf(m.createdAt);
                const grouped = !!prev && !newDay && prev.userId === m.userId && m.createdAt - prev.createdAt < GROUP_MS && !prev.deleted && m.seq !== firstUnread;
                return (
                  <Fragment key={m.seq}>
                    {newDay && <DayDivider ms={m.createdAt} />}
                    {m.seq === firstUnread && <UnreadDivider />}
                    <MessageItem
                      m={m}
                      me={me.id}
                      userById={userById}
                      grouped={grouped}
                      canWrite={canWrite}
                      canModerate={canModerate}
                      highlight={highlight === m.seq}
                      captures={capturesBySeq.get(m.seq)}
                      actions={actions}
                    />
                  </Fragment>
                );
              })}
              {chat.pending
                .filter((p) => p.parent === null)
                .map((p) => (
                  <div key={p.id} className="flex gap-3 px-5 py-0.5 opacity-60">
                    <div className="w-9 shrink-0" />
                    <div className="text-[14px] whitespace-pre-wrap break-words">{p.body || p.files.map((f) => f.name).join(", ")}</div>
                  </div>
                ))}
            </>
          )}
        </div>
        {chat.error && (
          <div role="alert" className="mx-5 mb-2 text-[13px] text-red-600 dark:text-red-400 flex items-center gap-2">
            {errorText(chat.error)}
            <button className="text-faint" onClick={chat.clearError} aria-label={t("閉じる")}>
              <X size={13} />
            </button>
          </div>
        )}
        <div className="px-5 pb-4 shrink-0">
          {canWrite ? (
            <Composer
              placeholder={t("#{0} へのメッセージ", channelName)}
              onSend={(body, files) => {
                atBottom.current = true;
                chat.send(body, null, files);
              }}
            />
          ) : (
            <div className="text-center text-[13px] text-faint py-2">{t("閲覧のみの権限です")}</div>
          )}
        </div>
      </div>
      {thread !== null && (
        <ThreadPanel
          chat={chat}
          parent={thread}
          me={me.id}
          userById={userById}
          canWrite={canWrite}
          canModerate={canModerate}
          highlight={highlight}
          capturesBySeq={capturesBySeq}
          actions={actions}
          onClose={() => setThread(null)}
        />
      )}
      {sel && (
        <button
          className="fixed z-[800] btn btn-primary text-xs shadow-lg"
          style={{ top: sel.top, left: sel.left }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={sel.run}
        >
          <DatabaseZap size={14} /> {t("データベースに入れる")}
        </button>
      )}
    </div>
  );
}

function ThreadPanel({
  chat,
  parent,
  me,
  userById,
  canWrite,
  canModerate,
  highlight,
  capturesBySeq,
  actions,
  onClose,
}: {
  chat: ChatHandle;
  parent: number;
  me: string;
  userById: (id: string) => User | undefined;
  canWrite: boolean;
  canModerate: boolean;
  highlight: number | null;
  capturesBySeq: Map<number, CaptureInfo[]>;
  actions: MessageActions;
  onClose: () => void;
}) {
  const head = chat.byId(parent);
  const replies = chat.thread(parent);
  const ref = useRef<HTMLDivElement>(null);
  const panelSel = useSelectionCapture(ref, (seq, text) => {
    const m = chat.byId(seq);
    if (m) actions.capture(m, text);
  });
  useLayoutEffect(() => {
    if (ref.current && !highlight) ref.current.scrollTop = ref.current.scrollHeight;
  }, [replies.length, highlight]);
  return (
    <aside className="w-[400px] max-w-[45%] shrink-0 border-l border-c flex flex-col bg-[var(--bg)]">
      <div className="h-11 shrink-0 flex items-center justify-between px-4 border-b border-c">
        <span className="font-semibold text-sm">{t("スレッド")}</span>
        <button className="btn btn-ghost p-1" onClick={onClose} aria-label={t("閉じる")}>
          <X size={16} />
        </button>
      </div>
      <div ref={ref} className="flex-1 overflow-y-auto scrollbar-thin pb-3">
        {!head ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : (
          <>
            <div data-thread-seq={head.seq}>
              <MessageItem m={head} me={me} userById={userById} grouped={false} canWrite={canWrite} canModerate={canModerate} captures={capturesBySeq.get(head.seq)} actions={actions} inThread />
            </div>
            <div className="mx-5 my-2 border-t border-c text-[11px] text-faint pt-1">{t("{0} 件の返信", head.replyCount)}</div>
            {replies.map((m, i) => {
              const prev = replies[i - 1];
              const grouped = !!prev && prev.userId === m.userId && m.createdAt - prev.createdAt < GROUP_MS;
              return (
                <div key={m.seq} data-thread-seq={m.seq}>
                  <MessageItem
                    m={m}
                    me={me}
                    userById={userById}
                    grouped={grouped}
                    canWrite={canWrite}
                    canModerate={canModerate}
                    highlight={highlight === m.seq}
                    captures={capturesBySeq.get(m.seq)}
                    actions={actions}
                    inThread
                  />
                </div>
              );
            })}
            {chat.pending
              .filter((p) => p.parent === parent)
              .map((p) => (
                <div key={p.id} className="px-5 py-0.5 pl-[68px] text-[14px] opacity-60 whitespace-pre-wrap">
                  {p.body}
                </div>
              ))}
          </>
        )}
      </div>
      {canWrite && head && !head.deleted && (
        <div className="px-4 pb-4 shrink-0">
          <Composer compact autoFocus placeholder={t("返信…")} onSend={(body, files) => chat.send(body, parent, files)} />
        </div>
      )}
      {panelSel && (
        <button className="fixed z-[800] btn btn-primary text-xs shadow-lg" style={{ top: panelSel.top, left: panelSel.left }} onMouseDown={(e) => e.preventDefault()} onClick={panelSel.run}>
          <DatabaseZap size={14} /> {t("データベースに入れる")}
        </button>
      )}
    </aside>
  );
}

/**
 * メッセージの中を範囲選択したら、その近くに出すボタンの位置と動作を返す。
 * 選択が 1 つのメッセージの本文の中に収まっているときだけ出す。
 */
function useSelectionCapture(container: React.RefObject<HTMLElement | null>, onCapture: (seq: number, text: string) => void) {
  const [state, setState] = useState<{ top: number; left: number; seq: number; text: string } | null>(null);
  useEffect(() => {
    const update = () => {
      const s = window.getSelection();
      const el = container.current;
      if (!s || s.isCollapsed || !s.rangeCount || !el) return setState(null);
      const range = s.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return setState(null);
      const node = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
      const body = node?.closest("[data-chat-body]");
      const text = s.toString().trim();
      if (!body || !text) return setState(null);
      const rect = range.getBoundingClientRect();
      setState({ top: Math.max(8, rect.top - 40), left: Math.min(window.innerWidth - 200, Math.max(8, rect.left + rect.width / 2 - 90)), seq: Number(body.getAttribute("data-chat-body")), text });
    };
    const onUp = () => setTimeout(update, 0);
    const onChange = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed) setState(null);
    };
    document.addEventListener("mouseup", onUp);
    document.addEventListener("keyup", onUp);
    document.addEventListener("selectionchange", onChange);
    const el = container.current;
    const onScroll = () => setState(null);
    el?.addEventListener("scroll", onScroll);
    return () => {
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("keyup", onUp);
      document.removeEventListener("selectionchange", onChange);
      el?.removeEventListener("scroll", onScroll);
    };
  }, [container]);
  if (!state) return null;
  return {
    top: state.top,
    left: state.left,
    run: () => {
      onCapture(state.seq, state.text);
      window.getSelection()?.removeAllRanges();
      setState(null);
    },
  };
}

function DayDivider({ ms }: { ms: number }) {
  return (
    <div className="flex items-center gap-3 px-5 mt-4 mb-1">
      <div className="flex-1 border-t border-c" />
      <span className="text-[11px] font-medium text-soft rounded-full border border-c px-3 py-0.5">{formatDate(ms, { month: "long", day: "numeric", weekday: "short" })}</span>
      <div className="flex-1 border-t border-c" />
    </div>
  );
}

function UnreadDivider() {
  return (
    <div className="flex items-center gap-2 px-5 mt-3">
      <div className="flex-1 border-t border-red-400" />
      <span className="text-[11px] font-semibold text-red-500">{t("新着")}</span>
    </div>
  );
}

function errorText(code: string) {
  switch (code) {
    case "read_only":
      return t("閲覧のみの権限です");
    case "too_long":
      return t("メッセージが長すぎます");
    case "no_parent":
      return t("返信先のメッセージが見つかりません");
    case "forbidden":
      return t("この操作はできません");
    default:
      return t("送れませんでした");
  }
}
