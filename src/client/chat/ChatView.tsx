import { appUrl } from "../lib/workspace";
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, ChevronLeft, DatabaseZap, Globe, Hash, Link2, Lock, Menu as MenuIcon, Pin, Star, UserPlus, Wifi, WifiOff, X } from "lucide-react";
import { messageAnchor, plainBody, type ChatChannelDetail, type ChatConversation, type ChatMessage, type ChatOverview } from "../../shared/chat";
import type { CaptureInfo } from "../../shared/capture";
import type { User } from "../../shared/types";
import type { ApiError } from "../lib/api";
import { useApp } from "../lib/app";
import { formatDate, t } from "../lib/i18n";
import { Avatar, Spinner, toast } from "../components/ui";
import { CaptureApi } from "../capture/api";
import { openCapture } from "../capture/host";
import { readLocal, writeLocal } from "../database/hooks";
import { useChat, type ChatHandle } from "./useChat";
import { MessageItem, type MessageActions } from "./MessageItem";
import { Composer } from "./Composer";
import { ChatNames } from "./body";
import { ChatApi, conversationName, useChannelList, useChatBrowse, useChatGroups, useChatOverview, useSaved, useThreadStar } from "./api";
import { ChannelDetails, type DetailsTab } from "./dialogs";
import { PresenceAvatar } from "./presence";
import { ChannelBookmarks } from "./ChannelBookmarks";

const GROUP_MS = 5 * 60 * 1000;
const dayOf = (ms: number) => new Date(ms).toDateString();
const THREAD_WIDTH_KEY = "kumo-chat-thread-width";
const DEFAULT_THREAD_WIDTH = 400;
const MIN_CONVERSATION_WIDTH = 260;

/** 会話（チャンネル・DM）の画面。ページを読み込んでから開く */
export function ConversationView({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["chat-channel", id], queryFn: () => ChatApi.channel(id), retry: false });
  const overview = useChatOverview();
  const browse = useChatBrowse();
  const conv = overview.data?.conversations.find((c) => c.id === id);
  const status = (q.error as ApiError | undefined)?.status;
  const denied = status === 403 || status === 404;
  if (q.isLoading || (denied && browse.isLoading)) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner />
      </div>
    );
  }
  const ch = q.data;
  if (!ch || denied) {
    const listed = denied && browse.data?.find((c) => c.id === id && c.private);
    if (listed) return <PrivateChannelPreview name={listed.name} joined={listed.joined} />;
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-soft p-6 text-center">
        <div className="text-lg">{status === 403 ? t("このチャンネルを見る権限がありません") : t("チャンネルが見つかりません")}</div>
        <Link to="/chat" className="btn">
          {t("チャットに戻る")}
        </Link>
      </div>
    );
  }
  return <Conversation key={id} ch={ch} conv={conv} showUnjoined={!!overview.data && !conv && !ch.dm && !ch.archived} />;
}

function PrivateChannelPreview({ name, joined }: { name: string; joined: boolean }) {
  useEffect(() => {
    document.title = `#${name} - Kumo`;
  }, [name]);
  return (
    <div className="flex-1 min-w-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="flex max-w-full items-center gap-2 text-xl font-semibold">
        <Lock size={20} className="shrink-0 text-soft" /><span className="break-words min-w-0">{name}</span>
      </h1>
      <span className="rounded border border-c bg-soft px-2 py-0.5 text-xs font-medium text-soft">{joined ? t("参加中") : t("未参加")}</span>
      <p className="text-sm text-soft">{joined ? t("このチャンネルを見る権限がありません") : t("参加するには招待が必要です。")}</p>
      <Link to="/chat" className="btn">{t("チャットに戻る")}</Link>
    </div>
  );
}

function Conversation({ ch, conv, showUnjoined }: { ch: ChatChannelDetail; conv: ChatConversation | undefined; showUnjoined: boolean }) {
  const { me, userById: userOf, online, sidebarOpen, setSidebarOpen, setViewingPage } = useApp();
  const userById = useCallback((id: string) => userOf(id), [userOf]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const chat = useChat(ch.id, me.id);
  const saved = useSaved();
  const channelList = useChannelList();
  const groups = useChatGroups();
  const names = useMemo(() => {
    const channels = new Map(channelList.map((c) => [c.id, c.name]));
    const groupNames = new Map(groups?.map((g) => [g.id, g.name]));
    return { channelName: (id: string) => channels.get(id), groupName: (id: string) => groupNames.get(id) };
  }, [channelList, groups]);
  const [params, setParams] = useSearchParams();
  const [thread, setThread] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [details, setDetails] = useState<DetailsTab | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  const isDm = !!ch.dm;
  // 外部ゲスト: データベースに入れる・ピン留め・人の追加はできない
  const guest = me.role === "guest";
  const membersQ = useQuery({ queryKey: ["chat-members", ch.id], queryFn: () => ChatApi.members(ch.id), staleTime: 30_000 });
  const members = membersQ.data?.members ?? conv?.members ?? [];
  const member = isDm || !!conv;
  const archived = !!ch.archived;
  const canWrite = member && !archived && (ch.access === "edit" || ch.access === "full") && (chat.access === "edit" || chat.access === "full");
  const canModerate = chat.access === "full";
  const name = conv ? conversationName(conv, me, userById) : isDm ? conversationName({ dm: true, name: ch.name, members }, me, userById) : ch.name;
  const others = isDm ? members.filter((u) => u !== me.id) : [];
  const dmPeer = others.length === 1 ? userById(others[0]) : undefined;

  useEffect(() => {
    document.title = `${isDm ? name : `#${name}`} - Kumo`;
  }, [isDm, name]);

  const viewedChannel = chat.access === "none" ? null : ch.id;
  useEffect(() => {
    setViewingPage(viewedChannel);
    return () => setViewingPage(null);
  }, [viewedChannel, setViewingPage]);

  // 離れるときにサイドバーの未読を読み直す（読んだところはサーバーに送ってある）
  useEffect(() => () => void setTimeout(() => qc.invalidateQueries({ queryKey: ["chat-overview"] }), 300), [ch.id, qc]);
  // ページの権限が変わったら、部屋にも確かめ直してもらう
  const lastAccess = useRef(ch.access);
  useEffect(() => {
    if (lastAccess.current === ch.access) return;
    lastAccess.current = ch.access;
    chat.recheck();
  }, [ch.access, chat]);

  // このチャンネルから取り込んだ行（メッセージの下に出す）
  const prefix = `chat:${ch.id}:`;
  const captures = useQuery({ queryKey: ["captures", "source", prefix], queryFn: () => CaptureApi.forSource(prefix), staleTime: 15_000, enabled: !guest });
  const capturesBySeq = useMemo(() => {
    const m = new Map<number, CaptureInfo[]>();
    for (const c of captures.data ?? []) {
      const seq = Number(c.sourceRef.slice(prefix.length));
      m.set(seq, [...(m.get(seq) ?? []), c]);
    }
    return m;
  }, [captures.data, prefix]);

  const capture = (m: ChatMessage, text?: string) => {
    const author = userById(m.userId)?.name ?? "";
    openCapture(text ?? plainBody(m.body, (id) => userById(id)?.name, names.groupName), {
      kind: "chat",
      ref: `chat:${ch.id}:${m.seq}`,
      url: `/chat/${ch.id}?m=${messageAnchor(m)}`,
      label: `${isDm ? name : `#${name}`} · ${author}`,
    });
  };
  const openThread = (seq: number) => {
    setThread(seq);
    if (!chat.threadLoaded(seq)) chat.loadThread(seq);
  };
  const actions: MessageActions = {
    react: chat.react,
    edit: chat.edit,
    remove: chat.remove,
    openThread,
    capture: guest ? undefined : capture,
    link: (m) => appUrl(`/chat/${ch.id}?m=${messageAnchor(m)}`),
    pin: guest ? undefined : chat.pin,
    save: (m) =>
      void saved
        .toggle(ch.id, m.seq)
        .then((on) => toast(on ? t("あとで読むに保存しました") : t("保存を外しました")))
        .catch((e: Error) => toast(e.message, "error")),
    isSaved: (seq) => saved.has(ch.id, seq),
    startEdit: setEditing,
    stopEdit: () => setEditing(null),
    channels: channelList,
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

  // 最新を見ていれば既読にする（サイドバーの未読もすぐ消す）
  const readSent = useRef(0);
  const markRead = (seq: number) => {
    readSent.current = seq;
    chat.markRead(seq);
    qc.setQueryData<ChatOverview>(["chat-overview"], (o) =>
      o ? { ...o, conversations: o.conversations.map((c) => (c.id === ch.id ? { ...c, unread: false, unreadCount: 0 } : c)) } : o,
    );
  };
  useEffect(() => {
    if (!lastSeq || !atBottom.current || document.hidden || lastSeq <= readSent.current) return;
    markRead(lastSeq);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSeq, chat.status]);

  // ---- ?m=番号（または 親/返信）でそのメッセージへ、?thread=親 でスレッドを開く ----
  const target = params.get("m");
  const threadParam = params.get("thread");
  useEffect(() => {
    if ((!target && !threadParam) || chat.status !== "connected") return;
    if (threadParam) {
      const root = Number(threadParam);
      if (root) openThread(root);
    }
    if (target) {
      const [a, b] = target.split("/").map(Number);
      if (a) {
        if (b) openThread(a);
        if (!chat.byId(a)) chat.jumpTo(a);
        setHighlight(b || a);
      }
    }
    // 一度だけ飛ぶ（URL から外す）
    const next = new URLSearchParams(params);
    next.delete("m");
    next.delete("thread");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, threadParam, chat.status]);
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

  const editLast = (parent: number | null) => {
    const list = parent === null ? chat.messages : chat.thread(parent);
    const last = [...list].reverse().find((m) => m.userId === me.id && !m.deleted);
    if (!last) return false;
    setEditing(last.seq);
    return true;
  };

  const toggleStar = () =>
    void ChatApi.setMine(ch.id, { starred: !conv?.starred })
      .then(() => qc.invalidateQueries({ queryKey: ["chat-overview"] }))
      .catch((e: Error) => toast(e.message, "error"));
  const join = () =>
    void ChatApi.join(ch.id)
      .then(() => Promise.all([
        qc.invalidateQueries({ queryKey: ["chat-overview"] }),
        qc.invalidateQueries({ queryKey: ["chat-members", ch.id] }),
        qc.invalidateQueries({ queryKey: ["chat-browse"] }),
      ]))
      .catch((e: Error) => toast(e.message, "error"));

  // 「新着」の線は参加している会話だけ（のぞいているだけのチャンネルには出さない）
  const firstUnread = member && chat.lastRead !== null ? chat.messages.find((m) => m.seq > chat.lastRead! && m.userId !== me.id)?.seq : undefined;
  const typingHere = Object.entries(chat.typing)
    .filter(([, v]) => v.parent === null)
    .map(([u]) => u);

  if (chat.access === "none") {
    return <div className="flex-1 flex items-center justify-center p-6 text-soft">{t("このチャンネルを見る権限がありません")}</div>;
  }

  return (
    <ChatNames.Provider value={names}>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col">
          {/* ヘッダー */}
          <div className="h-[52px] shrink-0 flex items-center gap-1 px-2 sm:px-3 border-b border-c">
            {!sidebarOpen && (
              <button className="btn btn-ghost p-1.5 hidden md:inline-flex" onClick={() => setSidebarOpen(true)} title={t("サイドバーを開く")} aria-label={t("サイドバーを開く")}>
                <MenuIcon size={18} />
              </button>
            )}
            <button className="btn btn-ghost p-1.5 md:hidden" onClick={() => navigate("/chat")} aria-label={t("戻る")}>
              <ChevronLeft size={18} />
            </button>
            <button className="flex items-center gap-1.5 min-w-0 rounded-md px-2 py-1 hover-bg shrink" onClick={() => setDetails("about")}>
              {isDm ? (
                dmPeer ? (
                  <PresenceAvatar user={dmPeer} online={online.has(dmPeer.id)} size={22} />
                ) : (
                  <Avatar user={userById(others[0] ?? me.id)} size={22} />
                )
              ) : ch.guests ? (
                <Globe size={16} className="shrink-0" />
              ) : ch.private ? (
                <Lock size={16} className="shrink-0" />
              ) : (
                <Hash size={17} className="shrink-0" />
              )}
              <span className="font-bold text-[16px] truncate">{name}</span>
              <ChevronDown size={14} className="text-faint shrink-0" />
            </button>
            {showUnjoined && <span className="shrink-0 rounded border border-c bg-soft px-1.5 py-0.5 text-[11px] text-soft">{t("未参加")}</span>}
            {conv?.topic && (
              <button className="text-[13px] text-soft truncate min-w-0 hidden lg:block hover:text-[var(--fg)] px-1" onClick={() => setDetails("about")} title={conv.topic}>
                {conv.topic}
              </button>
            )}
            <span className="flex-1" />
            {!isDm && (
              <button className="flex items-center gap-1 rounded-md border border-c pl-1 pr-1.5 py-0.5 hover-bg shrink-0" onClick={() => setDetails("members")} title={t("メンバー")}>
                <span className="flex -space-x-1.5">
                  {members.slice(0, 3).map((u) => (
                    <Avatar key={u} user={userById(u)} size={20} ring />
                  ))}
                </span>
                <span className="text-[12px] text-soft tabular-nums pl-1">{members.length}</span>
              </button>
            )}
            <HeaderButton title={t("ピン留め")} onClick={() => setDetails("pins")}>
              <Pin size={16} />
            </HeaderButton>
            {member && (
              <HeaderButton title={conv?.starred ? t("スターを外す") : t("スターを付ける")} onClick={toggleStar}>
                <Star size={16} className={clsx(conv?.starred && "fill-amber-400 text-amber-400")} />
              </HeaderButton>
            )}
            <span title={chat.status === "connected" ? t("リアルタイム同期中") : t("接続中…")} className={clsx("px-1 shrink-0", chat.status === "connected" ? "text-emerald-500" : "text-amber-500")}>
              {chat.status === "connected" ? <Wifi size={15} /> : <WifiOff size={15} />}
            </span>
          </div>
          {!isDm && <ChannelBookmarks pageId={ch.id} canEdit={canWrite && !guest} />}
          {archived && (
            <div className="shrink-0 px-4 py-1.5 text-[12.5px] bg-amber-50 text-amber-900 border-b border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-900">
              {t("このチャンネルはゴミ箱にあります。読むことだけできます。")}
            </div>
          )}
          {ch.guests && !archived && (
            <div className="shrink-0 px-4 py-1.5 text-[12.5px] flex items-center gap-2 bg-sky-50 text-sky-900 border-b border-sky-200 dark:bg-sky-950/40 dark:text-sky-200 dark:border-sky-900">
              <Globe size={13} className="shrink-0" />
              {guest
                ? t("外部ゲストとして参加しています。見られるのはこのチャンネルだけです。")
                : t("このチャンネルには外部ゲスト（ワークスペースの外の人）が参加できます。外部に見せてよい内容だけを書いてください。")}
            </div>
          )}

          {/* メッセージ */}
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
              if (atBottom.current && lastSeq > readSent.current) markRead(lastSeq);
            }}
          >
            {chat.status !== "connected" && chat.messages.length === 0 ? (
              <div className="h-full flex items-center justify-center">
                <Spinner />
              </div>
            ) : (
              <>
                {!chat.hasMore && (
                  <Intro
                    isDm={isDm}
                    name={name}
                    ch={ch}
                    others={others}
                    me={me}
                    userById={userById}
                    canInvite={!isDm && canWrite && !guest}
                    guest={guest}
                    onInvite={() => setDetails("members")}
                    onTopic={() => setDetails("about")}
                  />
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
                  const grouped =
                    !!prev && !newDay && prev.userId === m.userId && m.createdAt - prev.createdAt < GROUP_MS && !prev.deleted && m.seq !== firstUnread && !prev.replyCount;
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
                        editing={editing === m.seq}
                      />
                    </Fragment>
                  );
                })}
                {chat.pending
                  .filter((p) => p.parent === null)
                  .map((p) => (
                    <div key={p.id} className="flex gap-3 px-5 py-0.5 opacity-60">
                      <div className="w-9 shrink-0" />
                      <div className="text-[14.5px] whitespace-pre-wrap break-words">{plainBody(p.body, (id) => userById(id)?.name, names.groupName) || p.files.map((f) => f.name).join(", ")}</div>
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
          <div className="px-4 sm:px-5 shrink-0">
            {canWrite ? (
              <Composer
                key={ch.id}
                draftKey={ch.id}
                channelId={ch.id}
                placeholder={isDm ? t("{0} へのメッセージ", name) : t("#{0} へのメッセージ", name)}
                channels={channelList}
                onTyping={() => chat.sendTyping(null)}
                onEditLast={() => editLast(null)}
                onSend={(body, files) => {
                  atBottom.current = true;
                  chat.send(body, null, files);
                }}
              />
            ) : !member && !archived ? (
              <div className="rounded-lg border border-c bg-soft px-4 py-4 flex flex-col items-center gap-2.5 text-center">
                <div className="text-[14px] flex items-center gap-1.5">
                  {ch.private ? <Lock size={15} /> : <Hash size={15} />}
                  <span className="font-semibold">{name}</span>
                </div>
                <div className="flex gap-2">
                  <button className="btn" onClick={() => setDetails("about")}>
                    {t("詳細")}
                  </button>
                  {(ch.access === "edit" || ch.access === "full") && (
                    <button className="btn btn-primary" onClick={join}>
                      {t("チャンネルに参加")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-center text-[13px] text-faint py-2">{t("閲覧のみの権限です")}</div>
            )}
            <TypingLine users={typingHere} userById={userById} />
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
            editing={editing}
            onEditLast={() => editLast(thread)}
            channelName={isDm ? name : `#${name}`}
            copyLink={isDm ? undefined : appUrl(`/chat/${ch.id}?thread=${thread}`)}
            onClose={() => setThread(null)}
          />
        )}
        {sel && !guest && (
          <button className="fixed z-[800] btn btn-primary text-xs shadow-lg" style={{ top: sel.top, left: sel.left }} onMouseDown={(e) => e.preventDefault()} onClick={sel.run}>
            <DatabaseZap size={14} /> {t("データベースに入れる")}
          </button>
        )}
        {details && (
          <ChannelDetails
            ch={ch}
            conv={conv}
            name={name}
            members={members}
            everyone={!!membersQ.data?.everyone}
            chat={chat}
            tab={details}
            onTab={setDetails}
            onClose={() => setDetails(null)}
            onJump={(m) => {
              setDetails(null);
              if (m.parent) openThread(m.parent);
              if (!chat.byId(m.parent ?? m.seq)) chat.jumpTo(m.parent ?? m.seq);
              setHighlight(m.seq);
            }}
          />
        )}
      </div>
    </ChatNames.Provider>
  );
}

function HeaderButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className="btn btn-ghost p-1.5 text-soft shrink-0" onClick={onClick} title={title} aria-label={title}>
      {children}
    </button>
  );
}

/** 会話の始まり */
function Intro({
  isDm,
  name,
  ch,
  others,
  me,
  userById,
  canInvite,
  guest,
  onInvite,
  onTopic,
}: {
  isDm: boolean;
  name: string;
  ch: ChatChannelDetail;
  others: string[];
  me: User;
  userById: (id: string) => User | undefined;
  canInvite: boolean;
  guest?: boolean;
  onInvite: () => void;
  onTopic: () => void;
}) {
  if (isDm) {
    return (
      <div className="px-5 pt-8 pb-4">
        <div className="flex -space-x-2 mb-3">
          {(others.length ? others : [me.id]).slice(0, 4).map((u) => (
            <Avatar key={u} user={userById(u)} size={56} ring />
          ))}
        </div>
        <div className="text-xl font-bold">{name}</div>
        <div className="text-soft text-sm mt-1">
          {others.length
            ? t("{0} とのダイレクトメッセージの始まりです。ここでのやりとりは参加している人だけが見られます。", name)
            : t("自分だけのメモ用のスペースです。下書きやリンク、やることを置いておけます。")}
        </div>
      </div>
    );
  }
  const creator = ch.createdBy ? userById(ch.createdBy) : undefined;
  return (
    <div className="px-5 pt-8 pb-4">
      <div className="h-12 w-12 rounded-xl bg-soft border border-c flex items-center justify-center mb-3">
        {ch.private ? <Lock size={24} className="text-soft" /> : <Hash size={26} className="text-soft" />}
      </div>
      <div className="text-2xl font-bold">{t("#{0} へようこそ", name)}</div>
      <div className="text-soft text-sm mt-1">
        {creator
          ? t("{0} が {1} に作成したチャンネルの始まりです。", creator.name, formatDate(ch.createdAt, { year: "numeric", month: "long", day: "numeric" }))
          : t("チャンネルの始まりです。")}
        {!guest && <> {t("メッセージの一部を選ぶと、データベースの行や項目にそのまま入れられます。")}</>}
      </div>
      <div className="flex flex-wrap gap-2 mt-3">
        {canInvite && (
          <button className="btn text-[13px]" onClick={onInvite}>
            <UserPlus size={14} /> {t("メンバーを追加")}
          </button>
        )}
        <button className="btn text-[13px]" onClick={onTopic}>
          {guest ? t("チャンネルの詳細") : t("トピックを見る・変える")}
        </button>
      </div>
    </div>
  );
}

function TypingLine({ users, userById }: { users: string[]; userById: (id: string) => User | undefined }) {
  const names = users.map((u) => userById(u)?.name ?? "?");
  const text =
    names.length === 0
      ? ""
      : names.length === 1
        ? t("{0} が入力中…", names[0])
        : names.length === 2
          ? t("{0} と {1} が入力中…", names[0], names[1])
          : t("何人かが入力中…");
  return (
    <div className="h-6 flex items-center text-[11.5px] text-soft px-1" aria-live="polite">
      {text && (
        <>
          <span className="inline-flex gap-0.5 mr-1.5" aria-hidden>
            <span className="h-1 w-1 rounded-full bg-current animate-bounce [animation-delay:-0.3s]" />
            <span className="h-1 w-1 rounded-full bg-current animate-bounce [animation-delay:-0.15s]" />
            <span className="h-1 w-1 rounded-full bg-current animate-bounce" />
          </span>
          <span className="font-medium">{text}</span>
        </>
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
  editing,
  onEditLast,
  channelName,
  copyLink,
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
  editing: number | null;
  onEditLast: () => boolean;
  channelName: string;
  copyLink?: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const head = chat.byId(parent);
  const { groupName } = useContext(ChatNames);
  const replies = chat.thread(parent);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number } | null>(null);
  const [preferredWidth, setPreferredWidth] = useState(() => {
    const saved = Number(readLocal(THREAD_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? Math.round(saved) : DEFAULT_THREAD_WIDTH;
  });
  const [availableWidth, setAvailableWidth] = useState(0);
  useLayoutEffect(() => {
    const container = panel.current?.parentElement;
    if (!container) return;
    const measure = () => setAvailableWidth(container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const maxWidth = availableWidth
    ? Math.floor(Math.max(availableWidth / 2, Math.min(availableWidth * 0.75, availableWidth - MIN_CONVERSATION_WIDTH)))
    : DEFAULT_THREAD_WIDTH;
  const minWidth = Math.min(280, Math.floor(maxWidth * 0.8));
  const clampWidth = (value: number) => Math.max(minWidth, Math.min(maxWidth, value));
  const width = clampWidth(preferredWidth);
  const panelSel = useSelectionCapture(ref, (seq, text) => {
    const m = chat.byId(seq);
    if (m && actions.capture) actions.capture(m, text);
  });
  useLayoutEffect(() => {
    if (ref.current && !highlight) ref.current.scrollTop = ref.current.scrollHeight;
  }, [replies.length, highlight]);
  // 開いている間に届いた返信も読んだことにする（スレッドの一覧の未読を消す）
  useEffect(() => {
    if (chat.status !== "connected") return;
    chat.markThreadRead(parent);
    const timer = setTimeout(() => qc.invalidateQueries({ queryKey: ["chat-threads"] }), 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parent, replies.length, chat.status]);
  const typing = Object.entries(chat.typing)
    .filter(([, v]) => v.parent === parent)
    .map(([u]) => u);
  const star = useThreadStar(chat.pageId, parent);
  return (
    <aside
      ref={panel}
      className="fixed inset-0 z-40 md:relative md:inset-auto md:z-auto w-full md:w-[var(--thread-width)] shrink-0 border-l border-c flex flex-col bg-[var(--bg)]"
      style={{ "--thread-width": `${width}px` } as React.CSSProperties}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t("スレッドの幅")}
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        title={t("ドラッグで幅を変更")}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none select-none hover:bg-[var(--accent)]/30 focus-visible:bg-[var(--accent)]/30 md:block"
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { pointerId: e.pointerId, startX: e.clientX, startWidth: width, width };
        }}
        onPointerMove={(e) => {
          const state = drag.current;
          if (!state || state.pointerId !== e.pointerId) return;
          const next = clampWidth(Math.round(state.startWidth + state.startX - e.clientX));
          if (next === state.width) return;
          state.width = next;
          setPreferredWidth(next);
        }}
        onLostPointerCapture={(e) => {
          const state = drag.current;
          if (state?.pointerId !== e.pointerId) return;
          if (state.width !== state.startWidth) writeLocal(THREAD_WIDTH_KEY, String(state.width));
          drag.current = null;
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 50 : 10;
          let next: number;
          if (e.key === "ArrowLeft") next = clampWidth(width + step);
          else if (e.key === "ArrowRight") next = clampWidth(width - step);
          else if (e.key === "Home") next = maxWidth;
          else if (e.key === "End") next = minWidth;
          else return;
          e.preventDefault();
          setPreferredWidth(next);
          writeLocal(THREAD_WIDTH_KEY, String(next));
        }}
      />
      <div className="h-[52px] shrink-0 flex items-center gap-1 px-4 border-b border-c">
        <div className="min-w-0 flex-1">
          <div className="font-bold text-[15px]">{t("スレッド")}</div>
          <div className="text-[11.5px] text-soft truncate">{channelName}</div>
        </div>
        {copyLink && head && (!head.deleted || head.replyCount > 0) && (
          <HeaderButton title={t("スレッドのリンクをコピー")} onClick={async () => {
            try {
              await navigator.clipboard.writeText(copyLink);
              toast(t("リンクをコピーしました"));
            } catch {
              toast(t("リンクをコピーできませんでした"), "error");
            }
          }}>
            <Link2 size={16} />
          </HeaderButton>
        )}
        <button
          className="btn btn-ghost p-1"
          title={star.starred ? t("お気に入りから外す") : t("お気に入りにする")}
          aria-label={star.starred ? t("お気に入りから外す") : t("お気に入りにする")}
          aria-pressed={star.starred}
          onClick={() =>
            void star
              .toggle()
              .then((on) => toast(on ? t("スレッドをお気に入りにしました") : t("スレッドをお気に入りから外しました")))
              .catch((e: Error) => toast(e.message, "error"))
          }
        >
          <Star size={16} className={clsx(star.starred ? "fill-amber-400 text-amber-400" : "text-soft")} />
        </button>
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
              <MessageItem
                m={head}
                me={me}
                userById={userById}
                grouped={false}
                canWrite={canWrite}
                canModerate={canModerate}
                captures={capturesBySeq.get(head.seq)}
                actions={actions}
                editing={editing === head.seq}
                inThread
              />
            </div>
            <div className="flex items-center gap-3 px-5 my-2">
              <span className="text-[12px] text-soft">{t("{0} 件の返信", head.replyCount)}</span>
              <div className="flex-1 border-t border-c" />
            </div>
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
                    editing={editing === m.seq}
                    inThread
                  />
                </div>
              );
            })}
            {chat.pending
              .filter((p) => p.parent === parent)
              .map((p) => (
                <div key={p.id} className="px-5 py-0.5 pl-[68px] text-[14.5px] opacity-60 whitespace-pre-wrap">
                  {plainBody(p.body, (id) => userById(id)?.name, groupName)}
                </div>
              ))}
          </>
        )}
      </div>
      {canWrite && head && !head.deleted && (
        <div className="px-4 shrink-0">
          <Composer
            key={parent}
            compact
            autoFocus
            draftKey={`${parent}@${chat.pageId}`}
            channelId={chat.pageId}
            placeholder={t("返信…")}
            channels={actions.channels}
            onTyping={() => chat.sendTyping(parent)}
            onEditLast={onEditLast}
            onSend={(body, files) => chat.send(body, parent, files)}
          />
          <TypingLine users={typing} userById={userById} />
        </div>
      )}
      {panelSel && actions.capture && (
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
    <div className="sticky top-0 z-[5] flex items-center gap-3 px-5 mt-4 mb-1">
      <div className="flex-1 border-t border-c" />
      <span className="text-[11.5px] font-semibold rounded-full border border-c bg-[var(--bg)] px-3 py-0.5 shadow-sm">
        {formatDate(ms, { month: "long", day: "numeric", weekday: "short" })}
      </span>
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
