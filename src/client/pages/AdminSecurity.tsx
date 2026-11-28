import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Ban, LogOut, MonitorSmartphone, MoreHorizontal, RefreshCw, Search, ShieldCheck, Smartphone, Monitor, Tablet, Bot, Unlock } from "lucide-react";
import type { AccessLog, ActiveSession, BlockKind, User } from "../../shared/types";
import { countryFlag, parseUserAgent } from "../../shared/ua";
import { Api } from "../lib/api";
import { Avatar, MenuButton, Modal, Spinner, toast, type MenuItem } from "../components/ui";

// ---------- 表示用ヘルパー ----------
const fmt = (t: number) => new Date(t).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function ago(t: number | null) {
  if (!t) return "—";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "たった今";
  if (s < 3600) return `${Math.floor(s / 60)}分前`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}日前`;
  return fmt(t);
}

const EVENT_LABEL: Record<AccessLog["event"], { text: string; cls: string }> = {
  login: { text: "ログイン", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" },
  logout: { text: "ログアウト", cls: "bg-gray-100 text-gray-700 dark:bg-white/10 dark:text-gray-300" },
  login_denied: { text: "未登録", cls: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300" },
  login_failed: { text: "失敗", cls: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300" },
  blocked: { text: "ブロック", cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  session_revoked: { text: "強制ログアウト", cls: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300" },
  block_added: { text: "ブロック追加", cls: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300" },
  block_removed: { text: "ブロック解除", cls: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300" },
};

function DeviceIcon({ ua }: { ua: string | null }) {
  const d = parseUserAgent(ua).device;
  const Icon = d === "mobile" ? Smartphone : d === "tablet" ? Tablet : d === "bot" ? Bot : Monitor;
  return <Icon size={14} className={clsx("shrink-0", d === "bot" ? "text-red-500" : "text-faint")} />;
}

const place = (r: { country: string | null; city?: string | null; region?: string | null }) =>
  r.country ? `${countryFlag(r.country)} ${[r.city, r.region].filter(Boolean).join("・") || r.country}${r.city || r.region ? `（${r.country}）` : ""}` : "—";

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
  const label = draft.kind === "ip" ? (draft.value.includes("/") ? "IP の範囲" : "IP アドレス") : draft.kind === "device" ? "端末" : "国";
  const submit = async () => {
    setBusy(true);
    try {
      const r = await Api.admin.addBlock({ ...draft, reason: reason || draft.reason, hours });
      toast(`ブロックしました${r.revokedSessions ? `（${r.revokedSessions} 件のログインを切断）` : ""}`);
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
    <Modal open onClose={onClose} title={`${label}をブロック`} width={440}>
      <div className="p-4 space-y-3 text-sm">
        <div className="rounded-md bg-soft px-3 py-2 font-mono text-[13px] break-all">
          {draft.kind === "country" ? `${countryFlag(draft.value)} ${draft.value}` : draft.value}
        </div>
        <p className="text-xs text-soft">
          {draft.kind === "device"
            ? "この端末（ブラウザ）からはログインも閲覧もできなくなります。ログイン中なら切断されます。"
            : draft.kind === "ip"
              ? "この IP からのアクセスはすべて拒否されます。同じ回線の正規ユーザーも入れなくなる点に注意してください。"
              : "この国からのアクセスはすべて拒否されます。"}
        </p>
        <input className="input" placeholder="理由（任意）例：不審なログイン" value={reason} onChange={(e) => setReason(e.target.value)} />
        <label className="flex items-center justify-between gap-2">
          <span className="text-soft">期間</span>
          <select className="input w-auto" value={hours ?? ""} onChange={(e) => setHours(e.target.value ? Number(e.target.value) : null)}>
            <option value="">無期限</option>
            <option value="1">1時間</option>
            <option value="24">24時間</option>
            <option value="168">7日間</option>
            <option value="720">30日間</option>
          </select>
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button className="btn btn-primary bg-red-600 border-red-600 hover:bg-red-700" disabled={busy} onClick={submit}>
            <Ban size={14} /> ブロックする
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
    { label: "ログイン中の端末", value: d?.activeSessions, tone: "" },
    { label: "24時間のログイン", value: d?.logins24h, tone: "" },
    { label: "24時間の失敗・未登録", value: d?.denied24h, tone: d && d.denied24h > 0 ? "text-orange-600 dark:text-orange-400" : "" },
    { label: "24時間のブロック", value: d?.blocked24h, tone: d && d.blocked24h > 0 ? "text-red-600 dark:text-red-400" : "" },
    { label: "有効なブロック", value: d?.activeBlocks, tone: "" },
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
  ["", "すべて"],
  ["problem", "要確認（失敗・未登録・ブロック）"],
  ["login", "ログイン"],
  ["logout", "ログアウト"],
  ["login_denied", "未登録のログイン"],
  ["blocked", "ブロックされたアクセス"],
  ["session_revoked", "強制ログアウト"],
  ["block_added", "ブロック追加"],
  ["block_removed", "ブロック解除"],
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
          { label: `この IP をブロック（${l.ip}）`, icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "ip" as const, value: l.ip! }) },
          { label: `この回線の範囲をブロック（${rangeOf(l.ip)}）`, icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "ip" as const, value: rangeOf(l.ip!) }) },
        ]
      : []),
    ...(l.deviceId ? [{ label: "この端末をブロック", icon: <MonitorSmartphone size={15} />, danger: true, onClick: () => onBlock({ kind: "device" as const, value: l.deviceId! }) }] : []),
    ...(l.country ? [{ label: `この国（${l.country}）をブロック`, icon: <Ban size={15} />, danger: true, onClick: () => onBlock({ kind: "country" as const, value: l.country! }) }] : []),
    { divider: true, label: "" },
    ...(l.user ? [{ label: `${l.user.name} の足跡だけ表示`, icon: <Search size={15} />, onClick: () => setUserFilter(l.user) }] : []),
    ...(l.sessionId && l.event === "login"
      ? [
          {
            label: "このログインを切断",
            icon: <LogOut size={15} />,
            onClick: async () => {
              try {
                await Api.admin.revokeSession(l.sessionId!);
                toast("切断しました");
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
          {EVENT_FILTERS.map(([v, t]) => (
            <option key={v} value={v}>
              {t}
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
          <input className="input text-[13px]" placeholder="メール・IP・都市・回線・国コードで検索" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn">
            <Search size={14} />
          </button>
        </form>
        {userFilter && (
          <button className="btn text-[13px]" onClick={() => setUserFilter(null)}>
            <Avatar user={userFilter} size={16} /> {userFilter.name} ✕
          </button>
        )}
        <button className="btn btn-ghost" title="再読み込み" onClick={() => logs.refetch()}>
          <RefreshCw size={14} className={logs.isFetching ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="rounded-xl border border-c overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-faint text-xs">
            <tr className="border-b border-c">
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">日時</th>
              <th className="text-left font-normal px-3 py-2">ユーザー</th>
              <th className="text-left font-normal px-3 py-2">内容</th>
              <th className="text-left font-normal px-3 py-2">場所</th>
              <th className="text-left font-normal px-3 py-2">IP・回線</th>
              <th className="text-left font-normal px-3 py-2">端末</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const ev = EVENT_LABEL[l.event];
              const ua = parseUserAgent(l.userAgent);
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
                    {(l.flags ?? []).filter((f) => f === "初めての国").map((f) => (
                      <span key={f} className="ml-1 inline-block rounded px-1.5 py-0.5 text-[12px] bg-red-600 text-white whitespace-nowrap">
                        {f}
                      </span>
                    ))}
                    {ua.device === "bot" && <span className="ml-1 inline-block rounded px-1.5 py-0.5 text-[12px] bg-red-600 text-white">プログラム</span>}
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
                      端末 {shortDevice(l.deviceId)}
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
        {!logs.isLoading && rows.length === 0 && <div className="p-6 text-center text-faint text-sm">記録はありません</div>}
      </div>
      {logs.hasNextPage && (
        <div className="flex justify-center">
          <button className="btn" disabled={logs.isFetchingNextPage} onClick={() => logs.fetchNextPage()}>
            {logs.isFetchingNextPage ? "読み込み中…" : "さらに読み込む"}
          </button>
        </div>
      )}
      <p className="text-[11px] text-faint">足跡は {90} 日間保存されます。場所と回線は Cloudflare が判定したおおよその情報です。</p>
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
      {byUser.length === 0 && <div className="text-sm text-faint">ログイン中の端末はありません</div>}
      {byUser.map(({ user, sessions }) => {
        const ips = new Set(sessions.map((s) => s.ip).filter(Boolean));
        const countries = new Set(sessions.map((s) => s.country).filter(Boolean));
        return (
          <div key={user?.id ?? "?"} className="rounded-xl border border-c">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-c">
              <Avatar user={user} size={22} />
              <div className="min-w-0 flex-1">
                <span className="font-medium">{user?.name ?? "不明なユーザー"}</span>
                <span className="text-xs text-faint ml-2">{user?.email}</span>
                <span className="text-xs text-soft ml-2">
                  {sessions.length} 台
                  {countries.size > 1 && <span className="ml-1 text-red-600 dark:text-red-400">・{countries.size}か国から</span>}
                  {ips.size > 3 && <span className="ml-1 text-orange-600 dark:text-orange-400">・IP {ips.size}種類</span>}
                </span>
              </div>
              {user && sessions.some((s) => !s.current) && (
                <button
                  className="btn text-xs"
                  onClick={async () => {
                    if (!confirm(`${user.name} をすべての端末からログアウトさせますか？`)) return;
                    try {
                      const r = await Api.admin.logoutAll(user.id);
                      toast(`${r.count} 台の端末をログアウトさせました`);
                      await refresh();
                    } catch (e) {
                      toast((e as Error).message, "error");
                    }
                  }}
                >
                  <LogOut size={13} /> すべてログアウト
                </button>
              )}
            </div>
            {sessions.map((s) => {
              const ua = parseUserAgent(s.userAgent);
              return (
                <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 border-b border-c last:border-0 text-[13px]">
                  <span className="flex items-center gap-1.5 min-w-[160px]">
                    <DeviceIcon ua={s.userAgent} />
                    {ua.label}
                    {s.current && <span className="text-[11px] rounded bg-[var(--accent)] text-white px-1.5">この端末</span>}
                  </span>
                  <span className="min-w-[150px]">{place(s)}</span>
                  <span className="font-mono text-[12px] min-w-[120px] break-all">{s.ip ?? "—"}</span>
                  <span className="text-soft">最終アクセス {ago(s.lastSeenAt ?? s.createdAt)}</span>
                  <span className="text-faint text-xs">ログイン {fmt(s.createdAt)}</span>
                  <span className="flex-1" />
                  {!s.current && (
                    <span className="flex gap-1">
                      <button
                        className="btn btn-ghost text-xs"
                        onClick={async () => {
                          try {
                            await Api.admin.revokeSession(s.id);
                            toast("ログアウトさせました");
                            await refresh();
                          } catch (e) {
                            toast((e as Error).message, "error");
                          }
                        }}
                      >
                        <LogOut size={13} /> ログアウトさせる
                      </button>
                      {s.deviceId && (
                        <button className="btn btn-ghost text-xs text-red-600 dark:text-red-400" onClick={() => onBlock({ kind: "device", value: s.deviceId! })}>
                          <Ban size={13} /> 端末をブロック
                        </button>
                      )}
                      {s.ip && (
                        <button className="btn btn-ghost text-xs text-red-600 dark:text-red-400" onClick={() => onBlock({ kind: "ip", value: s.ip! })}>
                          <Ban size={13} /> IP をブロック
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
  const kindLabel: Record<BlockKind, string> = { ip: "IP・範囲", device: "端末", country: "国" };
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-c p-3 space-y-2">
        <div className="text-sm font-medium flex items-center gap-1.5">
          <Ban size={15} /> 手動でブロックを追加
        </div>
        <div className="flex flex-wrap gap-2">
          <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
            <option value="ip">IP アドレス・範囲</option>
            <option value="country">国</option>
            <option value="device">端末 ID</option>
          </select>
          <input
            className="input flex-1 min-w-[200px] font-mono text-[13px]"
            placeholder={kind === "ip" ? "203.0.113.5 または 203.0.113.0/24" : kind === "country" ? "国コード（例: CN, RU, US）" : "端末 ID（足跡の画面からブロックするのがおすすめ）"}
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
            ブロック…
          </button>
        </div>
      </div>
      <div className="rounded-xl border border-c overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-faint text-xs">
            <tr className="border-b border-c">
              <th className="text-left font-normal px-3 py-2">種類</th>
              <th className="text-left font-normal px-3 py-2">対象</th>
              <th className="text-left font-normal px-3 py-2">理由</th>
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">期限</th>
              <th className="text-left font-normal px-3 py-2 whitespace-nowrap">直近7日の遮断</th>
              <th className="text-left font-normal px-3 py-2">追加</th>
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
                  <td className="px-3 py-2 whitespace-nowrap">{b.expiresAt ? (expired ? "期限切れ" : `${fmt(b.expiresAt)} まで`) : "無期限"}</td>
                  <td className="px-3 py-2 tabular-nums">{b.hits ?? 0} 回</td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs text-soft">
                    {b.createdBy?.name ?? "—"}・{ago(b.createdAt)}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <button
                      className="btn text-xs"
                      onClick={async () => {
                        if (!confirm("このブロックを解除しますか？")) return;
                        try {
                          await Api.admin.removeBlock(b.id);
                          toast("解除しました");
                          await Promise.all(["admin-blocks", "admin-summary", "admin-logs"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
                        } catch (e) {
                          toast((e as Error).message, "error");
                        }
                      }}
                    >
                      <Unlock size={13} /> 解除
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!q.isLoading && (q.data ?? []).length === 0 && (
          <div className="p-6 text-center text-faint text-sm flex items-center justify-center gap-2">
            <ShieldCheck size={16} /> ブロックはありません
          </div>
        )}
      </div>
      <p className="text-[11px] text-faint">
        自分が今使っている IP・端末・国はブロックできません（締め出し防止）。万一管理者が入れなくなった場合は、ターミナルで{" "}
        <code>npx wrangler d1 execute DB --remote --command "DELETE FROM blocks"</code> を実行するとすべて解除できます。
      </p>
    </div>
  );
}
