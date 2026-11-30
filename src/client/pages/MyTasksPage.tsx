import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CalendarDays, Check, ChevronDown, ChevronRight, ListChecks, Menu as MenuIcon, SquareArrowOutUpRight } from "lucide-react";
import { api, Api } from "../lib/api";
import { useApp } from "../lib/app";
import { collator, formatDate, t, timeZone, weekdayShort } from "../lib/i18n";
import { Popover, Spinner, Toggle, toast } from "../components/ui";
import { OptionTag } from "../database/PropertyValue";
import { MiniCalendar } from "../database/MiniCalendar";
import { readLocal, writeLocal } from "../database/hooks";
import { setPeekOrder } from "../database/peek";
import { addDaysKey, BUCKETS, bucketOf, diffDaysKey, formatKey, keyOfDateValue, todayKey, keyToLocal, localKey, weekdayOfKey, weekOf, type Bucket } from "../database/timeline/days";

// ---------- API（GET /api/tasks/mine） ----------
interface StatusChoice {
  id: string;
  name: string;
  color: string;
  group: "todo" | "in_progress" | "done";
}
interface MyTask {
  id: string;
  title: string;
  icon: string | null;
  database: { id: string; title: string; icon: string | null };
  due: string | null;
  dueTime: string | null;
  date: { propId: string; propName: string; start: string | null; end: string | null } | null;
  status: {
    propId: string;
    propName: string;
    optionId: string | null;
    name: string | null;
    color: string | null;
    group: "todo" | "in_progress" | "done" | null;
    doneOption: StatusChoice | null;
    todoOption: StatusChoice | null;
  } | null;
  checkbox: { propId: string; propName: string; checked: boolean } | null;
  done: boolean;
  roles: string[];
  updatedAt: number;
}
interface MyTasksResponse {
  today: string;
  tasks: MyTask[];
  doneTruncated: boolean;
}

/** ハブが database-any を無効化するので、どこかの DB が変わると自動で取り直す */
const KEY = ["database-any", "my-tasks"] as const;
const JST_OFFSET_ISO = "+09:00";

/** 期限の日付だけを key に変える（時刻つきなら日本時間の時刻を保つ） */
function withKey(orig: string | null | undefined, key: string): string {
  if (!orig || /^\d{4}-\d{2}-\d{2}$/.test(orig)) return key;
  const t = Date.parse(orig);
  if (Number.isNaN(t)) return key;
  const hm = new Date(t + 9 * 3600e3).toISOString().slice(11, 19);
  return new Date(Date.parse(`${key}T${hm}${JST_OFFSET_ISO}`)).toISOString();
}

/** 新しい期限 → 日付プロパティの値（期間なら終了日を動かす） */
function nextDateValue(t: MyTask, key: string | null): { start: string; end: string | null } | null {
  if (!key) return null;
  const cur = t.date;
  if (cur?.start && cur.end) {
    const startKey = keyOfDateValue(cur.start);
    if (startKey && key >= startKey) return { start: cur.start, end: withKey(cur.end, key) };
    return { start: withKey(cur.start, key), end: null };
  }
  return { start: withKey(cur?.start, key), end: null };
}

const byDue = (a: MyTask, b: MyTask) =>
  (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") ||
  (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99") ||
  collator.compare(a.title, b.title) ||
  a.id.localeCompare(b.id);

function useNow(ms = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export default function MyTasksPage() {
  const { sidebarOpen, setSidebarOpen, setViewingPage } = useApp();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<MyTasksResponse>(`/api/tasks/mine?tz=${encodeURIComponent(timeZone)}`) });
  const now = useNow();
  const today = todayKey(now);
  const week = weekOf(today);

  const [showDone, setShowDone] = useState(() => readLocal("kumo-mytasks-done") === "1");
  const [dbFilter, setDbFilter] = useState(() => readLocal("kumo-mytasks-db") ?? "");
  const [folded, setFolded] = useState<Set<string>>(() => new Set((readLocal("kumo-mytasks-folded") ?? "").split(",").filter(Boolean)));
  /** このページで完了にしたもの（完了を隠していても、取り消せるようにしばらく残す） */
  const [justDone, setJustDone] = useState<Set<string>>(() => new Set());
  const prevStatus = useRef(new Map<string, StatusChoice | null>());
  const sectionRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    document.title = `${t("マイタスク")} - Kumo`;
    setViewingPage(null);
  }, [setViewingPage]);

  const all = q.data?.tasks ?? [];
  const databases = useMemo(() => {
    const m = new Map<string, { id: string; title: string; icon: string | null; open: number }>();
    for (const t of all) {
      const d = m.get(t.database.id) ?? { ...t.database, open: 0 };
      if (!t.done) d.open++;
      m.set(t.database.id, d);
    }
    return [...m.values()].sort((a, b) => b.open - a.open || collator.compare(a.title, b.title));
  }, [all]);
  const filterOk = !dbFilter || databases.some((d) => d.id === dbFilter);
  const tasks = filterOk && dbFilter ? all.filter((t) => t.database.id === dbFilter) : all;
  // 完了にした直後のものも元の位置に残るよう、期限順に並べ直す（サーバーは完了を末尾に返す）
  const open = tasks.filter((t) => !t.done || justDone.has(t.id)).sort(byDue);
  const doneList = tasks.filter((t) => t.done && !justDone.has(t.id));
  const buckets = BUCKETS.map((b) => ({ ...b, items: open.filter((t) => bucketOf(t.due, today) === b.key) }));

  // 今週の予定（月〜日）
  const summary = useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => {
      const key = addDaysKey(week.start, i);
      const list = tasks.filter((t) => t.due === key);
      return { key, open: list.filter((t) => !t.done).length, done: list.filter((t) => t.done).length };
    });
    const total = days.reduce((s, d) => s + d.open + d.done, 0);
    const done = days.reduce((s, d) => s + d.done, 0);
    const overdue = tasks.filter((t) => !t.done && t.due && t.due < today).length;
    const rest = tasks.filter((t) => !t.done && t.due && t.due >= today && t.due <= week.end).length;
    return { days, total, done, overdue, rest };
  }, [tasks, week.start, week.end, today]);

  const patchCache = (id: string, fn: (t: MyTask) => MyTask) =>
    qc.setQueryData<MyTasksResponse>(KEY, (d) => (d ? { ...d, tasks: d.tasks.map((t) => (t.id === id ? fn(t) : t)) } : d));

  const save = async (id: string, properties: Record<string, unknown>) => {
    await qc.cancelQueries({ queryKey: KEY });
    try {
      await Api.updatePage(id, { properties });
    } catch (e) {
      toast(t("保存できませんでした: {0}", e instanceof Error ? e.message : String(e)), "error");
    } finally {
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const toggleDone = (task: MyTask) => {
    const toDone = !task.done;
    const properties: Record<string, unknown> = {};
    let nextStatus: StatusChoice | null | undefined;
    if (task.status) {
      if (toDone) {
        nextStatus = task.status.doneOption;
        prevStatus.current.set(task.id, task.status.optionId ? { id: task.status.optionId, name: task.status.name ?? "", color: task.status.color ?? "default", group: task.status.group ?? "todo" } : null);
      } else {
        // このページで完了にしたものは元のステータスに戻す
        const had = prevStatus.current.has(task.id);
        const prev = prevStatus.current.get(task.id) ?? null;
        nextStatus = had && prev?.group !== "done" ? prev : task.status.todoOption;
      }
      if (nextStatus) properties[task.status.propId] = nextStatus.id;
      else if (!toDone) properties[task.status.propId] = null;
    }
    const statusChanged = !!task.status && task.status.propId in properties;
    if (task.checkbox) properties[task.checkbox.propId] = toDone ? true : null;
    if (!Object.keys(properties).length || (toDone && task.status && !task.status.doneOption && !task.checkbox)) {
      toast(t("このデータベースには「完了」にできるステータスがありません"), "error");
      return;
    }
    setJustDone((s) => {
      const n = new Set(s);
      if (toDone) n.add(task.id);
      else n.delete(task.id);
      return n;
    });
    patchCache(task.id, (x) => ({
      ...x,
      done: toDone,
      checkbox: x.checkbox ? { ...x.checkbox, checked: toDone } : null,
      status:
        x.status && statusChanged
          ? { ...x.status, optionId: nextStatus?.id ?? null, name: nextStatus?.name ?? null, color: nextStatus?.color ?? null, group: nextStatus?.group ?? null }
          : x.status,
    }));
    void save(task.id, properties);
  };

  const setDue = (t: MyTask, key: string | null) => {
    if (!t.date) return;
    const value = nextDateValue(t, key);
    patchCache(t.id, (x) => ({ ...x, due: key, dueTime: key ? x.dueTime : null, date: x.date ? { ...x.date, start: value?.start ?? null, end: value?.end ?? null } : null }));
    void save(t.id, { [t.date.propId]: value });
  };

  const toggleFold = (k: string) => {
    const n = new Set(folded);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setFolded(n);
    writeLocal("kumo-mytasks-folded", n.size ? [...n].join(",") : null);
  };
  const jumpTo = (b: Bucket) => {
    const el = sectionRefs.current.get(b);
    if (folded.has(b)) toggleFold(b);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="flex-1 overflow-y-auto scrollbar-thin">
      {!sidebarOpen && (
        <button type="button" className="btn btn-ghost p-1.5 m-2" aria-label={t("サイドバーを開く")} onClick={() => setSidebarOpen(true)}>
          <MenuIcon size={18} />
        </button>
      )}
      <div className="max-w-[860px] mx-auto px-4 sm:px-8 pt-8 sm:pt-14 pb-24">
        <h1 className="text-[28px] sm:text-[32px] font-bold flex items-center gap-2.5">
          <ListChecks size={28} className="text-soft" strokeWidth={1.8} />
          {t("マイタスク")}
        </h1>
        <p className="text-sm text-soft mt-1">{t("データベースの「人」プロパティにあなたが入っている項目です。")}</p>

        {q.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-faint py-16 justify-center">
            <Spinner /> {t("読み込み中…")}
          </div>
        ) : q.isError ? (
          <div className="py-12 text-center text-sm text-soft">
            {t("タスクを読み込めませんでした")}
            <div className="mt-3">
              <button type="button" className="btn text-[13px]" onClick={() => void q.refetch()}>
                {t("再読み込み")}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 今週の予定 */}
            <section className="mt-6 rounded-xl border border-c p-3 sm:p-4">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[14px] font-semibold">{t("今週の予定")}</h2>
                <span className="text-[12px] text-faint">
                  {t("{0}〜{1}", formatKey(week.start, today), formatKey(week.end, today))}
                </span>
                <span className="flex-1" />
                {summary.total > 0 && (
                  <span className="flex items-center gap-2 text-[12px] text-soft">
                    {t("完了")} <b className="tabular-nums font-semibold text-[var(--fg)]">{summary.done}</b> / {summary.total}
                    <span className="w-20 h-1.5 rounded-full bg-[var(--bg-hover)] overflow-hidden">
                      <span className="block h-full rounded-full bg-green-500/80" style={{ width: `${(summary.done / summary.total) * 100}%` }} />
                    </span>
                  </span>
                )}
              </div>
              <div className="mt-3 flex flex-col sm:flex-row gap-2">
                <div className="flex gap-2 shrink-0">
                  <StatTile label={t("期限切れ")} value={summary.overdue} tone={summary.overdue ? "red" : "muted"} onClick={() => jumpTo("overdue")} />
                  <StatTile label={t("今週の残り")} value={summary.rest} tone="accent" onClick={() => jumpTo(buckets[1].items.length ? "today" : buckets[2].items.length ? "tomorrow" : "this_week")} />
                </div>
                <div className="grid grid-cols-7 gap-1 flex-1 min-w-0">
                  {summary.days.map((d) => {
                    const isToday = d.key === today;
                    const past = d.key < today;
                    const b = bucketOf(d.key, today);
                    return (
                      <button
                        type="button"
                        key={d.key}
                        title={t("{0}: 未完了 {1}件・完了 {2}件", formatKey(d.key, today), d.open, d.done)}
                        onClick={() => jumpTo(past ? "overdue" : b)}
                        className={clsx(
                          "rounded-lg py-1.5 flex flex-col items-center justify-center gap-0.5 hover-bg border",
                          isToday ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]" : "border-transparent",
                        )}
                      >
                        <span className={clsx("text-[11px]", isToday ? "text-[var(--accent)] font-semibold" : "text-faint")}>
                          {weekdayShort(weekdayOfKey(d.key))} {Number(d.key.slice(8))}
                        </span>
                        <span
                          className={clsx(
                            "text-[17px] leading-none tabular-nums font-semibold",
                            d.open === 0 ? "text-faint font-normal" : past ? "text-red-600 dark:text-red-400" : "",
                          )}
                        >
                          {d.open}
                        </span>
                        <span className="h-1 flex gap-0.5">
                          {d.done > 0 && <span className="h-1 w-1 rounded-full bg-green-500/80" title={t("完了 {0}件", d.done)} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 絞り込み */}
            <div className="mt-6 flex items-center gap-2 flex-wrap">
              <select
                className="input py-1 px-2 text-[13px] max-w-[60vw]"
                style={{ width: "auto" }}
                value={filterOk ? dbFilter : ""}
                onChange={(e) => {
                  setDbFilter(e.target.value);
                  writeLocal("kumo-mytasks-db", e.target.value || null);
                }}
                aria-label={t("データベースで絞り込む")}
              >
                <option value="">{t("すべてのデータベース")}</option>
                {databases.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.icon ?? "🗂️"} {d.title || t("無題")}{t("（{0}）", d.open)}
                  </option>
                ))}
              </select>
              <span className="flex-1" />
              <label className="flex items-center gap-2 text-[13px] text-soft cursor-pointer">
                {t("完了したタスクを表示")}
                <Toggle
                  checked={showDone}
                  onChange={(v) => {
                    setShowDone(v);
                    writeLocal("kumo-mytasks-done", v ? "1" : null);
                  }}
                />
              </label>
            </div>

            {all.length === 0 ? (
              <div className="py-16 text-center text-sm text-soft">
                <ListChecks size={30} className="mx-auto mb-3 text-faint" strokeWidth={1.5} />
                {t("あなたに割り当てられたタスクはありません")}
                <div className="text-[12px] text-faint mt-1.5">{t("データベースの「人」プロパティにあなたを設定すると、ここに表示されます")}</div>
              </div>
            ) : (
              <div className="mt-3 space-y-5">
                {open.length === 0 && (
                  <div className="py-10 text-center text-sm text-soft">
                    <div className="text-3xl mb-2">🎉</div>
                    {t("未完了のタスクはありません")}
                  </div>
                )}
                {buckets
                  .filter((b) => b.items.length > 0)
                  .map((b) => (
                    <Section
                      key={b.key}
                      id={b.key}
                      label={b.label}
                      count={b.items.filter((t) => !t.done).length}
                      tone={b.key === "overdue" ? "red" : b.key === "today" ? "accent" : undefined}
                      hint={b.key === "this_week" ? t("〜{0}", formatKey(week.end, today)) : undefined}
                      folded={folded.has(b.key)}
                      onFold={() => toggleFold(b.key)}
                      refFn={(el) => (el ? sectionRefs.current.set(b.key, el) : sectionRefs.current.delete(b.key))}
                    >
                      {b.items.map((t) => (
                        <TaskRow key={t.id} task={t} today={today} onToggle={() => toggleDone(t)} onDue={(k) => setDue(t, k)} />
                      ))}
                    </Section>
                  ))}
                {showDone && doneList.length > 0 && (
                  <Section id="done" label={t("完了")} count={doneList.length} folded={folded.has("done")} onFold={() => toggleFold("done")}>
                    {doneList.map((t) => (
                      <TaskRow key={t.id} task={t} today={today} onToggle={() => toggleDone(t)} onDue={(k) => setDue(t, k)} />
                    ))}
                    {q.data?.doneTruncated && <div className="px-2 py-2 text-[12px] text-faint">{t("最近更新された 300 件を表示しています")}</div>}
                  </Section>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function StatTile({ label, value, tone, onClick }: { label: string; value: number; tone: "red" | "accent" | "muted"; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex-1 sm:flex-none sm:min-w-[96px] text-left rounded-lg border border-c px-3 py-2 hover-bg">
      <div className="text-[11.5px] text-soft flex items-center gap-1.5 whitespace-nowrap">
        <span className={clsx("h-2 w-2 rounded-full", tone === "red" ? "bg-red-500" : tone === "accent" ? "bg-[var(--accent)]" : "bg-[var(--fg-faint)]")} />
        {label}
      </div>
      <div className={clsx("text-[22px] font-semibold tabular-nums leading-tight mt-0.5", tone === "red" && value > 0 && "text-red-600 dark:text-red-400")}>
        {value}
        <span className="text-[11px] text-faint font-normal ml-0.5">{t("件")}</span>
      </div>
    </button>
  );
}

function Section({
  id,
  label,
  count,
  tone,
  hint,
  folded,
  onFold,
  refFn,
  children,
}: {
  id: string;
  label: string;
  count: number;
  tone?: "red" | "accent";
  hint?: string;
  folded: boolean;
  onFold: () => void;
  refFn?: (el: HTMLElement | null) => void;
  children: React.ReactNode;
}) {
  return (
    <section ref={refFn} data-section={id} className="scroll-mt-4">
      <button type="button" onClick={onFold} className="flex items-center gap-1.5 w-full text-left h-8 px-1 rounded-md hover-bg">
        {folded ? <ChevronRight size={15} className="text-faint" /> : <ChevronDown size={15} className="text-faint" />}
        <span className={clsx("text-[14px] font-semibold", tone === "red" && "text-red-600 dark:text-red-400", tone === "accent" && "text-[var(--accent)]")}>{label}</span>
        <span className="text-[12px] text-faint tabular-nums">{count}</span>
        {hint && <span className="text-[12px] text-faint">{hint}</span>}
      </button>
      {!folded && <div className="mt-0.5 border-t border-c">{children}</div>}
    </section>
  );
}

function TaskRow({ task, today, onToggle, onDue }: { task: MyTask; today: string; onToggle: () => void; onDue: (key: string | null) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const canDone = !!(task.status?.doneOption || task.checkbox);
  const overdue = !task.done && !!task.due && task.due < today;
  const roles = task.roles.filter((r) => !/担当|assignee/i.test(r));
  const dueLabel = task.due ? formatKey(task.due, today, { relative: true }) : null;
  return (
    <div className="group flex items-start gap-2.5 px-1.5 sm:px-2 py-2 border-b border-c hover:bg-[var(--bg-soft)] dark:hover:bg-white/[0.02]">
      <button
        type="button"
        role="checkbox"
        aria-checked={task.done}
        aria-label={task.done ? t("未完了に戻す") : t("完了にする")}
        title={canDone ? (task.done ? t("未完了に戻す") : t("完了にする")) : t("完了にできるステータスがありません")}
        disabled={!canDone}
        onClick={onToggle}
        className={clsx(
          "mt-[1px] h-[18px] w-[18px] shrink-0 rounded-full inline-flex items-center justify-center transition-colors",
          task.done ? "bg-green-500 text-white" : "border-[1.5px] border-[var(--fg-faint)] hover:border-green-500 hover:text-green-500 text-transparent",
          !canDone && "opacity-40 cursor-not-allowed",
        )}
      >
        <Check size={12} strokeWidth={3} />
      </button>
      <div className="flex-1 min-w-0">
        <Link
          to={{ search: `?peek=${task.id}` }}
          replace={new URLSearchParams(window.location.search).has("peek")}
          data-peek-id={task.id}
          // 画面に出ている順でパネルの「前／次」をたどれるようにする
          onClick={(e) => setPeekOrder([...(e.currentTarget.closest("main")?.querySelectorAll<HTMLElement>("[data-peek-id]") ?? [])].map((el) => el.dataset.peekId!))}
          className={clsx("flex items-center gap-1.5 min-w-0 text-[14.5px] leading-5 hover:underline decoration-[var(--border)] underline-offset-2", task.done && "line-through text-faint")}
        >
          {task.icon && <span className="shrink-0">{task.icon}</span>}
          <span className={clsx("truncate", !task.title && "text-faint")}>{task.title || t("無題")}</span>
        </Link>
        <div className="flex items-center gap-x-2 gap-y-1 flex-wrap mt-1 text-[12px] text-soft">
          <Link to={`/p/${task.database.id}`} className="inline-flex items-center gap-1 min-w-0 max-w-[200px] hover:text-[var(--fg)]" title={task.database.title || t("無題")}>
            <span className="shrink-0 text-[12px]">{task.database.icon ?? "🗂️"}</span>
            <span className="truncate">{task.database.title || t("無題")}</span>
          </Link>
          {task.status?.name && <OptionTag name={task.status.name} color={task.status.color ?? undefined} dot className="text-[12px] leading-[18px]" />}
          {roles.length > 0 && <span className="text-faint">{roles.join(t("・"))}</span>}
        </div>
      </div>
      <button
        type="button"
        disabled={!task.date}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        title={task.date ? t("{0}を変更", task.date.propName) : t("このデータベースには日付プロパティがありません")}
        className={clsx(
          "shrink-0 inline-flex items-center gap-1 h-7 px-2 rounded-md text-[12.5px] tabular-nums whitespace-nowrap",
          task.date ? "hover-bg" : "opacity-50 cursor-default",
          overdue ? "text-red-600 dark:text-red-400 font-medium" : task.due === today && !task.done ? "text-[var(--accent)] font-medium" : "text-soft",
        )}
      >
        <CalendarDays size={13} className="shrink-0 opacity-70" />
        {dueLabel ? (
          <>
            {dueLabel}
            {task.dueTime && <span className="opacity-80">{task.dueTime}</span>}
          </>
        ) : (
          <span className="text-faint">{t("期限なし")}</span>
        )}
      </button>
      <Link
        to={`/p/${task.id}`}
        className="shrink-0 h-7 w-7 inline-flex items-center justify-center rounded-md text-faint hover-bg sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
        aria-label={t("全画面で開く")}
        title={t("全画面で開く")}
      >
        <SquareArrowOutUpRight size={14} />
      </Link>
      {anchor && (
        <Popover anchor={anchor} open onClose={() => setAnchor(null)} placement="bottom-end">
          <DuePicker
            task={task}
            today={today}
            onPick={(k) => {
              setAnchor(null);
              onDue(k);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function DuePicker({ task, today, onPick }: { task: MyTask; today: string; onPick: (key: string | null) => void }) {
  const nextMonday = addDaysKey(weekOf(today).start, 7);
  const friday = addDaysKey(weekOf(today).start, 4);
  const quick: { label: string; key: string }[] = [
    { label: t("今日"), key: today },
    { label: t("明日"), key: addDaysKey(today, 1) },
    ...(diffDaysKey(friday, today) > 1 ? [{ label: t("今週金曜"), key: friday }] : []),
    { label: t("来週月曜"), key: nextMonday },
  ];
  return (
    <div className="p-2 w-[264px]">
      <div className="text-[11px] text-faint px-1 pb-1.5">
        {task.date?.propName ?? t("期限")}
        {task.date?.end ? t("（終了日）") : ""}
      </div>
      <div className="grid grid-cols-2 gap-1 mb-2">
        {quick.map((x) => (
          <button
            type="button"
            key={x.label}
            onClick={() => onPick(x.key)}
            className={clsx("menu-item justify-between py-1 px-2 text-[13px] whitespace-nowrap", task.due === x.key && "text-[var(--accent)]")}
          >
            <span>{x.label}</span>
            <span className="text-[11px] text-faint tabular-nums">
              {formatDate(keyToLocal(x.key), { month: "numeric", day: "numeric" })}
            </span>
          </button>
        ))}
      </div>
      <div className="border-t border-c pt-2">
        <MiniCalendar start={task.due ? keyToLocal(task.due) : null} onPick={(d) => onPick(localKey(d))} />
      </div>
      {task.due && (
        <button type="button" className="menu-item mt-1 text-[13px] text-soft" onClick={() => onPick(null)}>
          {t("期限をクリア")}
        </button>
      )}
    </div>
  );
}
