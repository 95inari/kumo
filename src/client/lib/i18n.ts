/**
 * ブラウザでの翻訳（仕組みは src/shared/i18n/index.ts）。
 *
 * 言語は起動時に決まる（保存した選択 → ブラウザの言語 → 英語）。変えるときはページを読み込み直す。
 * main.tsx が loadLocale() を待ってから画面のモジュールを読み込むので、モジュールの一番外側で t() を呼んでもよい。
 */
import { FALLBACK_LOCALE, formatMessage, isLocale, matchLocale, stripContext, type Locale, type Messages, type Param } from "../../shared/i18n";

export { LOCALES, m, type Locale } from "../../shared/i18n";

const STORAGE_KEY = "kumo-locale";

function storedLocale(): Locale | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLocale(v) ? v : null;
  } catch {
    return null;
  }
}

function browserLocale(): Locale {
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const l = matchLocale(tag);
    if (l) return l;
  }
  return FALLBACK_LOCALE;
}

/** いまの画面の言語 */
export const locale: Locale = storedLocale() ?? browserLocale();
/** この端末で言語を選んだことがあるか（ないときはブラウザの言語に合わせている） */
export const hasChosenLocale = () => storedLocale() !== null;
/** この端末のタイムゾーン（期限の通知や「今日」の区切りに使う） */
export const timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

let primary: Messages = {};
let fallback: Messages = {};
const loaders = import.meta.glob<Messages>("../../shared/i18n/messages/*.json", { import: "default" });
const load = (l: Locale): Promise<Messages> => loaders[`../../shared/i18n/messages/${l}.json`]?.() ?? Promise.resolve({});

/** いまの言語の訳を読み込む（画面を組み立てる前に1回だけ） */
export async function loadLocale(): Promise<void> {
  document.documentElement.lang = locale;
  if (locale === "ja") return;
  try {
    [primary, fallback] = await Promise.all([load(locale), locale === FALLBACK_LOCALE ? Promise.resolve({}) : load(FALLBACK_LOCALE)]);
  } catch {
    // 読み込めなくても日本語で表示は続ける
  }
}

/** 文言を今の言語に訳す（訳がなければ英語、それもなければ日本語のまま） */
export function t(source: string, ...params: Param[]): string {
  return formatMessage(primary[source] || fallback[source] || stripContext(source), params, locale);
}

/** 言語を変えて読み込み直す（before: 読み込み直す前にしておくこと。サーバーへの保存など） */
export async function setLocale(next: Locale, before?: () => Promise<unknown>): Promise<void> {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* 保存できなくても、この読み込みの間は切り替える */
  }
  try {
    await before?.();
  } catch {
    /* 保存に失敗しても切り替えは行う */
  }
  location.reload();
}

// ---- 日付・数値の表示（いまの言語の書き方で）----

const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** 日付の表示（options は Intl.DateTimeFormat と同じ。既定は年月日） */
export function formatDate(value: number | Date | string, options: Intl.DateTimeFormatOptions = { year: "numeric", month: "numeric", day: "numeric" }): string {
  const key = JSON.stringify(options);
  let f = dateFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    dateFormats.set(key, f);
  }
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? "" : f.format(d);
}

/** 日時の表示（既定は年月日と時分） */
export const formatDateTime = (value: number | Date | string, options: Intl.DateTimeFormatOptions = { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) =>
  formatDate(value, options);

/** 数値の表示（桁区切りなど） */
export const formatNumber = (n: number, options?: Intl.NumberFormatOptions) => n.toLocaleString(locale, options);

/** 並べ替え用の比較（数字は数として比べる） */
export const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });

/** 曜日の短い名前（0 = 日曜） */
export const weekdayShort = (day: number) => formatDate(new Date(2024, 0, 7 + day), { weekday: "short" });

/** Excalidraw の言語コード */
export const excalidrawLangCode: string = (
  { ja: "ja-JP", en: "en", "zh-CN": "zh-CN", "zh-TW": "zh-TW", ko: "ko-KR", es: "es-ES", fr: "fr-FR", de: "de-DE", "pt-BR": "pt-BR" } satisfies Record<Locale, string>
)[locale];
