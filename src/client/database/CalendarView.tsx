import { useMemo, useState } from "react";
import clsx from "clsx";
import { CalendarOff, ChevronLeft, ChevronRight, FileText, Plus } from "lucide-react";
import type { DbProperty, DbRow, DbView } from "../../shared/types";
import { Popover } from "../components/ui";
import { asDate, hasTime, parseDateStr, startOfDay, toISODate, type DateValue } from "./compute";
import { InlineTitle } from "./Card";
import { monthGrid, WEEKDAYS } from "./MiniCalendar";
import { readLocal, useIsNarrow, writeLocal } from "./hooks";
import { useDb, useDbUi } from "./useDatabase";
import { formatDate, t } from "../lib/i18n";

const DAY = 86400e3;
const MAX_CHIPS = 3;

type Mode = "month" | "week";

/** 行の [開始日, 終了日]（その日の0時） */
function rowRange(row: DbRow, prop: DbProperty): [Date, Date] | null {
  if (prop.type === "created_time") {
    const d = startOfDay(new Date(row.createdAt));
    return [d, d];
  }
  if (prop.type === "last_edited_time") {
    const d = startOfDay(new Date(row.updatedAt));
    return [d, d];
  }
  const dv = asDate(row.properties[prop.id]);
  const s = parseDateStr(dv?.start);
  if (!s) return null;
  const e = parseDateStr(dv?.end ?? null);
  const a = startOfDay(s);
  const b = e ? startOfDay(e) : a;
  return b < a ? [a, a] : [a, b];
}

/** 日付を days 日ずらす（時刻は保つ） */
function shift(s: string, days: number): string {
  const d = parseDateStr(s);
  if (!d) return s;
  const n = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
  return hasTime(s) ? n.toISOString() : toISODate(n);
}
const daysBetween = (a: Date, b: Date) => Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / DAY);
/** その週の日曜日 */
const sundayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** "2026年11月1日〜7日" / "2026年10月26日〜11月1日" / "2026年12月27日〜2027年1月2日" */
function weekLabel(start: Date): string {
  const end = addDays(start, 6);
  const head = formatDate(start, { year: "numeric", month: "short", day: "numeric" });
  const tail =
    end.getFullYear() !== start.getFullYear()
      ? formatDate(end, { year: "numeric", month: "short", day: "numeric" })
      : end.getMonth() !== start.getMonth()
        ? formatDate(end, { month: "short", day: "numeric" })
        : formatDate(end, { day: "numeric" });
  return t("{0}〜{1}", head, tail);
}

export function CalendarView({ view, rows }: { view: DbView; rows: DbRow[] }) {
  const db = useDb();
  const ui = useDbUi();
  const narrow = useIsNarrow(640);
  const configured = view.config.calendarBy ? db.compute.propById.get(view.config.calendarBy) : undefined;
  const dp =
    configured && (configured.type === "date" || configured.type === "created_time" || configured.type === "last_edited_time")
      ? configured
      : db.data.properties.find((p) => p.type === "date");
  const editableDates = db.canEdit && dp?.type === "date";
  const modeKey = `kumo-cal-mode:${view.id}`;
  const [mode, setModeState] = useState<Mode>(() => (readLocal(modeKey) === "week" ? "week" : "month"));
  const [month, setMonth] = useState(() => {
    const t = new Date();
    return new Date(t.getFullYear(), t.getMonth(), 1);
  });
  const [weekStart, setWeekStart] = useState(() => sundayOf(new Date()));
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [more, setMore] = useState<{ day: string; anchor: HTMLElement } | null>(null);
  const [noDateAnchor, setNoDateAnchor] = useState<HTMLElement | null>(null);

  const setMode = (m: Mode) => {
    if (m === mode) return;
    if (m === "week") {
      // 表示中の月に今日があれば今日の週、なければその月の最初の週
      const t = new Date();
      setWeekStart(t.getFullYear() === month.getFullYear() && t.getMonth() === month.getMonth() ? sundayOf(t) : sundayOf(month));
    } else {
      const mid = addDays(weekStart, 3);
      setMonth(new Date(mid.getFullYear(), mid.getMonth(), 1));
    }
    setModeState(m);
    writeLocal(modeKey, m === "week" ? "week" : null);
  };

  const days = useMemo(() => {
    if (mode === "week") return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const all = monthGrid(month);
    // 最終週が丸ごと翌月なら省く
    return all.slice(35).every((d) => d.getMonth() !== month.getMonth()) ? all.slice(0, 35) : all;
  }, [mode, month, weekStart]);

  const { byDay, noDate } = useMemo(() => {
    const map = new Map<string, DbRow[]>();
    const none: DbRow[] = [];
    if (!dp) return { byDay: map, noDate: none };
    const first = days[0].getTime();
    const last = days[days.length - 1].getTime();
    for (const r of rows) {
      const range = rowRange(r, dp);
      if (!range) {
        none.push(r);
        continue;
      }
      const [a, b] = range;
      if (b.getTime() < first || a.getTime() > last) continue;
      const from = Math.max(a.getTime(), first);
      const to = Math.min(b.getTime(), last);
      for (let t = new Date(from); t.getTime() <= to; t = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
        const k = toISODate(t);
        map.set(k, [...(map.get(k) ?? []), r]);
      }
    }
    return { byDay: map, noDate: none };
  }, [rows, dp, days]);

  if (!dp) {
    return (
      <div className="py-10 text-center text-sm text-soft space-y-3">
        <CalendarOff size={28} className="mx-auto text-faint" strokeWidth={1.5} />
        <div>{t("カレンダーに表示する日付プロパティがありません")}</div>
        {db.canEdit && (
          <button
            type="button"
            className="btn btn-primary text-[13px]"
            onClick={async () => {
              const p = await db.actions.createProperty({ name: t("日付"), type: "date" });
              if (p) void db.actions.updateView(view.id, { config: { calendarBy: p.id } });
            }}
          >
            {t("日付プロパティを作成")}
          </button>
        )}
      </div>
    );
  }

  const todayKey = toISODate(new Date());

  const createOn = async (day: Date) => {
    if (!editableDates) return;
    const row = await db.actions.createRow({ properties: { [dp.id]: { start: toISODate(day), end: null } satisfies DateValue } });
    if (row) ui.setEditTitleOf(row.id);
  };

  const moveTo = (rowId: string, day: Date) => {
    const row = db.compute.rowById.get(rowId);
    if (!row || !editableDates) return;
    const dv = asDate(row.properties[dp.id]);
    if (!dv) {
      void db.actions.setValue(rowId, dp.id, { start: toISODate(day), end: null });
      return;
    }
    const s = parseDateStr(dv.start);
    if (!s) return;
    const delta = daysBetween(day, s);
    if (delta === 0) return;
    void db.actions.setValue(rowId, dp.id, { start: shift(dv.start, delta), end: dv.end ? shift(dv.end, delta) : null });
  };

  const chip = (r: DbRow, dayKey: string) => {
    const editing = ui.editTitleOf === r.id && db.canEdit;
    const range = rowRange(r, dp);
    const multi = range && range[0].getTime() !== range[1].getTime();
    const isStart = range && toISODate(range[0]) === dayKey;
    const time = dp.type === "date" ? asDate(r.properties[dp.id])?.start : null;
    const showTime = isStart && time && hasTime(time);
    return (
      <div
        key={r.id}
        draggable={editableDates && !editing}
        onDragStart={(e) => {
          setDrag(r.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/x-kumo-row", r.id);
        }}
        onDragEnd={() => {
          setDrag(null);
          setOver(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (!editing && db.canOpenRows) db.openRow(r.id);
        }}
        title={r.title || t("無題")}
        className={clsx(
          "flex items-center gap-1 rounded px-1.5 py-[1px] text-[12px] leading-[18px] border border-c bg-[var(--bg)] dark:bg-[#262626] shadow-[0_1px_1px_rgba(0,0,0,0.04)] min-w-0",
          db.canOpenRows && "cursor-pointer hover:bg-[var(--bg-soft)]",
          multi && "border-l-2 border-l-[var(--accent)]",
          drag === r.id && "opacity-40",
        )}
      >
        {r.icon ? <span className="shrink-0">{r.icon}</span> : <FileText size={11} className="shrink-0 text-faint" />}
        {editing ? (
          <InlineTitle row={r} />
        ) : (
          <span className={clsx("truncate font-medium", !r.title && "text-faint font-normal")}>{r.title || t("無題")}</span>
        )}
        {showTime && !editing && <span className="ml-auto shrink-0 text-faint tabular-nums">{formatDate(parseDateStr(time)!, { hour: "numeric", minute: "2-digit" })}</span>}
      </div>
    );
  };

  /** 日のセル共通のドロップ・クリック */
  const dayHandlers = (d: Date, key: string) => ({
    onClick: (e: React.MouseEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      void createOn(d);
    },
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      if (!drag || !editableDates) return;
      e.preventDefault();
      if (over !== key) setOver(key);
    },
    onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === key ? null : o));
    },
    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      if (drag) moveTo(drag, d);
      setDrag(null);
      setOver(null);
    },
  });

  const step = (dir: 1 | -1) => {
    if (mode === "week") setWeekStart(addDays(weekStart, 7 * dir));
    else setMonth(new Date(month.getFullYear(), month.getMonth() + dir, 1));
  };

  const dayNumber = (d: Date, key: string, dim: boolean) => (
    <span
      className={clsx(
        "text-[12px] tabular-nums h-6 min-w-6 px-1 inline-flex items-center justify-center rounded-full",
        key === todayKey ? "bg-red-500 text-white font-semibold" : dim ? "text-faint" : "text-soft",
      )}
    >
      {d.getDate() === 1 ? formatDate(d, { month: "short", day: "numeric" }) : d.getDate()}
    </span>
  );

  return (
    <div className="pt-2">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <div className={clsx("text-[15px] font-semibold", mode === "week" ? "min-w-[150px]" : "min-w-[110px]")}>
          {mode === "week" ? weekLabel(weekStart) : formatDate(month, { year: "numeric", month: "long" })}
        </div>
        <div className="flex-1" />
        {noDate.length > 0 && (
          <button type="button" className="btn btn-ghost h-7 py-0 px-2 text-[13px] text-soft" onClick={(e) => setNoDateAnchor(e.currentTarget)}>
            {t("日付なし")} <span className="text-faint">{noDate.length}</span>
          </button>
        )}
        <div role="radiogroup" aria-label={t("表示")} className="inline-flex items-center rounded-md p-0.5 bg-[var(--bg-hover)]">
          {(
            [
              ["month", t("月")],
              ["week", t("週")],
            ] as const
          ).map(([m, label]) => (
            <button
              type="button"
              role="radio"
              aria-checked={mode === m}
              key={m}
              onClick={() => setMode(m)}
              className={clsx("h-6 px-2.5 rounded text-[12px]", mode === m ? "bg-[var(--bg)] dark:bg-[#3a3a3a] shadow-sm font-medium" : "text-soft hover:text-[var(--fg)]")}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn h-7 py-0 px-2 text-[13px]"
          onClick={() => {
            const t = new Date();
            setMonth(new Date(t.getFullYear(), t.getMonth(), 1));
            setWeekStart(sundayOf(t));
          }}
        >
          {t("今日")}
        </button>
        <button type="button" className="btn btn-ghost h-7 w-7 p-0 justify-center" aria-label={mode === "week" ? t("前の週") : t("前の月")} onClick={() => step(-1)}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="btn btn-ghost h-7 w-7 p-0 justify-center" aria-label={mode === "week" ? t("次の週") : t("次の月")} onClick={() => step(1)}>
          <ChevronRight size={16} />
        </button>
      </div>

      {mode === "week" && narrow ? (
        // 狭い画面の週表示: 日ごとの縦リスト
        <div className="border-t border-c">
          {days.map((d) => {
            const key = toISODate(d);
            const list = byDay.get(key) ?? [];
            return (
              <div
                key={key}
                className={clsx(
                  "group/day flex gap-3 border-b border-c py-2 px-1 min-h-[52px]",
                  over === key && "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]",
                  editableDates && "cursor-pointer",
                )}
                {...dayHandlers(d, key)}
              >
                <div className="w-11 shrink-0 flex flex-col items-center pt-0.5">
                  <span className={clsx("text-[11px]", d.getDay() === 0 ? "text-red-500/70" : d.getDay() === 6 ? "text-blue-500/70" : "text-faint")}>{WEEKDAYS[d.getDay()]}</span>
                  {dayNumber(d, key, false)}
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-1 pt-0.5">
                  {list.map((r) => chip(r, key))}
                  {!list.length && editableDates && (
                    <span className="text-[12px] text-faint opacity-0 group-hover/day:opacity-100 inline-flex items-center gap-1 h-6">
                      <Plus size={12} /> {t("追加")}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto scrollbar-thin">
          <div className="min-w-[560px] border-l border-t border-c rounded-sm">
            <div className="grid grid-cols-7">
              {days.map((d, i) => {
                const key = toISODate(d);
                return (
                  <div
                    key={key}
                    className={clsx(
                      "text-[11px] text-center py-1 border-r border-b border-c",
                      d.getDay() === 0 ? "text-red-500/70" : d.getDay() === 6 ? "text-blue-500/70" : "text-faint",
                      mode === "week" && "flex items-center justify-center gap-1.5",
                    )}
                  >
                    {mode === "week" ? (
                      <>
                        {WEEKDAYS[d.getDay()]}
                        {dayNumber(d, key, false)}
                      </>
                    ) : (
                      WEEKDAYS[i]
                    )}
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-7">
              {days.map((d) => {
                const key = toISODate(d);
                const inMonth = mode === "week" || d.getMonth() === month.getMonth();
                const list = byDay.get(key) ?? [];
                const visible = mode === "week" ? list : list.slice(0, MAX_CHIPS);
                const rest = list.length - visible.length;
                return (
                  <div
                    key={key}
                    className={clsx(
                      "group/day relative border-r border-b border-c p-1 flex flex-col gap-0.5 min-w-0",
                      mode === "week" ? (ui.embedded ? "min-h-[220px]" : "min-h-[360px]") : ui.embedded ? "min-h-[92px]" : "min-h-[110px]",
                      !inMonth && "bg-[var(--bg-soft)] dark:bg-white/[0.02]",
                      mode === "week" && key === todayKey && "bg-[color-mix(in_srgb,var(--accent)_4%,transparent)]",
                      over === key && "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]",
                      editableDates && "cursor-pointer",
                    )}
                    {...dayHandlers(d, key)}
                  >
                    <div className={clsx("flex items-center justify-between", mode === "week" ? "h-5" : "h-6")}>
                      {editableDates ? (
                        <span className="opacity-0 group-hover/day:opacity-100 text-faint">
                          <Plus size={13} />
                        </span>
                      ) : (
                        <span />
                      )}
                      {mode === "month" && dayNumber(d, key, !inMonth)}
                    </div>
                    {visible.map((r) => chip(r, key))}
                    {rest > 0 && (
                      <button
                        type="button"
                        className="text-left text-[12px] text-soft px-1.5 rounded hover-bg"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMore({ day: key, anchor: e.currentTarget });
                        }}
                      >
                        {t("他 {0} 件", rest)}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {more && (
        <Popover anchor={more.anchor} open onClose={() => setMore(null)}>
          <div className="p-2 w-[240px] space-y-1">
            <div className="text-[12px] text-faint px-1 pb-1">{formatDate(parseDateStr(more.day)!, { month: "long", day: "numeric", weekday: "short" })}</div>
            {(byDay.get(more.day) ?? []).map((r) => chip(r, more.day))}
          </div>
        </Popover>
      )}
      <Popover anchor={noDateAnchor} open={!!noDateAnchor} onClose={() => setNoDateAnchor(null)} placement="bottom-end">
        <div className="p-2 w-[260px] space-y-1 max-h-[360px] overflow-auto scrollbar-thin">
          <div className="text-[12px] text-faint px-1 pb-1">
            {t("日付なし")}
            {editableDates ? t("（カレンダーにドラッグして日付を設定）") : ""}
          </div>
          {noDate.map((r) => chip(r, ""))}
        </div>
      </Popover>
    </div>
  );
}
