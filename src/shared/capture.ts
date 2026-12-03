/**
 * 取り込み（選んだ文章 → データベースの決まった場所）の共通の規則。
 * 画面のプレビューとサーバーでの保存で、同じ変換を使う。
 */
import { m } from "./i18n";
import type { DbProperty, PropertyType } from "./types";

/** どこから来た文章か */
/** slack は以前の Slack 連携で入れたもの（出典の表示のためだけに残している） */
export type CaptureSourceKind = "doc" | "chat" | "slack" | "web" | "ai";

export interface CaptureSource {
  kind: CaptureSourceKind;
  /** 出どころの識別子（例: chat:<チャンネルID>:<メッセージ番号>） */
  ref: string;
  url?: string | null;
  /** 表示用の短い説明（例: 「#開発 · 田中」） */
  label?: string | null;
}

export type CaptureMode = "set" | "append";

/** 入れる場所の特別な項目 ID */
export const TITLE = "title";
export const BODY = "body";

/** 入れる場所 */
export interface CaptureTarget {
  databaseId: string;
  /** 既存の行（省略すると新しい行を作る） */
  rowId?: string | null;
  /** 項目 ID。TITLE ならタイトル、BODY なら本文に追記 */
  propertyId: string;
  mode?: CaptureMode;
}

/** 取り込める項目の型 */
export const CAPTURE_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>([
  "title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person",
]);

/** 「追記」ができる型（それ以外は上書き） */
export const APPENDABLE: ReadonlySet<PropertyType> = new Set<PropertyType>(["title", "text", "multi_select", "person"]);

export const CONVERT_ERRORS = {
  empty: m("文章が空です"),
  number: m("数値が見つかりません"),
  date: m("日付として読めません"),
  status: m("ステータスの選択肢に一致するものがありません"),
  url: m("URL が見つかりません"),
  email: m("メールアドレスが見つかりません"),
  phone: m("電話番号が見つかりません"),
  person: m("一致するメンバーがいません"),
} as const;
export type ConvertError = keyof typeof CONVERT_ERRORS;

export interface ConvertContext {
  /** その人のタイムゾーンでの今日（YYYY-MM-DD） */
  today: string;
  /** その人のタイムゾーンでの日時 → ISO 文字列 */
  instant: (day: string, hour: number, minute: number) => string;
  /** 「人」の候補 */
  users: readonly { id: string; name: string; email: string }[];
  /** 今の値（追記のとき） */
  current?: unknown;
  mode?: CaptureMode;
}

/**
 * 変換の結果。選択肢は ID ではなく名前で返す（保存するときに ID に直し、無い名前は選択肢に追加する）。
 *   title / text / url / email / phone: string、number: number、checkbox: boolean、date: { start, end }
 *   select / status: 選択肢の名前、multi_select: 名前の配列、person: ユーザー ID の配列
 */
export type Converted = { ok: true; value: unknown; create?: string[] } | { ok: false; error: ConvertError };

const MAX_TITLE = 500;
const MAX_TEXT = 10_000;

export const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

/** 新しい行のタイトルにする文章（1 行目、長ければ切る） */
export function titleFrom(text: string, max = 100): string {
  const first = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return [...first].length > max ? [...first].slice(0, max - 1).join("") + "…" : first;
}

export function convertCapture(prop: Pick<DbProperty, "type" | "config">, raw: string, ctx: ConvertContext): Converted {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, error: "empty" };
  const append = ctx.mode === "append";
  const options = prop.config.options ?? [];
  const optionName = (key: string) => options.find((o) => o.id === key || norm(o.name) === norm(key))?.name;
  switch (prop.type) {
    case "title": {
      const v = oneLine(text);
      const cur = typeof ctx.current === "string" ? ctx.current.trim() : "";
      return { ok: true, value: (append && cur ? `${cur} ${v}` : v).slice(0, MAX_TITLE) };
    }
    case "text": {
      const cur = typeof ctx.current === "string" ? ctx.current : "";
      return { ok: true, value: (append && cur ? `${cur}\n${text}` : text).slice(0, MAX_TEXT) };
    }
    case "number": {
      const n = parseNumber(text, prop.config.numberFormat === "percent");
      return n === null ? { ok: false, error: "number" } : { ok: true, value: n };
    }
    case "date": {
      const d = parseDate(text, ctx, !!prop.config.dateIncludeTime);
      return d ? { ok: true, value: { start: d, end: null } } : { ok: false, error: "date" };
    }
    case "checkbox":
      return { ok: true, value: !/^(false|no|off|0|いいえ|未|未完了|×|✗|✕|☐)$/i.test(norm(text)) };
    case "url": {
      const u = /https?:\/\/[^\s<>"'）)」』]+/i.exec(text)?.[0] ?? /\b[a-z0-9-]+(\.[a-z0-9-]+)+(\/[^\s<>"'）)」』]*)?/i.exec(text)?.[0];
      if (!u) return { ok: false, error: "url" };
      return { ok: true, value: /^https?:\/\//i.test(u) ? u : `https://${u}` };
    }
    case "email": {
      const e = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(text.normalize("NFKC"))?.[0];
      return e ? { ok: true, value: e.toLowerCase() } : { ok: false, error: "email" };
    }
    case "phone": {
      const p = /\+?\d[\d\-\s()]{5,}\d/.exec(text.normalize("NFKC"))?.[0];
      return p ? { ok: true, value: p.replace(/\s+/g, " ").trim() } : { ok: false, error: "phone" };
    }
    case "select":
    case "status": {
      const name = oneLine(text).slice(0, 100);
      const hit = optionName(name);
      if (hit) return { ok: true, value: hit };
      if (prop.type === "status") return { ok: false, error: "status" };
      return { ok: true, value: name, create: [name] };
    }
    case "multi_select": {
      const names = [...new Set(text.split(/[,、，/／\n・|]+/).map((s) => s.trim().slice(0, 100)).filter(Boolean))].slice(0, 20);
      const current = append && Array.isArray(ctx.current) ? ctx.current.map((v) => optionName(String(v))).filter((v): v is string => !!v) : [];
      const out: string[] = [...current];
      const create: string[] = [];
      for (const n of names) {
        const hit = optionName(n) ?? n;
        if (!optionName(n)) create.push(n);
        if (!out.some((o) => norm(o) === norm(hit))) out.push(hit);
      }
      return { ok: true, value: out, ...(create.length ? { create } : {}) };
    }
    case "person": {
      const ids = matchPeople(text, ctx.users);
      if (!ids.length) return { ok: false, error: "person" };
      const current = append && Array.isArray(ctx.current) ? ctx.current.map(String) : [];
      return { ok: true, value: [...new Set([...current, ...ids])] };
    }
    default:
      return { ok: false, error: "empty" };
  }
}

// ---------- 数値 ----------
const UNITS: Record<string, number> = { 万: 1e4, 千: 1e3, 億: 1e8 };

export function parseNumber(text: string, percent = false): number | null {
  const s = text.normalize("NFKC").replace(/[,，\s]/g, "").replace(/−/g, "-");
  const mt = /([-+]?\d+(?:\.\d+)?)(万|千|億)?(%)?/.exec(s);
  if (!mt) return null;
  let n = Number(mt[1]) * (mt[2] ? UNITS[mt[2]] : 1);
  if (!Number.isFinite(n)) return null;
  // パーセント表示の項目は 0.5 = 50% で持つ
  if (percent && (mt[3] || Math.abs(n) > 1)) n = n / 100;
  return n;
}

// ---------- 日付 ----------
const WEEKDAYS = "日月火水木金土"; // i18n-ignore（読み取る言葉）
const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (y: number, mo: number, d: number) => `${y}-${pad(mo)}-${pad(d)}`;
const addDays = (key: string, days: number) => new Date(Date.parse(`${key}T00:00:00Z`) + days * 86400e3).toISOString().slice(0, 10);
const dowOf = (key: string) => new Date(`${key}T00:00:00Z`).getUTCDay();
const validDay = (y: number, mo: number, d: number) => {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
};

/** 「12/5」「12月5日 15時」「来週金曜」「明日」「2026-12-05」などを読む。日付が無ければ null */
export function parseDate(text: string, ctx: Pick<ConvertContext, "today" | "instant">, includeTime: boolean): string | null {
  const s = text.normalize("NFKC").toLowerCase();
  const [ty, tm] = ctx.today.split("-").map(Number);
  let day: string | null = null;

  let mt = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(s);
  if (mt && validDay(+mt[1], +mt[2], +mt[3])) day = keyOf(+mt[1], +mt[2], +mt[3]);
  if (!day && (mt = /(?<![\d:])(\d{1,2})\s*(?:\/|月)\s*(\d{1,2})(?![\d:])/.exec(s)) && validDay(ty, +mt[1], +mt[2])) {
    // 年が書いていなければ今年。60 日以上前になるなら来年とみなす（年末に「1/10」と書いた、など）
    day = keyOf(ty, +mt[1], +mt[2]);
    if (Date.parse(day) < Date.parse(ctx.today) - 60 * 86400e3 && validDay(ty + 1, +mt[1], +mt[2])) day = keyOf(ty + 1, +mt[1], +mt[2]);
  }
  if (!day) {
    if (/明後日|あさって|day after tomorrow/.test(s)) day = addDays(ctx.today, 2);
    else if (/明日|あした|tomorrow/.test(s)) day = addDays(ctx.today, 1);
    else if (/昨日|きのう|yesterday/.test(s)) day = addDays(ctx.today, -1);
    else if (/今日|きょう|本日|today/.test(s)) day = ctx.today;
  }
  if (!day && (mt = /(\d+)\s*(日|週間|週|か月|ヶ月|ケ月|カ月)後/.exec(s))) { // i18n-ignore（読み取る言葉）
    const n = +mt[1];
    if (mt[2] === "日") day = addDays(ctx.today, n); // i18n-ignore（読み取る言葉）
    else if (mt[2].startsWith("週")) day = addDays(ctx.today, n * 7); // i18n-ignore（読み取る言葉）
    else {
      const total = tm - 1 + n;
      const y = ty + Math.floor(total / 12);
      const mo = (total % 12) + 1;
      const d = Math.min(+ctx.today.slice(8, 10), new Date(Date.UTC(y, mo, 0)).getUTCDate());
      day = keyOf(y, mo, d);
    }
  }
  if (!day && (mt = /(来月|今月)?末/.exec(s)) && /月末/.test(s)) {
    const next = mt[1] === "来月" ? 1 : 0; // i18n-ignore（読み取る言葉）
    const y = ty + Math.floor((tm - 1 + next) / 12);
    const mo = ((tm - 1 + next) % 12) + 1;
    day = keyOf(y, mo, new Date(Date.UTC(y, mo, 0)).getUTCDate());
  }
  if (!day && (mt = /(再来週|来週|今週)?\s*の?\s*([日月火水木金土])曜/.exec(s))) {
    const target = WEEKDAYS.indexOf(mt[2]);
    const dow = dowOf(ctx.today);
    if (mt[1]) {
      // 週は月曜はじまり
      const monday = addDays(ctx.today, -((dow + 6) % 7));
      const weeks = mt[1] === "再来週" ? 2 : mt[1] === "来週" ? 1 : 0; // i18n-ignore（読み取る言葉）
      day = addDays(monday, weeks * 7 + ((target + 6) % 7));
    } else {
      day = addDays(ctx.today, (target - dow + 7) % 7);
    }
  }

  // 時刻（「15:30」「15時」「15時半」「午後3時」）
  let hour: number | null = null;
  let minute = 0;
  if ((mt = /(午前|午後|am|pm)?\s*(\d{1,2})\s*(?::(\d{2})|時\s*(?:(\d{1,2})\s*分|(半))?)\s*(am|pm)?/.exec(s))) {
    hour = +mt[2];
    minute = mt[3] ? +mt[3] : mt[4] ? +mt[4] : mt[5] ? 30 : 0;
    const pm = mt[1] === "午後" || mt[1] === "pm" || mt[6] === "pm"; // i18n-ignore（読み取る言葉）
    if (pm && hour < 12) hour += 12;
    if ((mt[1] === "午前" || mt[1] === "am" || mt[6] === "am") && hour === 12) hour = 0; // i18n-ignore（読み取る言葉）
    if (hour > 23 || minute > 59) hour = null;
  }
  if (!day && hour === null) return null;
  day ??= ctx.today;
  return includeTime && hour !== null ? ctx.instant(day, hour, minute) : day;
}

// ---------- 人 ----------
const HONORIFIC = /(さん|様|さま|くん|君|ちゃん|氏|先生)$/;

/** 「@田中」「田中さん」「tanaka@example.com」などからメンバーを探す（見つかった ID を順に返す） */
export function matchPeople(text: string, users: readonly { id: string; name: string; email: string }[]): string[] {
  const s = text.normalize("NFKC");
  const out: string[] = [];
  const add = (id: string | undefined) => id && !out.includes(id) && out.push(id);
  for (const e of s.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) add(users.find((u) => u.email.toLowerCase() === e.toLowerCase())?.id);
  const tokens = s.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, " ").split(/[\s,、，/／・]+|@/).map((x) => x.trim().replace(HONORIFIC, "")).filter(Boolean);
  const squash = (x: string) => norm(x).replace(/\s+/g, "");
  for (const tok of tokens) {
    const k = squash(tok);
    if (!k) continue;
    const exact = users.filter((u) => squash(u.name) === k);
    if (exact.length === 1) {
      add(exact[0].id);
      continue;
    }
    // 姓だけ・名だけなどの部分一致（1 人に決まるときだけ）
    const part = users.filter((u) => k.length >= 2 && squash(u.name).includes(k));
    if (part.length === 1) add(part[0].id);
  }
  return out;
}

// ---------- API のやりとり ----------

/** 取り込みの結果 */
export interface CaptureResult {
  id: string;
  databaseId: string;
  rowId: string;
  title: string;
  createdRow: boolean;
  propertyId: string;
}

/** 行の「出典」・メッセージの「保存済み」に出す 1 件 */
export interface CaptureInfo {
  id: string;
  sourceKind: CaptureSourceKind;
  sourceRef: string;
  sourceUrl: string | null;
  sourceLabel: string;
  excerpt: string;
  databaseId: string;
  rowId: string;
  rowTitle: string;
  rowIcon: string | null;
  propertyId: string;
  createdRow: boolean;
  userId: string;
  createdAt: number;
  /** 行のステータス（最初のステータス項目） */
  status: { name: string; color: string } | null;
}

/** 保存先の候補（データベースと、入れられる項目） */
export interface CaptureDatabase {
  id: string;
  title: string;
  icon: string | null;
  /** 置き場所（親ページの名前） */
  parentTitle: string | null;
  properties: Pick<DbProperty, "id" | "name" | "type" | "config">[];
}

/** よく使う保存先 */
export interface CapturePreset {
  id: string;
  name: string;
  shared: boolean;
  databaseId: string;
  databaseTitle: string;
  databaseIcon: string | null;
  rowId: string | null;
  rowTitle: string | null;
  propertyId: string;
  mode: CaptureMode;
  /** 一緒に入れる値（項目ID → 保存する値） */
  defaults: Record<string, unknown>;
  mine: boolean;
}
