import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bell, BellOff, BellRing, Check, Copy, Globe, Hash, Lock, LogOut, Pin, PinOff, Search, Star, Trash2, UserMinus, Users } from "lucide-react";
import { channelName, type ChatChannelDetail, type ChatConversation, type ChatMessage, type GuestInvite } from "../../shared/chat";
import type { User } from "../../shared/types";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { formatDate, formatDateTime, t } from "../lib/i18n";
import { Avatar, Modal, Spinner, Toggle, toast } from "../components/ui";
import type { ChatHandle } from "./useChat";
import { MessageBody } from "./body";
import { ChatApi, type NotifyLevel } from "./api";
import { PresenceAvatar } from "./presence";
import { GuestBadge } from "./MessageItem";

export type DetailsTab = "about" | "members" | "pins" | "guests";

const refresh = (qc: ReturnType<typeof useQueryClient>, pageId?: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ["chat-overview"] }),
    qc.invalidateQueries({ queryKey: ["chat-browse"] }),
    ...(pageId
      ? [
          qc.invalidateQueries({ queryKey: ["chat-members", pageId] }),
          qc.invalidateQueries({ queryKey: ["chat-channel", pageId] }),
          qc.invalidateQueries({ queryKey: ["chat-invites", pageId] }),
        ]
      : []),
  ]);

const fail = (e: unknown) => toast((e as Error).message, "error");

/** チャンネル（DM）の詳細: 概要・メンバー・ピン留め */
export function ChannelDetails({
  ch,
  conv,
  name,
  members,
  everyone,
  chat,
  tab,
  onTab,
  onClose,
  onJump,
}: {
  ch: ChatChannelDetail;
  conv: ChatConversation | undefined;
  name: string;
  members: string[];
  everyone: boolean;
  chat: ChatHandle;
  tab: DetailsTab;
  onTab: (t: DetailsTab) => void;
  onClose: () => void;
  onJump: (m: ChatMessage) => void;
}) {
  const isDm = !!ch.dm;
  const tabs: { id: DetailsTab; label: string }[] = [
    { id: "about", label: t("概要") },
    { id: "members", label: t("メンバー（{0}）", members.length) },
    { id: "pins", label: t("ピン留め") },
    ...(ch.guests && ch.canInviteGuests ? [{ id: "guests" as const, label: t("外部ゲスト") }] : []),
  ];
  return (
    <Modal
      open
      onClose={onClose}
      width={580}
      title={
        <span className="flex items-center gap-1.5">
          {isDm ? null : ch.guests ? <Globe size={16} /> : ch.private ? <Lock size={16} /> : <Hash size={17} />}
          {name}
        </span>
      }
    >
      <div className="flex gap-1 px-3 border-b border-c">
        {tabs.map((x) => (
          <button
            key={x.id}
            className={clsx("px-3 py-2 text-[13px] border-b-2 -mb-px", tab === x.id ? "border-[var(--accent)] font-semibold" : "border-transparent text-soft hover:text-[var(--fg)]")}
            onClick={() => onTab(x.id)}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="p-4 min-h-[260px]">
        {tab === "about" && <AboutTab ch={ch} conv={conv} isDm={isDm} members={members} onClose={onClose} />}
        {tab === "members" && <MembersTab ch={ch} isDm={isDm} members={members} everyone={everyone} />}
        {tab === "pins" && <PinsTab chat={chat} onJump={onJump} />}
        {tab === "guests" && <GuestsTab ch={ch} />}
      </div>
    </Modal>
  );
}

/** チャンネルの通知の段階（DM は「通知をオフにする」だけ） */
const NOTIFY_LEVELS: { value: NotifyLevel; label: () => string; hint: () => string }[] = [
  { value: "all", label: () => t("すべてのメッセージ"), hint: () => t("このチャンネルの新しいメッセージを、すべて知らせます（スレッドの返信は、自分のスレッドだけ）。") },
  { value: "default", label: () => t("メンションと返信"), hint: () => t("メンションと、自分のスレッドへの返信を知らせます。") },
  { value: "off", label: () => t("オフ"), hint: () => t("メンションだけ知らせます。未読も目立たせません。") },
];

function AboutTab({ ch, conv, isDm, members, onClose }: { ch: ChatChannelDetail; conv: ChatConversation | undefined; isDm: boolean; members: string[]; onClose: () => void }) {
  const { me, userById } = useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // 外部ゲストは、名前・トピックの変更や抜けることはできない（見るだけ）
  const guest = me.role === "guest";
  const canEdit = (ch.access === "edit" || ch.access === "full") && !ch.archived && !guest;
  // 非公開・全員参加・外部ゲストの切り替えとゴミ箱は、作った人と管理者だけ
  const isOwner = ch.owner && !ch.archived;
  const member = isDm || !!conv;
  const [nameDraft, setNameDraft] = useState(ch.name);
  const [topic, setTopic] = useState(conv?.topic ?? "");
  const [busy, setBusy] = useState(false);
  const creator = ch.createdBy ? userById(ch.createdBy) : undefined;

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh(qc, ch.id);
      if (done) toast(done);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-[14px]">
      {!isDm && (
        <>
          <Field label={t("チャンネル名")}>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Hash size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
                <input className="input pl-7" value={nameDraft} disabled={!canEdit} maxLength={80} onChange={(e) => setNameDraft(e.target.value)} />
              </div>
              {canEdit && channelName(nameDraft) !== ch.name && (
                <button className="btn btn-primary" disabled={busy || !channelName(nameDraft)} onClick={() => void run(() => ChatApi.updateChannel(ch.id, { name: nameDraft }), t("名前を変えました"))}>
                  {t("保存")}
                </button>
              )}
            </div>
          </Field>
          <Field label={t("トピック")} hint={t("チャンネルの名前の横に出る、短い説明です。")}>
            <div className="flex gap-2">
              <input className="input flex-1" value={topic} disabled={!canEdit} maxLength={250} placeholder={t("例: 毎週の進み具合を共有する")} onChange={(e) => setTopic(e.target.value)} />
              {canEdit && topic.trim() !== (conv?.topic ?? "") && (
                <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => ChatApi.updateChannel(ch.id, { topic }), t("トピックを変えました"))}>
                  {t("保存")}
                </button>
              )}
            </div>
          </Field>
          <div className="text-[12.5px] text-soft">
            {creator ? t("{0} が {1} に作成", creator.name, formatDate(ch.createdAt, { year: "numeric", month: "long", day: "numeric" })) : formatDate(ch.createdAt)}
          </div>
          {isOwner && (
            <div className="rounded-lg border border-c divide-y divide-[var(--border)]">
              <SettingRow
                title={t("非公開チャンネル")}
                desc={t("招待された人だけが見られます。チャンネルを探す画面にも出ません。")}
                checked={ch.private}
                disabled={busy || ch.everyone || ch.guests}
                onChange={(v) => void run(() => ChatApi.updateChannel(ch.id, { private: v }), v ? t("非公開にしました") : t("公開にしました"))}
              />
              <SettingRow
                title={t("全員が参加するチャンネル")}
                desc={t("ワークスペースの全員のサイドバーに出て、抜けられなくなります（お知らせ用など）。")}
                checked={ch.everyone}
                disabled={busy || ch.private}
                onChange={(v) => void run(() => ChatApi.updateChannel(ch.id, { everyone: v }))}
              />
              {ch.private && (ch.canInviteGuests || ch.guests) && (
                <SettingRow
                  title={t("外部ゲストを招待できる")}
                  desc={t("ワークスペースの外の人を、招待のリンクでこのチャンネルだけに招けます（相手は Google アカウントでログイン）。オフにすると、ゲストは全員外れます。")}
                  checked={ch.guests}
                  disabled={busy}
                  onChange={(v) => {
                    if (!v && !confirm(t("外部ゲストを全員外し、使われていない招待も取り消します。よろしいですか？"))) return;
                    void run(() => ChatApi.updateChannel(ch.id, { guests: v }), v ? t("外部ゲストを招待できるようにしました") : t("外部ゲストをやめました"));
                  }}
                />
              )}
            </div>
          )}
        </>
      )}
      {isDm && (
        <Field label={t("参加している人")}>
          <div className="flex flex-wrap gap-2">
            {members.map((u) => (
              <span key={u} className="inline-flex items-center gap-1.5 rounded-full border border-c pl-1 pr-2.5 py-0.5 text-[13px]">
                <Avatar user={userById(u)} size={20} />
                {userById(u)?.name ?? "?"}
                {u === me.id && <span className="text-faint">{t("（自分）")}</span>}
              </span>
            ))}
          </div>
          <div className="text-[12px] text-soft mt-2">{t("ダイレクトメッセージは、参加している人だけが見られます（管理者も見られません）。")}</div>
        </Field>
      )}
      {!isDm && conv && <NotifyLevelField level={conv.notifyAll ? "all" : conv.muted ? "off" : "default"} busy={busy} onChange={(l) => void run(() => ChatApi.setMine(ch.id, { notify: l.value }), t("通知を「{0}」にしました", l.label()))} />}
      <div className="flex flex-wrap gap-2 pt-1">
        {member ? (
          <>
            <button className="btn" disabled={busy} onClick={() => void run(() => ChatApi.setMine(ch.id, { starred: !conv?.starred }))}>
              <Star size={14} className={clsx(conv?.starred && "fill-amber-400 text-amber-400")} /> {conv?.starred ? t("スターを外す") : t("スターを付ける")}
            </button>
            {isDm && (
              <button className="btn" disabled={busy} onClick={() => void run(() => ChatApi.setMine(ch.id, { muted: !conv?.muted }), conv?.muted ? t("通知をオンにしました") : t("通知をオフにしました"))}>
                {conv?.muted ? <Bell size={14} /> : <BellOff size={14} />} {conv?.muted ? t("通知をオンにする") : t("通知をオフにする")}
              </button>
            )}
            {!isDm && !conv?.everyone && conv && !guest && (
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await ChatApi.leave(ch.id);
                    onClose();
                    navigate("/chat");
                  }, t("#{0} から抜けました", ch.name))
                }
              >
                <LogOut size={14} /> {t("チャンネルから抜ける")}
              </button>
            )}
          </>
        ) : (
          canEdit && (
            <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => ChatApi.join(ch.id), t("#{0} に参加しました", ch.name))}>
              {t("チャンネルに参加")}
            </button>
          )
        )}
        {!isDm && isOwner && (
          <button
            className="btn text-red-600 dark:text-red-400 ml-auto"
            disabled={busy}
            onClick={() => {
              if (!confirm(t("#{0} をゴミ箱に移しますか？ゴミ箱から元に戻せます。", ch.name))) return;
              void run(async () => {
                await Api.archivePage(ch.id);
                onClose();
                navigate("/chat");
              }, t("ゴミ箱に移しました"));
            }}
          >
            <Trash2 size={14} /> {t("ゴミ箱に移す")}
          </button>
        )}
      </div>
    </div>
  );
}

function MembersTab({ ch, isDm, members, everyone }: { ch: ChatChannelDetail; isDm: boolean; members: string[]; everyone: boolean }) {
  const { me, userById, online } = useApp();
  const qc = useQueryClient();
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const canInvite = !isDm && !everyone && (ch.access === "edit" || ch.access === "full") && !ch.archived && me.role !== "guest";
  const canRemove = !isDm && !everyone && ch.owner && !ch.archived;
  const sorted = useMemo(() => [...members].sort((a, b) => Number(online.has(b)) - Number(online.has(a)) || (userById(a)?.name ?? "").localeCompare(userById(b)?.name ?? "")), [members, online, userById]);

  const invite = async () => {
    setBusy(true);
    try {
      const r = await ChatApi.addMembers(ch.id, [...adding]);
      await refresh(qc, ch.id);
      setAdding(new Set());
      toast(r.skipped.length ? t("{0} 人を追加しました（{1} 人はこのチャンネルを見られないため追加できませんでした）", r.added.length, r.skipped.length) : t("{0} 人を追加しました", r.added.length));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {everyone && <div className="text-[12.5px] text-soft">{t("全員が参加するチャンネルです。ワークスペースの全員がメンバーです。")}</div>}
      {canInvite && (
        <div className="rounded-lg border border-c p-3 space-y-2">
          <div className="text-[13px] font-semibold flex items-center gap-1.5">
            <Users size={14} /> {t("メンバーを追加")}
          </div>
          <UserPicker exclude={new Set(members)} selected={adding} onChange={setAdding} max={50} compact />
          <div className="flex justify-end">
            <button className="btn btn-primary" disabled={!adding.size || busy} onClick={() => void invite()}>
              {t("{0} 人を追加", adding.size)}
            </button>
          </div>
        </div>
      )}
      <div className="space-y-0.5">
        {sorted.map((u) => {
          const user = userById(u);
          return (
            <div key={u} className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 hover-bg">
              <PresenceAvatar user={user} online={online.has(u)} size={30} />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium truncate">
                  {user?.name ?? "?"} {u === me.id && <span className="text-faint font-normal">{t("（自分）")}</span>}
                  {u === ch.createdBy && !isDm && <span className="ml-1.5 text-[11px] rounded bg-soft border border-c px-1 py-px text-soft">{t("作成者")}</span>}
                  {user?.role === "guest" && (
                    <span className="ml-1.5">
                      <GuestBadge />
                    </span>
                  )}
                </div>
                <div className="text-[12px] text-faint truncate">{user?.email}</div>
              </div>
              {canRemove && u !== me.id && (
                <button
                  className="btn btn-ghost p-1.5 text-faint hover:text-red-500 opacity-0 group-hover:opacity-100 touch:opacity-100"
                  title={t("チャンネルから外す")}
                  onClick={() => {
                    if (!confirm(t("{0} をチャンネルから外しますか？", user?.name ?? ""))) return;
                    void ChatApi.removeMember(ch.id, u)
                      .then(() => refresh(qc, ch.id))
                      .catch(fail);
                  }}
                >
                  <UserMinus size={15} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PinsTab({ chat, onJump }: { chat: ChatHandle; onJump: (m: ChatMessage) => void }) {
  const { me, userById } = useApp();
  useEffect(() => {
    chat.loadPins();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.status]);
  if (!chat.pins) {
    return (
      <div className="py-10 flex justify-center">
        <Spinner />
      </div>
    );
  }
  if (!chat.pins.length) {
    return (
      <div className="py-10 text-center text-soft text-[13.5px]">
        <Pin size={22} className="mx-auto mb-2 text-faint" />
        {t("ピン留めしたメッセージはありません。メッセージの「…」からピン留めすると、ここにまとまります。")}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {chat.pins.map((m) => (
        <div key={m.seq} className="group rounded-lg border border-c p-3 hover-bg cursor-pointer" onClick={() => onJump(m)}>
          <div className="flex items-center gap-2 mb-1">
            <Avatar user={userById(m.userId)} size={20} />
            <span className="text-[13px] font-semibold">{userById(m.userId)?.name ?? "?"}</span>
            <span className="text-[11px] text-faint">{formatDateTime(m.createdAt)}</span>
            <span className="flex-1" />
            <button
              className="btn btn-ghost p-1 text-faint opacity-0 group-hover:opacity-100 touch:opacity-100"
              title={t("ピン留めを外す")}
              onClick={(e) => {
                e.stopPropagation();
                chat.pin(m.seq);
              }}
            >
              <PinOff size={14} />
            </button>
          </div>
          <div className="text-[13.5px] whitespace-pre-wrap break-words line-clamp-4">
            <MessageBody body={m.body} userById={userById} me={me.id} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 外部ゲストの招待（リンクを作る・一覧・取り消す） */
function GuestsTab({ ch }: { ch: ChatChannelDetail }) {
  const { userById } = useApp();
  const qc = useQueryClient();
  const invites = useQuery({ queryKey: ["chat-invites", ch.id], queryFn: () => ChatApi.invites(ch.id), enabled: ch.canInviteGuests });
  const [email, setEmail] = useState("");
  const [days, setDays] = useState<"7" | "30" | "90" | "none">("30");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; email: string; expiresAt: number } | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await ChatApi.createInvite(ch.id, { email: email.trim(), days: days === "none" ? null : (Number(days) as 7 | 30 | 90) });
      setLink({ url: r.url, email: email.trim(), expiresAt: r.expiresAt });
      setEmail("");
      await qc.invalidateQueries({ queryKey: ["chat-invites", ch.id] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const status = (i: GuestInvite) =>
    i.revokedAt ? t("取り消し済み") : i.acceptedAt ? t("参加済み") : i.expiresAt < Date.now() ? t("期限切れ") : t("未使用（{0} まで）", formatDateTime(i.expiresAt));
  return (
    <div className="space-y-4 text-[14px]">
      <p className="text-[12.5px] text-soft">
        {t("ワークスペースの外の人を、このチャンネルだけに招待します。相手は、招待したメールアドレスの Google アカウントでログインします。リンクは 1 回だけ使え、7 日で使えなくなります。")}
      </p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label={t("招待する人のメールアドレス")}>
          <input className="input" type="email" required maxLength={254} value={email} placeholder="name@example.com" onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={t("参加できる期間")}>
          <select className="input" value={days} onChange={(e) => setDays(e.target.value as typeof days)}>
            <option value="7">{t("{0} 日", 7)}</option>
            <option value="30">{t("{0} 日", 30)}</option>
            <option value="90">{t("{0} 日", 90)}</option>
            <option value="none">{t("期限なし")}</option>
          </select>
        </Field>
        {error && <div className="text-[13px] text-red-600 dark:text-red-400">{error}</div>}
        <button className="btn btn-primary" disabled={busy || !email.trim()}>
          {t("招待のリンクを作る")}
        </button>
      </form>
      {link && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-900 p-3 space-y-2">
          <div className="text-[13px] font-medium">{t("{0} さんへの招待のリンクができました", link.email)}</div>
          <div className="flex gap-2">
            <input readOnly className="input font-mono text-[12px]" value={link.url} onFocus={(e) => e.currentTarget.select()} aria-label={t("招待のリンク")} />
            <button type="button" className="btn shrink-0" onClick={() => void navigator.clipboard.writeText(link.url).then(() => toast(t("リンクをコピーしました")))}>
              <Copy size={14} /> {t("コピー")}
            </button>
          </div>
          <div className="text-[12px] text-soft">
            {t("このリンクは、ここで一度だけ表示されます。相手にだけ渡してください。使える期限: {0}", formatDateTime(link.expiresAt))}
          </div>
        </div>
      )}
      <div>
        <div className="text-[12.5px] font-semibold mb-1">{t("招待の一覧")}</div>
        {invites.isLoading ? (
          <Spinner />
        ) : !invites.data?.length ? (
          <div className="text-[13px] text-faint">{t("まだありません。")}</div>
        ) : (
          <div className="divide-y divide-[var(--border)] border-y border-c">
            {invites.data.map((i) => (
              <div key={i.id} className="flex items-center gap-2 py-2 text-[13px]">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{i.email}</div>
                  <div className="text-[12px] text-soft truncate">
                    {status(i)} · {t("招待: {0}", userById(i.invitedBy ?? "")?.name ?? "")} · {i.accessDays ? t("参加できる期間 {0} 日", i.accessDays) : t("期限なし")}
                  </div>
                </div>
                {!i.acceptedAt && !i.revokedAt && i.expiresAt > Date.now() && (
                  <button
                    className="btn text-xs"
                    onClick={() =>
                      void ChatApi.revokeInvite(ch.id, i.id)
                        .then(() => qc.invalidateQueries({ queryKey: ["chat-invites", ch.id] }))
                        .then(() => toast(t("招待を取り消しました")))
                        .catch(fail)
                    }
                  >
                    {t("取り消す")}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** チャンネルの通知: すべてのメッセージ / メンションと返信 / オフ */
function NotifyLevelField({ level, busy, onChange }: { level: NotifyLevel; busy: boolean; onChange: (l: (typeof NOTIFY_LEVELS)[number]) => void }) {
  return (
    <Field label={t("通知")} hint={NOTIFY_LEVELS.find((l) => l.value === level)!.hint()}>
      <div role="radiogroup" aria-label={t("通知")} className="inline-flex flex-wrap items-center rounded-md p-0.5 bg-[var(--bg-hover)]">
        {NOTIFY_LEVELS.map((l) => (
          <button
            key={l.value}
            type="button"
            role="radio"
            aria-checked={level === l.value}
            disabled={busy}
            onClick={() => level !== l.value && onChange(l)}
            className={clsx(
              "h-7 px-2.5 rounded text-[13px] whitespace-nowrap transition-colors inline-flex items-center gap-1.5",
              level === l.value ? "bg-[var(--bg)] dark:bg-[#3a3a3a] shadow-sm font-medium" : "text-soft hover:text-[var(--fg)]",
            )}
          >
            {l.value === "all" ? <BellRing size={13} /> : l.value === "off" ? <BellOff size={13} /> : <Bell size={13} />}
            {l.label()}
          </button>
        ))}
      </div>
    </Field>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[12.5px] font-semibold mb-1">{label}</div>
      {children}
      {hint && <div className="text-[12px] text-faint mt-1">{hint}</div>}
    </div>
  );
}

function SettingRow({ title, desc, checked, disabled, onChange }: { title: string; desc: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={clsx("flex items-start gap-3 px-3 py-2.5", disabled && "opacity-60")}>
      <div className="flex-1">
        <div className="text-[13.5px] font-medium">{title}</div>
        <div className="text-[12px] text-soft">{desc}</div>
      </div>
      <Toggle checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** 人を選ぶ（名前・メールで絞り込み、複数選べる） */
export function UserPicker({
  selected,
  onChange,
  exclude,
  max = 8,
  compact,
  includeMe,
  autoFocus,
}: {
  selected: Set<string>;
  onChange: (s: Set<string>) => void;
  exclude?: Set<string>;
  max?: number;
  compact?: boolean;
  includeMe?: boolean;
  autoFocus?: boolean;
}) {
  const { me, users, online } = useApp();
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const list = users
    .filter((u) => (includeMe || u.id !== me.id) && !exclude?.has(u.id) && u.role !== "guest")
    .filter((u) => !query || u.name.toLowerCase().includes(query) || u.email.toLowerCase().includes(query))
    .sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)) || a.name.localeCompare(b.name));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else if (next.size < max) next.add(id);
    onChange(next);
  };
  return (
    <div>
      <div className="relative">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
        <input className="input pl-8" autoFocus={autoFocus} value={q} placeholder={t("名前やメールアドレスで探す")} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className={clsx("mt-2 overflow-y-auto scrollbar-thin space-y-0.5", compact ? "max-h-44" : "max-h-72")}>
        {list.length === 0 && <div className="text-[13px] text-faint px-2 py-3">{t("見つかりません")}</div>}
        {list.map((u: User) => (
          <button key={u.id} type="button" className={clsx("w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left", selected.has(u.id) ? "active-bg" : "hover-bg")} onClick={() => toggle(u.id)}>
            <PresenceAvatar user={u} online={online.has(u.id)} size={26} />
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] truncate">
                {u.name} {u.id === me.id && <span className="text-faint">{t("（自分）")}</span>}
              </span>
              <span className="block text-[11.5px] text-faint truncate">{u.email}</span>
            </span>
            <span className={clsx("h-4 w-4 rounded border flex items-center justify-center shrink-0", selected.has(u.id) ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-c")}>
              {selected.has(u.id) && <Check size={12} />}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** チャンネルを作る */
export function CreateChannelDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [priv, setPriv] = useState(false);
  const [members, setMembers] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const normalized = channelName(name);
  const submit = async () => {
    if (!normalized) return;
    setBusy(true);
    setError(null);
    try {
      const r = await ChatApi.createChannel({ name, topic, private: priv, members: [...members] });
      await refresh(qc);
      onClose();
      navigate(`/chat/${r.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={t("チャンネルを作成")} width={520}>
      <form
        className="p-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("名前")} hint={normalized && normalized !== name.trim() ? t("「#{0}」として作成します", normalized) : t("チャンネルは、話題やチームごとに作るのがおすすめです。")}>
          <div className="relative">
            {priv ? <Lock size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" /> : <Hash size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />}
            <input className="input pl-7" autoFocus maxLength={80} value={name} placeholder={t("例: 企画")} onChange={(e) => setName(e.target.value)} />
          </div>
        </Field>
        <Field label={t("トピック（任意）")}>
          <input className="input" maxLength={250} value={topic} placeholder={t("このチャンネルで話すこと")} onChange={(e) => setTopic(e.target.value)} />
        </Field>
        <div className="rounded-lg border border-c">
          <SettingRow title={t("非公開にする")} desc={t("招待された人だけが見られます。あとから変えることもできます。")} checked={priv} onChange={setPriv} />
        </div>
        <Field label={t("一緒に参加する人（任意）")}>
          <UserPicker selected={members} onChange={setMembers} max={100} compact />
        </Field>
        {error && <div className="text-[13px] text-red-600 dark:text-red-400">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            {t("キャンセル")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={!normalized || busy}>
            {t("作成")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** チャンネルを探す（参加していないチャンネルも） */
export function BrowseChannelsDialog({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const browse = useQuery({ queryKey: ["chat-browse"], queryFn: ChatApi.browse, staleTime: 0 });
  const query = q.trim().toLowerCase();
  const list = (browse.data ?? []).filter((c) => !query || c.name.toLowerCase().includes(query) || c.topic.toLowerCase().includes(query));
  const open = (id: string) => {
    onClose();
    navigate(`/chat/${id}`);
  };
  return (
    <Modal open onClose={onClose} title={t("チャンネルを探す")} width={600}>
      <div className="p-4 space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
            <input className="input pl-8" autoFocus value={q} placeholder={t("チャンネルを名前やトピックで探す")} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className="btn" onClick={onCreate}>
            {t("チャンネルを作成")}
          </button>
        </div>
        <div className="text-[12px] text-faint">{t("{0} 件のチャンネル", list.length)}</div>
        {browse.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : (
          <div className="divide-y divide-[var(--border)] border-y border-c -mx-4">
            {list.map((c) => (
              <div key={c.id} className="group flex items-center gap-3 px-4 py-2.5 hover-bg cursor-pointer" onClick={() => open(c.id)}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 font-semibold text-[14px]">
                    {c.private ? <Lock size={13} /> : <Hash size={14} />}
                    <span className="truncate">{c.name}</span>
                  </div>
                  <div className="text-[12px] text-soft truncate">
                    {c.joined && <span className="text-emerald-600 dark:text-emerald-400 font-medium">{t("参加中")} · </span>}
                    {t("{0} 人", c.memberCount)}
                    {c.topic && ` · ${c.topic}`}
                  </div>
                </div>
                {!c.joined && (
                  <button
                    className="btn btn-primary text-xs opacity-0 group-hover:opacity-100 touch:opacity-100 focus:opacity-100"
                    onClick={(e) => {
                      e.stopPropagation();
                      void ChatApi.join(c.id)
                        .then(() => refresh(qc, c.id))
                        .then(() => open(c.id))
                        .catch(fail);
                    }}
                  >
                    {t("参加")}
                  </button>
                )}
              </div>
            ))}
            {!list.length && <div className="px-4 py-8 text-center text-[13px] text-soft">{t("見つかりません")}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** ダイレクトメッセージを始める（1 人なら 1 対 1、複数ならグループ） */
export function NewDmDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await ChatApi.openDm([...selected]);
      await qc.invalidateQueries({ queryKey: ["chat-overview"] });
      onClose();
      navigate(`/chat/${r.id}`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={t("新しいメッセージ")} width={480}>
      <div className="p-4 space-y-3">
        <div className="text-[12.5px] text-soft">{t("相手を選んでください（8 人まで）。自分だけを選ぶと、メモ用のスペースになります。")}</div>
        <UserPicker selected={selected} onChange={setSelected} max={8} includeMe autoFocus />
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>
            {t("キャンセル")}
          </button>
          <button className="btn btn-primary" disabled={!selected.size || busy} onClick={() => void submit()}>
            {t("メッセージを開く")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
