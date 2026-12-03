import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bell, BellOff, Check, Hash, Lock, LogOut, Pin, PinOff, Search, Star, Trash2, UserMinus, Users } from "lucide-react";
import { channelName, type ChatConversation, type ChatMessage } from "../../shared/chat";
import type { Page, User } from "../../shared/types";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { formatDate, formatDateTime, t } from "../lib/i18n";
import { Avatar, Modal, Spinner, Toggle, toast } from "../components/ui";
import type { ChatHandle } from "./useChat";
import { MessageBody } from "./body";
import { ChatApi } from "./api";
import { PresenceAvatar } from "./presence";

export type DetailsTab = "about" | "members" | "pins";

const refresh = (qc: ReturnType<typeof useQueryClient>, pageId?: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ["chat-overview"] }),
    qc.invalidateQueries({ queryKey: ["chat-browse"] }),
    ...(pageId ? [qc.invalidateQueries({ queryKey: ["chat-members", pageId] }), qc.invalidateQueries({ queryKey: ["page", pageId] })] : []),
  ]);

const fail = (e: unknown) => toast((e as Error).message, "error");

/** チャンネル（DM）の詳細: 概要・メンバー・ピン留め */
export function ChannelDetails({
  page,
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
  page: Page;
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
  const isDm = !!page.dm;
  const tabs: { id: DetailsTab; label: string }[] = [
    { id: "about", label: t("概要") },
    { id: "members", label: t("メンバー（{0}）", members.length) },
    { id: "pins", label: t("ピン留め") },
  ];
  return (
    <Modal
      open
      onClose={onClose}
      width={580}
      title={
        <span className="flex items-center gap-1.5">
          {isDm ? null : page.restricted ? <Lock size={16} /> : <Hash size={17} />}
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
        {tab === "about" && <AboutTab page={page} conv={conv} isDm={isDm} members={members} onClose={onClose} />}
        {tab === "members" && <MembersTab page={page} isDm={isDm} members={members} everyone={everyone} />}
        {tab === "pins" && <PinsTab chat={chat} onJump={onJump} />}
      </div>
    </Modal>
  );
}

function AboutTab({ page, conv, isDm, members, onClose }: { page: Page; conv: ChatConversation | undefined; isDm: boolean; members: string[]; onClose: () => void }) {
  const { me, userById } = useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canEdit = (page.access === "edit" || page.access === "full") && !page.archivedAt;
  // 非公開・全員参加の切り替えとゴミ箱は、作った人と管理者だけ
  const isOwner = (me.role === "admin" || page.createdBy === me.id) && !page.archivedAt;
  const member = isDm || !!conv;
  const [nameDraft, setNameDraft] = useState(page.title);
  const [topic, setTopic] = useState(conv?.topic ?? "");
  const [busy, setBusy] = useState(false);
  const creator = page.createdBy ? userById(page.createdBy) : undefined;

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh(qc, page.id);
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
              {canEdit && channelName(nameDraft) !== page.title && (
                <button className="btn btn-primary" disabled={busy || !channelName(nameDraft)} onClick={() => void run(() => ChatApi.updateChannel(page.id, { name: nameDraft }), t("名前を変えました"))}>
                  {t("保存")}
                </button>
              )}
            </div>
          </Field>
          <Field label={t("トピック")} hint={t("チャンネルの名前の横に出る、短い説明です。")}>
            <div className="flex gap-2">
              <input className="input flex-1" value={topic} disabled={!canEdit} maxLength={250} placeholder={t("例: 毎週の進み具合を共有する")} onChange={(e) => setTopic(e.target.value)} />
              {canEdit && topic.trim() !== (conv?.topic ?? "") && (
                <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => ChatApi.updateChannel(page.id, { topic }), t("トピックを変えました"))}>
                  {t("保存")}
                </button>
              )}
            </div>
          </Field>
          <div className="text-[12.5px] text-soft">
            {creator ? t("{0} が {1} に作成", creator.name, formatDate(page.createdAt, { year: "numeric", month: "long", day: "numeric" })) : formatDate(page.createdAt)}
          </div>
          {isOwner && (
            <div className="rounded-lg border border-c divide-y divide-[var(--border)]">
              <SettingRow
                title={t("非公開チャンネル")}
                desc={t("招待された人だけが見られます。チャンネルを探す画面にも出ません。")}
                checked={page.restricted}
                disabled={busy || !!conv?.everyone}
                onChange={(v) => void run(() => ChatApi.updateChannel(page.id, { private: v }), v ? t("非公開にしました") : t("公開にしました"))}
              />
              <SettingRow
                title={t("全員が参加するチャンネル")}
                desc={t("ワークスペースの全員のサイドバーに出て、抜けられなくなります（お知らせ用など）。")}
                checked={!!conv?.everyone}
                disabled={busy || page.restricted}
                onChange={(v) => void run(() => ChatApi.updateChannel(page.id, { everyone: v }))}
              />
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
      <div className="flex flex-wrap gap-2 pt-1">
        {member ? (
          <>
            <button className="btn" disabled={busy} onClick={() => void run(() => ChatApi.setMine(page.id, { starred: !conv?.starred }))}>
              <Star size={14} className={clsx(conv?.starred && "fill-amber-400 text-amber-400")} /> {conv?.starred ? t("スターを外す") : t("スターを付ける")}
            </button>
            <button className="btn" disabled={busy} onClick={() => void run(() => ChatApi.setMine(page.id, { muted: !conv?.muted }), conv?.muted ? t("通知をオンにしました") : t("通知をオフにしました"))}>
              {conv?.muted ? <Bell size={14} /> : <BellOff size={14} />} {conv?.muted ? t("通知をオンにする") : t("通知をオフにする")}
            </button>
            {!isDm && !conv?.everyone && conv && (
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await ChatApi.leave(page.id);
                    onClose();
                    navigate("/chat");
                  }, t("#{0} から抜けました", page.title))
                }
              >
                <LogOut size={14} /> {t("チャンネルから抜ける")}
              </button>
            )}
          </>
        ) : (
          canEdit && (
            <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => ChatApi.join(page.id), t("#{0} に参加しました", page.title))}>
              {t("チャンネルに参加")}
            </button>
          )
        )}
        {!isDm && isOwner && (
          <button
            className="btn text-red-600 dark:text-red-400 ml-auto"
            disabled={busy}
            onClick={() => {
              if (!confirm(t("#{0} をゴミ箱に移しますか？ゴミ箱から元に戻せます。", page.title))) return;
              void run(async () => {
                await Api.archivePage(page.id);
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

function MembersTab({ page, isDm, members, everyone }: { page: Page; isDm: boolean; members: string[]; everyone: boolean }) {
  const { me, userById, online } = useApp();
  const qc = useQueryClient();
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const canInvite = !isDm && !everyone && (page.access === "edit" || page.access === "full") && !page.archivedAt;
  const canRemove = !isDm && !everyone && (me.role === "admin" || page.createdBy === me.id) && !page.archivedAt;
  const sorted = useMemo(() => [...members].sort((a, b) => Number(online.has(b)) - Number(online.has(a)) || (userById(a)?.name ?? "").localeCompare(userById(b)?.name ?? "")), [members, online, userById]);

  const invite = async () => {
    setBusy(true);
    try {
      const r = await ChatApi.addMembers(page.id, [...adding]);
      await refresh(qc, page.id);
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
                  {u === page.createdBy && !isDm && <span className="ml-1.5 text-[11px] rounded bg-soft border border-c px-1 py-px text-soft">{t("作成者")}</span>}
                </div>
                <div className="text-[12px] text-faint truncate">{user?.email}</div>
              </div>
              {canRemove && u !== me.id && (
                <button
                  className="btn btn-ghost p-1.5 text-faint hover:text-red-500 opacity-0 group-hover:opacity-100"
                  title={t("チャンネルから外す")}
                  onClick={() => {
                    if (!confirm(t("{0} をチャンネルから外しますか？", user?.name ?? ""))) return;
                    void ChatApi.removeMember(page.id, u)
                      .then(() => refresh(qc, page.id))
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
              className="btn btn-ghost p-1 text-faint opacity-0 group-hover:opacity-100"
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
    .filter((u) => (includeMe || u.id !== me.id) && !exclude?.has(u.id))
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
                    className="btn btn-primary text-xs opacity-0 group-hover:opacity-100 focus:opacity-100"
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
