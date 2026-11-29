/**
 * マイタスクの日付計算。「今日・明日・今週」は、この端末のタイムゾーンで区切る（サーバーのマイタスク API とリマインダーも、その人のタイムゾーンで区切る）。
 * 日付は "YYYY-MM-DD" のキーで扱う。
 */
import { formatDate, t } from "../../lib/i18n";

const DAY = 86400e3;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** ローカルの Date（日付ピッカーの戻り値）→ "YYYY-MM-DD" */
export const localKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "YYYY-MM-DD" → ローカルの Date（日付ピッカーに渡す） */
export const keyToLocal = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** UNIX ms → この端末のタイムゾーンでの "YYYY-MM-DD" */
export const dayKeyOf = (ms: number) => localKey(new Date(ms));
export const todayKey = (now = Date.now()) => dayKeyOf(now);
const keyMs = (key: string) => Date.parse(`${key}T00:00:00Z`);
export const addDaysKey = (key: string, n: number) => new Date(keyMs(key) + n * DAY).toISOString().slice(0, 10);
export const diffDaysKey = (a: string, b: string) => Math.round((keyMs(a) - keyMs(b)) / DAY);
/** 0=日 … 6=土 */
export const weekdayOfKey = (key: string) => new Date(keyMs(key)).getUTCDay();

/** 日付プロパティの文字列 → この端末のタイムゾーンでの "YYYY-MM-DD"（時刻なしはそのまま） */
export function keyOfDateValue(s: string | null | undefined): string | null {
  if (!s) return null;
  if (DATE_ONLY.test(s)) return s;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : dayKeyOf(ms);
}

/** 今週（月曜〜日曜） */
export function weekOf(today: string): { start: string; end: string } {
  const back = (weekdayOfKey(today) + 6) % 7;
  const start = addDaysKey(today, -back);
  return { start, end: addDaysKey(start, 6) };
}

export type Bucket = "overdue" | "today" | "tomorrow" | "this_week" | "later" | "none";
export const BUCKETS: { key: Bucket; label: string }[] = [
  { key: "overdue", label: t("期限切れ") },
  { key: "today", label: t("今日") },
  { key: "tomorrow", label: t("明日") },
  { key: "this_week", label: t("今週") },
  { key: "later", label: t("来週以降") },
  { key: "none", label: t("期限なし") },
];

export function bucketOf(due: string | null, today: string): Bucket {
  if (!due) return "none";
  const d = diffDaysKey(due, today);
  if (d < 0) return "overdue";
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  return due <= weekOf(today).end ? "this_week" : "later";
}

/** "11月8日(日)"（年が違えば年も。言語に合わせた書き方） */
export function formatKey(key: string, today: string, opts: { relative?: boolean } = {}): string {
  if (opts.relative) {
    const d = diffDaysKey(key, today);
    if (d === 0) return t("今日");
    if (d === 1) return t("明日");
    if (d === -1) return t("昨日");
  }
  const y = Number(key.slice(0, 4));
  // キーの暦日をそのまま表示する（ローカルの0時にして書式化）
  return formatDate(keyToLocal(key), y === Number(today.slice(0, 4)) ? { month: "long", day: "numeric", weekday: "short" } : { year: "numeric", month: "long", day: "numeric", weekday: "short" });
}
