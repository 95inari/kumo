/**
 * タイムゾーン（IANA 名。例: Asia/Tokyo）の扱い。期限の「今日」の区切りや、毎朝の通知の時刻に使う。
 * ユーザーごとのタイムゾーンはブラウザから送られて users.timezone に入る。未設定なら DEFAULT_TIMEZONE（空なら UTC）。
 */
import type { Env } from "../env";

export function isTimeZone(v: unknown): v is string {
  if (typeof v !== "string" || !v || v.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export const defaultTimeZone = (env: Env): string => (isTimeZone(env.DEFAULT_TIMEZONE) ? env.DEFAULT_TIMEZONE : "UTC");
export const userTimeZone = (env: Env, stored: unknown): string => (isTimeZone(stored) ? stored : defaultTimeZone(env));

const formats = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, timeZone: string) {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formats.set(timeZone, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour === 24 ? 0 : p.hour, mi: p.minute, s: p.second };
}

/** そのタイムゾーンの時刻と UTC の差（ms） */
function offsetMs(ms: number, timeZone: string): number {
  const p = parts(ms, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - (ms - (((ms % 1000) + 1000) % 1000));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** UNIX ms → そのタイムゾーンでの "YYYY-MM-DD" */
export function dayKey(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}

/** UNIX ms → そのタイムゾーンでの "HH:mm" */
export function timeOfDay(ms: number, timeZone: string): string {
  const p = parts(ms, timeZone);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

/** そのタイムゾーンでの時（0〜23） */
export const hourIn = (ms: number, timeZone: string): number => parts(ms, timeZone).h;

/** "YYYY-MM-DD" の日が、そのタイムゾーンで始まる UNIX ms */
export function dayStartMs(key: string, timeZone: string): number {
  const guess = Date.parse(`${key}T00:00:00Z`);
  let start = guess - offsetMs(guess, timeZone);
  // 夏時間の切り替わりをまたぐときのずれを直す
  const again = guess - offsetMs(start, timeZone);
  if (again !== start) start = again;
  return start;
}

/** "YYYY-MM-DD" に日数を足す */
export function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86400e3).toISOString().slice(0, 10);
}
