import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Ban, LogOut, MonitorSmartphone, MoreHorizontal, RefreshCw, Search, ShieldCheck, Smartphone, Monitor, Tablet, Bot, Unlock } from "lucide-react";
import type { AccessLog, ActiveSession, BlockKind, User } from "../../shared/types";
import { countryFlag, parseUserAgent } from "../../shared/ua";
import { Api } from "../lib/api";
import { formatDateTime, formatNumber, t } from "../lib/i18n";
import { Avatar, MenuButton, Modal, Spinner, toast, type MenuItem } from "../components/ui";

// ---------- 表示用ヘルパー ----------
const fmt = (ts: number) => formatDateTime(ts, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function ago(ts: number | null) {
  if (!ts) return "—";
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t("たった今");
  if (s < 3600) return t("{0}分前", Math.floor(s / 60));
  if (s < 86400) return t("{0}時間前", Math.floor(s / 3600));
  if (s < 86400 * 30) return t("{0}日前", Math.floor(s / 86400));
  return fmt(ts);
}

const EVENT_LABEL: Record<AccessLog["event"], { text: string; cls: string }> = {
  login: { text: t("ログイン"), cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" },
  logout: { text: t("ログアウト"), cls: "bg-gray-100 text-gray-700 dark:bg-white/10 dark:text-gray-300" },
  login_denied: { text: t("未登録"), cls: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300" },
  login_failed: { text: t("失敗::ログイン"), cls: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300" },
  blocked: { text: t("ブロック"), cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  session_revoked: { text: t("強制ログアウト"), cls: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300" },
  block_added: { text: t("ブロック追加"), cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300" },
  block_removed: { text: t("ブロック解除"), cls: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300" },
  guest_invited: { text: t("ゲストの招待"), cls: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300" },
  guest_joined: { text: t("ゲストの参加"), cls: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300" },
  guest_removed: { text: t("ゲストを外す"), cls: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300" },
  invite_revoked: { text: t("招待の取り消し"), cls: "bg-gray-100 text-gray-700 dark:bg-white/10 dark:text-gray-300" },
};

function DeviceIcon({ ua }: { ua: string | null }) {
  const d = parseUserAgent(ua, t).device;
  const Icon = d === "mobile" ? Smartphone : d === "tablet" ? Tablet : d === "bot" ? Bot : Monitor;
  return <Icon size={14} className={clsx("shrink-0", d === "bot" ? "text-red-500" : "text-faint")} />;
}

const place = (r: { country: string | null; city?: string | null; region?: string | null }) =>
  r.country ? `${countryFlag(r.country)} ${[r.city, r.region].filter(Boolean).join(t("・")) || r.country}${r.city || r.region ? t("（{0}）", r.country) : ""}` : "—";

/** IPv4 は /24、IPv6 は /64 の範囲 */
function rangeOf(ip: string) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.split(".").slice(0, 3).join(".") + ".0/24";
  if (ip.includes(":")) {
    const head = ip.split("::")[0].split(":").slice(0, 4);
    while (head.length < 4) head.push("0");
    return head.join(":") + "::/64";
  }
  return ip;
}

const shortDevice = (id: string | null) => (id ? `${id.slice(0, 6)}…` : "—");

// ---------- ブロック追加ダイアログ ----------
interface BlockDraft {
  kind: BlockKind;
  value: string;
  reason?: string;
}

export function BlockDialog({ draft, onClose }: { draft: BlockDraft | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  if (!draft) return null;
  const label = draft.kind === "ip" ? (draft.value.includes("/") ? t("IP の範囲") : t("IP アドレス")) : draft.kind === "device" ? t("端末") : t("国");
  const submit = async () => {
    setBusy(true);
    try {
      const r = await Api.admin.addBlock({ ...draft, reason: reason || draft.reason, hours });
      toast(r.revokedSessions ? t("ブロックしました（{0} 件のログインを切断）", formatNumber(r.revokedSessions)) : t("ブロックしました"));
      await Promise.all(["admin-blocks", "admin-sessions", "admin-logs", "admin-summary"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setReason("");
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={t("{0}をブロック", label)} width={440}>
      <div className="p-4 space-y-3 text-sm">
        <div className="rounded-md bg-soft px-3 py-2 font-mono text-[13px] break-all">
          {draft.kind === "country" ? `${countryFlag(draft.value)} ${draft.value}` : draft.value}
        </div>
        <p className="text-xs text-soft">
          {draft.kind === "device"
            ? t("この端末（ブラウザ）からはログインも閲覧もできなくなります。ログイン中なら切断されます。")
            : draft.kind === "ip"
              ? t("この IP からのアクセスはすべて拒否されます。同じ回線の正規ユーザーも入れなくなる点に注意してください。")
              : t("この国からのアクセスはすべて拒否されます。")}
        </p>
        <input className="input" placeholder={t("理由（任意）例：不審なログイン")} value={reason} onChange={(e) => setReason(e.target.value)} />
        <label className="flex items-center justify-between gap-2">
          <span className="text-soft">{t("期間")}</span>
          <select className="input w-auto" value={hours ?? ""} onChange={(e) => setHours(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t("無期限")}</option>
            <option value="1">{t("1時間")}</option>
            <option value="24">{t("24時間")}</option>
            <option value="168">{t("7日間")}</option>
            <option value="720">{t("30日間")}</option>
          </select>
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn" onClick={onClose}>
            {t("キャンセル")}
          </button>
          <button className="btn btn-primary bg-red-600 border-red-600 hover:bg-red-700" disabled={busy} onClick={submit}>
            <Ban size={14} /> {t("ブロックする")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- 概要 ----------
export function SecuritySummaryCards() {
  const q = useQuery({ queryKey: ["admin-summary"], queryFn: Api.admin.securitySummary, refetchInterval: 60_000 });
  const d = q.data;
  const cards = [
    { label: t("ログイン中の端末"), value: d?.activeSessions, tone: "" },
    { label: t("24時間のログイン"), value: d?.logins24h, tone: "" },
    { label: t("24時間の失敗・未登録"), value: d?.denied24h, tone: d && d.denied24h > 0 ? "text-orange-600 dark:text-orange-400" : "" },
    { label: t("24時間のブロック"), value: d?.blocked24h, tone: d && d.blocked24h > 0 ? "text-red-600 dark:text-red-400" : "" },
    { label: t("有効なブロック"), value: d?.activeBlocks, tone: "" },
  ];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
      {cards.map((c) => (
        <div key={c.label} className="rounded-lg border border-c px-3 py-2">
          <div className="text-[11px] text-faint">{c.label}</div>
          <div className={clsx("text-xl font-semibold tabular-nums", c.tone)}>{c.value ?? "…"}</div>
        </div>
      ))}
    </div>
  );
}

// ---------- 足跡 ----------
const EVENT_FILTERS: [string, string][] = [
  ["", t("すべて")],
  ["problem", t("要確認（失敗・未登録・ブロック）")],
  ["login", t("ログイン")],
  ["logout", t("ログアウト")],
  ["login_denied", t("未登録のログイン")],
  ["blocked", t("ブロックされたアクセス")],
  ["session_revoked", t("強制ログアウト")],
  ["block_added", t("ブロック追加")],
  ["block_removed", t("ブロック解除")],
  ["guest", t("外部ゲスト（招待・参加・外す）")],
];

export function AccessLogPanel({ onBlock }: { onBlock: (d: BlockDraft) => void }) {
  const qc = useQueryClient();
  const [event, setEvent] = useState("");
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [userFilter, setUserFilter] = useState<User | null>(null);
  const logs = useInfiniteQuery({
    queryKey: ["admin-logs", event, applied, userFilter?.id],
    queryFn: ({ pageParam }) => Api.admin.accessLogs({ event, q: applied, userId: userFilter?.id, before: pageParam }),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBefore,
  });
  const rows = useMemo(() => (logs.data?.pages ?? []).flatMap((p) => p.logs), [logs.data]);

  const actions = (l: AccessLog): MenuItem[] => [
    ...(l.ip
      ? [
          { label: t("この IP をブロック（{0}）", l.ip), icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "ip" as const, value: l.ip! }) },
          { label: t("この回線の範囲をブロック（{0}）", rangeOf(l.ip)), icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "ip" as const, value: rangeOf(l.ip!) }) },
        ]
      : []),
    ...(l.deviceId ? [{ label: t("この端末をブロック"), icon: <MonitorSmartphone size={15} />, danger: true, onClick: () => onBlock({ kind: "device" as const, value: l.deviceId! }) }] : []),
    ...(l.country ? [{ label: t("この国（{0}）をブロック", l.country), icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "country" as const, value: l.country! }) }] : []),
    { divider: true, label: "" },
    ...(l.user ? [{ label: t("{0} の足跡だけ表示", l.user.name), icon: <Search size={15} />, onClick: () => setUserFilter(l.user) }] : []),
    ...(l.sessionId && l.event === "login"
      ? [
          {
            label: t("このログインを切断"),
            icon: <LogOut size={15} />,
            onClick: async () => {
              try {
                await Api.admin.revokeSession(l.sessionId!);
                toast(t("切断しました"));
                await qc.invalidateQueries({ queryKey: ["admin-sessions"] });
              } catch (e) {
                toast((e as Error).message, "error");
              }
            },
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto text-[13px]" value={event} onChange={(e) => setEvent(e.target.value)}>
          {EVENT_FILTERS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <form
          className="flex gap-1 flex-1 min-w-[200px]"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(q.trim());
          }}
        >
          <input className="input text-[13px]" placeholder={t("メール・IP・都市・回線・国コードで検索")} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">
            <Search size={14} />
          </button>
        </form>
        {userFilter && (
          <button className="btn text-[13px]" onClick={() => setUserFilter(null)}>
            <Avatar user={userFilter} size={16} /> {userFilter.name} ✕
          </button>
        )}
        <button className="btn btn-ghost" title={t("再読み込み")} onClick={() => logs.refetch()}>
          <RefreshCw size={14} className={logs.isFetching ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="rounded-xl border border-c overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-faint text-xs">
            <tr className="border-b border-c">
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">{t("日時")}</th>
              <th className="text-left font-normal px-3 py-2">{t("ユーザー")}</th>
              <th className="text-left font-normal px-3 py-2">{t("内容")}</th>
              <th className="text-left font-normal px-3 py-2">{t("場所")}</th>
              <th className="text-left font-normal px-3 py-2">{t("IP・回線")}</th>
              <th className="text-left font-normal px-3 py-2">{t("端末")}</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const ev = EVENT_LABEL[l.event];
              const ua = parseUserAgent(l.userAgent, t);
              const warn = (l.flags?.length ?? 0) > 0 || ua.device === "bot";
              return (
                <tr key={l.id} className={clsx("border-b border-c last:border-0 align-top", warn && "bg-red-50/60 dark:bg-red-950/20")}>
                  <td className="px-3 py-2 whitespace-nowrap" title={fmt(l.createdAt)}>
                    {ago(l.createdAt)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2 min-w-[140px]">
                      {l.user ? <Avatar user={l.user} size={20} /> : <span className="h-5 w-5 rounded-full bg-black/10 dark:bg-white/10 shrink-0" />}
                      <div className="min-w-0">
                        <div className="truncate">{l.user?.name ?? <span className="text-faint">—</span>}</div>
                        <div className="text-[11px] text-faint truncate">{l.email ?? l.user?.email ?? ""}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <span className={clsx("inline-block rounded px-1.5 py-0.5 text-[12px] whitespace-nowrap", ev.cls)}>{ev.text}</span>
                    {/* flags はサーバーが返す日本語の値（照合に使うのでそのまま。表示は訳す） */}
                    {(l.flags ?? []).filter((f) => f === "初めての国").map((f) => ( // i18n-ignore
                      <span key={f} className="ml-1 inline-block rounded px-1.5 py-0.5 text-[12px] bg-red-600 text-white whitespace-nowrap">
                        {t("初めての国")}
                      </span>
                    ))}
                    {ua.device === "bot" && <span className="ml-1 inline-block rounded px-1.5 py-0.5 text-[12px] bg-red-600 text-white">{t("プログラム::ボット")}</span>}
                    {l.detail && <div className="text-[11px] text-faint mt-0.5 break-all max-w-[220px]">{l.detail}</div>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{place(l)}</td>
                  <td className="px-3 py-2">
                    <div className="font-mono text-[12px] break-all max-w-[200px]">{l.ip ?? "—"}</div>
                    {l.asOrg && <div className="text-[11px] text-faint truncate max-w-[200px]">{l.asOrg}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      <DeviceIcon ua={l.userAgent} />
                      {ua.label}
                    </div>
                    <div className="text-[11px] text-faint font-mono" title={l.deviceId ?? ""}>
                      {t("端末 {0}", shortDevice(l.deviceId))}
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <MenuButton
                      placement="bottom-end"
                      button={({ onClick }) => (
                        <button className="btn btn-ghost p-1" onClick={onClick}>
                          <MoreHorizontal size={15} />
                        </button>
                      )}
                      items={() => actions(l)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {logs.isLoading && (
          <div className="p-6 flex justify-center">
            <Spinner />
          </div>
        )}
        {!logs.isLoading && rows.length === 0 && <div className="p-6 text-center text-faint text-sm">{t("記録はありません")}</div>}
      </div>
      {logs.hasNextPage && (
        <div className="flex justify-center">
          <button className="btn" disabled={logs.isFetchingNextPage} onClick={() => logs.fetchNextPage()}>
            {logs.isFetchingNextPage ? t("読み込み中…") : t("さらに読み込む")}
          </button>
        </div>
      )}
      <p className="text-[11px] text-faint">{t("足跡は {0} 日間保存されます。場所と回線は Cloudflare が判定したおおよその情報です。", 90)}</p>
    </div>
  );
}

// ---------- 端末（ログイン中のセッション） ----------
export function SessionsPanel({ onBlock }: { onBlock: (d: BlockDraft) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-sessions"], queryFn: Api.admin.sessions, refetchInterval: 60_000 });
  const byUser = useMemo(() => {
    const m = new Map<string, { user: User | null; sessions: ActiveSession[] }>();
    for (const s of q.data ?? []) {
      const k = s.user?.id ?? "?";
      const e = m.get(k) ?? { user: s.user, sessions: [] };
      e.sessions.push(s);
      m.set(k, e);
    }
    return [...m.values()];
  }, [q.data]);
  const refresh = () => Promise.all(["admin-sessions", "admin-summary", "admin-logs"].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  if (q.isLoading) return <Spinner />;
  return (
    <div className="space-y-3">
      {byUser.length === 0 && <div className="text-sm text-faint">{t("ログイン中の端末はありません")}</div>}
      {byUser.map(({ user, sessions }) => {
        const ips = new Set(sessions.map((s) => s.ip).filter(Boolean));
        const countries = new Set(sessions.map((s) => s.country).filter(Boolean));
        return (
          <div key={user?.id ?? "?"} className="rounded-xl border border-c">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-c">
              <Avatar user={user} size={22} />
              <div className="min-w-0 flex-1">
                <span className="font-medium">{user?.name ?? t("不明なユーザー")}</span>
                <span className="text-xs text-faint ml-2">{user?.email}</span>
                <span className="text-xs text-soft ml-2">
                  {t("{0} 台", formatNumber(sessions.length))}
                  {countries.size > 1 && <span className="ml-1 text-red-600 dark:text-red-400">{t("・{0}か国から", countries.size)}</span>}
                  {ips.size > 3 && <span className="ml-1 text-orange-600 dark:text-orange-400">{t("・IP {0}種類", formatNumber(ips.size))}</span>}
                </span>
              </div>
              {user && sessions.some((s) => !s.current) && (
                <button
                  className="btn text-xs"
                  onClick={async () => {
                    if (!confirm(t("{0} をすべての端末からログアウトさせますか？", user.name))) return;
                    try {
                      const r = await Api.admin.logoutAll(user.id);
                      toast(t("{0} 台の端末をログアウトさせました", formatNumber(r.count)));
                      await refresh();
                    } catch (e) {
                      toast((e as Error).message, "error");
                    }
                  }}
                >
                  <LogOut size={13} /> {t("すべてログアウト")}
                </button>
              )}
            </div>
            {sessions.map((s) => {
              const ua = parseUserAgent(s.userAgent, t);
              return (
                <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 border-b border-c last:border-0 text-[13px]">
                  <span className="flex items-center gap-1.5 min-w-[160px]">
                    <DeviceIcon ua={s.userAgent} />
                    {ua.label}
                    {s.current && <span className="text-[11px] rounded bg-[var(--accent)] text-white px-1.5">{t("この端末")}</span>}
                  </span>
                  <span className="min-w-[150px]">{place(s)}</span>
                  <span className="font-mono text-[12px] min-w-[120px] break-all">{s.ip ?? "—"}</span>
                  <span className="text-soft">{t("最終アクセス {0}", ago(s.lastSeenAt ?? s.createdAt))}</span>
                  <span className="text-faint text-xs">{t("ログイン {0}", fmt(s.createdAt))}</span>
                  <span className="flex-1" />
                  {!s.current && (
                    <span className="flex gap-1">
                      <button
                        className="btn btn-ghost text-xs"
                        onClick={async () => {
                          try {
                            await Api.admin.revokeSession(s.id);
                            toast(t("ログアウトさせました"));
                            await refresh();
                          } catch (e) {
                            toast((e as Error).message, "error");
                          }
                        }}
                      >
                        <LogOut size={13} /> {t("ログアウトさせる")}
                      </button>
                      {s.deviceId && (
                        <button className="btn btn-ghost text-xs text-red-600 dark:text-red-400" onClick={() => onBlock({ kind: "device", value: s.deviceId! })}>
                          <Ban size={13} /> {t("端末をブロック")}
                        </button>
                      )}
                      {s.ip && (
                        <button className="btn btn-ghost text-xs text-red-600 dark:text-red-400" onClick={() => onBlock({ kind: "ip", value: s.ip! })}>
                          <Ban size={13} /> {t("IP をブロック")}
                        </button>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// ---------- ブロック一覧 ----------
export function BlocksPanel({ onBlock }: { onBlock: (d: BlockDraft) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-blocks"], queryFn: Api.admin.blocks });
  const [kind, setKind] = useState<BlockKind>("ip");
  const [value, setValue] = useState("");
  const kindLabel: Record<BlockKind, string> = { ip: t("IP・範囲"), device: t("端末"), country: t("国") };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-c p-3 space-y-2">
        <div className="text-sm font-medium flex items-center gap-1.5">
          <Ban size={15} /> {t("手動でブロックを追加")}
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
            <option value="ip">{t("IP アドレス・範囲")}</option>
            <option value="country">{t("国")}</option>
            <option value="device">{t("端末 ID")}</option>
          </select>
          <input
            className="input flex-1 min-w-[200px] font-mono text-[13px]"
            placeholder={kind === "ip" ? t("203.0.113.5 または 203.0.113.0/24") : kind === "country" ? t("国コード（例: CN, RU, US）") : t("端末 ID（足跡の画面からブロックするのがおすすめ）")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button
            className="btn"
            disabled={!value.trim()}
            onClick={() => {
              onBlock({ kind, value: value.trim() });
              setValue("");
            }}
          >
            {t("ブロック…")}
          </button>
        </div>
      </div>
      <div className="rounded-xl border border-c overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-faint text-xs">
            <tr className="border-b border-c">
              <th className="text-left font-normal px-3 py-2">{t("種類")}</th>
              <th className="text-left font-normal px-3 py-2">{t("対象")}</th>
              <th className="text-left font-normal px-3 py-2">{t("理由")}</th>
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">{t("期限::ブロック")}</th>
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">{t("直近7日の遮断")}</th>
              <th className="text-left font-normal px-3 py-2">{t("追加::ブロック")}</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((b) => {
              const expired = b.expiresAt != null && b.expiresAt < Date.now();
              return (
                <tr key={b.id} className={clsx("border-b border-c last:border-0", expired && "opacity-50")}>
                  <td className="px-3 py-2 whitespace-nowrap">{kindLabel[b.kind]}</td>
                  <td className="px-3 py-2 font-mono text-[12px] break-all">{b.kind === "country" ? `${countryFlag(b.value)} ${b.value}` : b.kind === "device" ? shortDevice(b.value) : b.value}</td>
                  <td className="px-3 py-2">{b.reason || <span className="text-faint">—</span>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{b.expiresAt ? (expired ? t("期限切れ::ブロック") : t("{0} まで", fmt(b.expiresAt))) : t("無期限")}</td>
                  <td className="px-3 py-2 tabular-nums">{t("{0} 回", formatNumber(b.hits ?? 0))}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs text-soft">
                    {t("{0}・{1}", b.createdBy?.name ?? "—", ago(b.createdAt))}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <button
                      className="btn text-xs"
                      onClick={async () => {
                        if (!confirm(t("このブロックを解除しますか？"))) return;
                        try {
                          await Api.admin.removeBlock(b.id);
                          toast(t("解除しました"));
                          await Promise.all(["admin-blocks", "admin-summary", "admin-logs"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
                        } catch (e) {
                          toast((e as Error).message, "error");
                        }
                      }}
                    >
                      <Unlock size={13} /> {t("解除")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!q.isLoading && (q.data ?? []).length === 0 && (
          <div className="p-6 text-center text-faint text-sm flex items-center justify-center gap-2">
            <ShieldCheck size={16} /> {t("ブロックはありません")}
          </div>
        )}
      </div>
      <p className="text-[11px] text-faint">
        {t("自分が今使っている IP・端末・国はブロックできません（締め出し防止）。万一管理者が入れなくなった場合は、ターミナルで")}{" "}
        <code>npx wrangler d1 execute DB --remote --command "DELETE FROM blocks"</code> {t("を実行するとすべて解除できます。")}
      </p>
    </div>
  );
}
