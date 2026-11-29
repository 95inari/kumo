import { useState } from "react";
import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { startOfDay, toISODate } from "./compute";
import { formatDate, t, weekdayShort } from "../lib/i18n";

/** 曜日の短い名前（0 = 日曜） */
export const WEEKDAYS = Array.from({ length: 7 }, (_, i) => weekdayShort(i));

/** その月を含む6週間分の日付（日曜始まり） */
export function monthGrid(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

/** 日付ピッカー用の小さな月カレンダー */
export function MiniCalendar({
  start,
  end,
  onPick,
  initialMonth,
}: {
  start: Date | null;
  end?: Date | null;
  onPick: (d: Date) => void;
  initialMonth?: Date;
}) {
  const [month, setMonth] = useState(() => {
    const base = initialMonth ?? start ?? new Date();
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const today = toISODate(new Date());
  const s = start ? startOfDay(start).getTime() : null;
  const e = end ? startOfDay(end).getTime() : null;
  const days = monthGrid(month);
  return (
    <div className="select-none">
      <div className="flex items-center justify-between px-1 mb-1">
        <div className="text-sm font-medium">
          {formatDate(month, { year: "numeric", month: "long" })}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className="btn btn-ghost px-1.5 py-0.5 text-xs"
            onClick={() => {
              const t = new Date();
              setMonth(new Date(t.getFullYear(), t.getMonth(), 1));
            }}
          >
            {t("今日")}
          </button>
          <button type="button" className="btn btn-ghost p-1" aria-label={t("前の月")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
            <ChevronLeft size={14} />
          </button>
          <button type="button" className="btn btn-ghost p-1" aria-label={t("次の月")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px] text-faint mb-0.5">
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-0.5">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-0.5">
        {days.map((d) => {
          const t = d.getTime();
          const key = toISODate(d);
          const inMonth = d.getMonth() === month.getMonth();
          const isStart = s != null && t === s;
          const isEnd = e != null && t === e;
          const inRange = s != null && e != null && t > Math.min(s, e) && t < Math.max(s, e);
          return (
            <button
              type="button"
              key={key}
              onClick={() => onPick(d)}
              className={clsx(
                "h-7 text-[13px] rounded-md tabular-nums",
                !inMonth && "text-faint",
                isStart || isEnd ? "bg-[var(--accent)] text-white" : inRange ? "bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]" : "hover-bg",
                key === today && !isStart && !isEnd && "text-[var(--accent)] font-semibold",
              )}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
