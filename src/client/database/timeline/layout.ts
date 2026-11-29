/**
 * タイムライン（ガント）の計算。React・DOM に依存しない純粋関数だけを置く。
 * 日付は「日番号」（1970-01-01 からのローカル暦日数）で扱う。夏時間でもずれない。
 */
import { hasTime, parseDateStr, toISODate, type DateValue } from "../compute";
import { formatDate, t, weekdayShort } from "../../lib/i18n";

export type Zoom = "day" | "week" | "month" | "quarter";

export const ZOOMS: { value: Zoom; label: string; px: number }[] = [
  { value: "day", label: t("日"), px: 40 },
  { value: "week", label: t("週"), px: 18 },
  { value: "month", label: t("月"), px: 5 },
  { value: "quarter", label: t("四半期"), px: 1.6 },
];
export const isZoom = (z: unknown): z is Zoom => z === "day" || z === "week" || z === "month" || z === "quarter";
export const pxPerDay = (z: Zoom) => ZOOMS.find((x) => x.value === z)!.px;
/** 空きレーンをクリック・日付なしをドロップしたときの既定の日数 */
export const DEFAULT_DAYS: Record<Zoom, number> = { day: 3, week: 5, month: 14, quarter: 30 };

const DAY = 86400e3;

// ---------- 日番号 ----------
export const dayNum = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
export function fromDayNum(n: number): Date {
  const u = new Date(n * DAY);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
}
/** 0=日 … 6=土 */
export const weekday = (n: number) => (((n + 4) % 7) + 7) % 7;
/** 月曜始まりの週の初日 */
export const weekStart = (n: number) => n - ((weekday(n) + 6) % 7);
export const monthStart = (n: number) => {
  const d = fromDayNum(n);
  return dayNum(new Date(d.getFullYear(), d.getMonth(), 1));
};
const addMonths = (n: number, k: number) => {
  const d = fromDayNum(n);
  return dayNum(new Date(d.getFullYear(), d.getMonth() + k, 1));
};
export const quarterStart = (n: number) => {
  const d = fromDayNum(n);
  return dayNum(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1));
};
export const yearStart = (n: number) => dayNum(new Date(fromDayNum(n).getFullYear(), 0, 1));

/** 日付文字列 → 日番号（ローカル日付） */
export function dayOf(s: string | null | undefined): number | null {
  const d = parseDateStr(s);
  return d ? dayNum(d) : null;
}

// ---------- 行の期間 ----------
export interface Span {
  s: number;
  /** 終了日（含む）。マイルストーンなら s と同じ */
  e: number;
  milestone: boolean;
}

export function spanOf(v: DateValue | null | undefined): Span | null {
  if (!v) return null;
  const s = dayOf(v.start);
  if (s == null) return null;
  const e0 = dayOf(v.end ?? null);
  const e = e0 == null || e0 < s ? s : e0;
  return { s, e, milestone: e === s };
}

/** 日付文字列の日だけを n に変える（時刻があれば時刻は保つ） */
export function withDay(orig: string | null | undefined, n: number): string {
  const d = fromDayNum(n);
  if (orig && hasTime(orig)) {
    const t = parseDateStr(orig);
    if (t) return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t.getHours(), t.getMinutes(), t.getSeconds()).toISOString();
  }
  return toISODate(d);
}

/** 期間 → 保存する値。1日だけ（時刻なし）なら終了日なし＝マイルストーン */
export function valueFor(orig: DateValue | null | undefined, s: number, e: number): DateValue {
  const a = Math.min(s, e);
  const b = Math.max(s, e);
  const start = withDay(orig?.start, a);
  if (a === b && !(orig?.end && hasTime(orig.end))) return { start, end: null };
  return { start, end: withDay(orig?.end ?? orig?.start, b) };
}

export const moveSpan = (sp: Span, delta: number): Span => ({ s: sp.s + delta, e: sp.e + delta, milestone: sp.milestone });
/** 端をドラッグ。start/end が入れ替わらないように止める */
export function resizeSpan(sp: Span, edge: "start" | "end", to: number): Span {
  const s = edge === "start" ? Math.min(to, sp.e) : sp.s;
  const e = edge === "end" ? Math.max(to, sp.s) : sp.e;
  return { s, e, milestone: s === e };
}
export const deltaDays = (dx: number, px: number) => Math.round(dx / px);

// ---------- 表示範囲 ----------
const PAD: Record<Zoom, number> = { day: 14, week: 28, month: 92, quarter: 183 };
/** 端までスクロールしたときに広げる日数 */
export const EXTEND: Record<Zoom, number> = { day: 35, week: 84, month: 184, quarter: 366 };
/** 今日からの最大幅（遠すぎる日付で画面が巨大にならないように） */
const MAX_SPAN: Record<Zoom, number> = { day: 1100, week: 1830, month: 5500, quarter: 14600 };

function alignStart(n: number, zoom: Zoom) {
  return zoom === "day" || zoom === "week" ? weekStart(n) : zoom === "month" ? monthStart(n) : yearStart(n);
}
function alignEnd(n: number, zoom: Zoom) {
  // [start, end) の end（次の単位の初日）
  if (zoom === "day" || zoom === "week") return weekStart(n) + 7;
  if (zoom === "month") return addMonths(monthStart(n), 1);
  return dayNum(new Date(fromDayNum(n).getFullYear() + 1, 0, 1));
}

/**
 * 表示する日の範囲 [start, end)。
 * データの最小〜最大と今日を含み、前後に余白。extraBefore/After はスクロールで広げた日数。
 */
export function computeRange(
  min: number | null,
  max: number | null,
  today: number,
  zoom: Zoom,
  extraBefore = 0,
  extraAfter = 0,
  minDays = 0,
): { start: number; end: number } {
  const lo = today - MAX_SPAN[zoom];
  const hi = today + MAX_SPAN[zoom];
  const a = Math.max(lo, Math.min(today, min ?? today) - PAD[zoom] - extraBefore);
  const b = Math.min(hi, Math.max(today, max ?? today) + PAD[zoom] + extraAfter);
  const start = alignStart(a, zoom);
  let end = alignEnd(b, zoom);
  if (end - start < minDays) end = alignEnd(start + minDays, zoom);
  return { start, end };
}

// ---------- 目盛り ----------
export interface Tick {
  /** 日番号 */
  n: number;
  /** 日数 */
  days: number;
  label: string;
  /** 補足（曜日など） */
  sub?: string;
  weekend?: 0 | 6;
  today?: boolean;
}

/** 上段（年月 or 年）と下段（日・週・月・四半期） */
export function buildTicks(zoom: Zoom, start: number, end: number, today: number): { upper: Tick[]; lower: Tick[] } {
  const upper: Tick[] = [];
  const lower: Tick[] = [];
  const push = (list: Tick[], n: number, next: number, label: string, extra?: Partial<Tick>) => {
    const a = Math.max(n, start);
    const b = Math.min(next, end);
    if (b > a) list.push({ n: a, days: b - a, label, ...extra });
  };
  if (zoom === "day" || zoom === "week") {
    for (let m = monthStart(start); m < end; m = addMonths(m, 1)) {
      const d = fromDayNum(m);
      push(upper, m, addMonths(m, 1), formatDate(d, { year: "numeric", month: "long" }));
    }
  } else {
    for (let y = yearStart(start); y < end; ) {
      const yr = fromDayNum(y).getFullYear();
      const next = dayNum(new Date(yr + 1, 0, 1));
      push(upper, y, next, formatDate(new Date(yr, 0, 1), { year: "numeric" }));
      y = next;
    }
  }
  if (zoom === "day") {
    for (let n = start; n < end; n++) {
      const w = weekday(n);
      lower.push({ n, days: 1, label: String(fromDayNum(n).getDate()), sub: weekdayShort(w), weekend: w === 0 || w === 6 ? (w as 0 | 6) : undefined, today: n === today });
    }
  } else if (zoom === "week") {
    for (let n = weekStart(start); n < end; n += 7) {
      const d = fromDayNum(n);
      push(lower, n, n + 7, formatDate(d, { month: "numeric", day: "numeric" }), { today: today >= n && today < n + 7 });
    }
  } else if (zoom === "month") {
    for (let m = monthStart(start); m < end; m = addMonths(m, 1)) {
      const next = addMonths(m, 1);
      push(lower, m, next, formatDate(fromDayNum(m), { month: "short" }), { today: today >= m && today < next });
    }
  } else {
    for (let q = quarterStart(start); q < end; q = addMonths(q, 3)) {
      const next = addMonths(q, 3);
      const qd = fromDayNum(q);
      const m = qd.getMonth();
      const months = t("{0}〜{1}", formatDate(qd, { month: "short" }), formatDate(new Date(qd.getFullYear(), m + 2, 1), { month: "short" }));
      push(lower, q, next, `Q${Math.floor(m / 3) + 1}`, { sub: months, today: today >= q && today < next });
    }
  }
  return { upper, lower };
}

/** 縦の区切り線を引く日（下段の境目） */
export const gridLines = (lower: Tick[]) => lower.map((t) => t.n);

/** 見えている範囲の目盛りだけ（二分探索） */
export function visibleTicks(ticks: Tick[], from: number, to: number): Tick[] {
  let lo = 0;
  let hi = ticks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid].n + ticks[mid].days <= from) lo = mid + 1;
    else hi = mid;
  }
  const out: Tick[] = [];
  for (let i = lo; i < ticks.length && ticks[i].n < to; i++) out.push(ticks[i]);
  return out;
}

// ---------- 行（グループ見出し・行・新規） ----------
export type Line =
  | { kind: "group"; key: string; count: number; collapsed: boolean }
  | { kind: "row"; rowId: string; group: string }
  | { kind: "new"; group: string };

export function buildLines(
  groups: { key: string; rowIds: string[] }[],
  collapsed: ReadonlySet<string>,
  opts: { headers: boolean; newLine: boolean },
): Line[] {
  const out: Line[] = [];
  for (const g of groups) {
    const c = opts.headers && collapsed.has(g.key);
    if (opts.headers) out.push({ kind: "group", key: g.key, count: g.rowIds.length, collapsed: c });
    if (c) continue;
    for (const id of g.rowIds) out.push({ kind: "row", rowId: id, group: g.key });
    if (opts.newLine) out.push({ kind: "new", group: g.key });
  }
  return out;
}

/** スクロール位置から描画する行の範囲 [from, to) */
export function visibleWindow(scrollTop: number, viewportH: number, lineH: number, count: number, overscan = 8): [number, number] {
  const from = Math.max(0, Math.floor(scrollTop / lineH) - overscan);
  const to = Math.min(count, Math.ceil((scrollTop + viewportH) / lineH) + overscan);
  return [from, Math.max(from, to)];
}

// ---------- 依存関係（A が B を前提にする: B の終わり → A の始まり） ----------
/** A が B の終了前に始まっている（B がマイルストーンなら同じ日に始まってよい） */
export const isConflict = (a: Span, b: Span) => a.s < (b.milestone ? b.s : b.e + 1);

/** 角の丸い折れ線（B の右端 → A の左端） */
export function depPath(x1: number, y1: number, x2: number, y2: number, lineH: number): string {
  const r = 4;
  const gap = 10;
  const dir = y2 >= y1 ? 1 : -1;
  if (y1 === y2 && x2 >= x1 + 4) return `M${x1},${y1} H${x2}`;
  if (x2 - x1 >= gap * 2) {
    // 右に出て、縦に移動して、右へ
    const mx = x1 + gap;
    return `M${x1},${y1} H${mx - r} Q${mx},${y1} ${mx},${y1 + r * dir} V${y2 - r * dir} Q${mx},${y2} ${mx + r},${y2} H${x2}`;
  }
  // 後ろに戻る（重なっている・近すぎる）: 行の間を通って回り込む
  const ax = x1 + gap;
  const bx = x2 - gap;
  const my = y1 + (lineH / 2) * dir;
  return `M${x1},${y1} H${ax - r} Q${ax},${y1} ${ax},${y1 + r * dir} V${my - r * dir} Q${ax},${my} ${ax - r},${my} H${bx + r} Q${bx},${my} ${bx},${my + r * dir} V${y2 - r * dir} Q${bx},${y2} ${bx + r},${y2} H${x2}`;
}

/** from が（間接的にでも）to を前提にしているか */
export function dependsOn(fromId: string, toId: string, depsOf: (id: string) => string[]): boolean {
  const seen = new Set<string>();
  const stack = [fromId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === toId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of depsOf(id)) stack.push(d);
  }
  return false;
}

// ---------- 表示用 ----------
export function formatSpan(sp: Span): string {
  const f = (n: number) => formatDate(fromDayNum(n), { month: "numeric", day: "numeric", weekday: "short" });
  if (sp.milestone) return f(sp.s);
  return t("{0} → {1}・{2}日間", f(sp.s), f(sp.e), sp.e - sp.s + 1);
}
