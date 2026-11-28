/**
 * 日本時間（JST）の日付計算。マイタスクの「今日・明日・今週」はサーバーのリマインダーと同じく日本時間で区切る。
 * 日付は "YYYY-MM-DD" のキーで扱う。
 */
const JST_OFFSET = 9 * 3600e3;
const DAY = 86400e3;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const jstDayKey = (ms: number) => new Date(ms + JST_OFFSET).toISOString().slice(0, 10);
export const jstToday = (now = Date.now()) => jstDayKey(now);
const keyMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
export const addDaysKey = (key: string, n: number) => new Date(keyMs(key) + n * DAY).toISOString().slice(0, 10);
export const diffDaysKey = (a: string, b: string) => Math.round((keyMs(a) - keyMs(b)) / DAY);
/** 0=日 … 6=土 */
export const weekdayOfKey = (key: string) => new Date(keyMs(key)).getUTCDay();

/** 日付プロパティの文字列 → 日本時間の "YYYY-MM-DD"（時刻なしはそのまま） */
export function jstKeyOf(s: string | null | undefined): string | null {
  if (!s) return null;
  if (DATE_ONLY.test(s)) return s;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : jstDayKey(t);
}

/** 今週（月曜〜日曜） */
export function weekOf(today: string): { start: string; end: string } {
  const back = (weekdayOfKey(today) + 6) % 7;
  const start = addDaysKey(today, -back);
  return { start, end: addDaysKey(start, 6) };
}

export type Bucket = "overdue" | "today" | "tomorrow" | "this_week" | "later" | "none";
export const BUCKETS: { key: Bucket; label: string }[] = [
  { key: "overdue", label: "期限切れ" },
  { key: "today", label: "今日" },
  { key: "tomorrow", label: "明日" },
  { key: "this_week", label: "今週" },
  { key: "later", label: "来週以降" },
  { key: "none", label: "期限なし" },
];

export function bucketOf(due: string | null, today: string): Bucket {
  if (!due) return "none";
  const d = diffDaysKey(due, today);
  if (d < 0) return "overdue";
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  return due <= weekOf(today).end ? "this_week" : "later";
}

const WD = ["日", "月", "火", "水", "木", "金", "土"];
/** "11月8日(日)"（年が違えば年も） */
export function formatKey(key: string, today: string, opts: { relative?: boolean } = {}): string {
  if (opts.relative) {
    const d = diffDaysKey(key, today);
    if (d === 0) return "今日";
    if (d === 1) return "明日";
    if (d === -1) return "昨日";
  }
  const [y, m, dd] = key.split("-").map(Number);
  const md = `${m}月${dd}日(${WD[weekdayOfKey(key)]})`;
  return y === Number(today.slice(0, 4)) ? md : `${y}年${md}`;
}

/** ローカルの Date（日付ピッカーの戻り値）→ "YYYY-MM-DD" */
export const localKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "YYYY-MM-DD" → ローカルの Date（日付ピッカーに渡す） */
export const keyToLocal = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};
