/**
 * サーバーでの翻訳（仕組みは src/shared/i18n/index.ts）。
 * リクエストの言語は、画面が送る x-kumo-locale → Accept-Language → 英語 の順で決める。
 * 通知のように受け取る人ごとに言語が違うものは、ユーザーに保存した言語（users.locale）を使う。
 */
import { FALLBACK_LOCALE, isLocale, makeTranslator, matchLocale, negotiateLocale, type Locale, type Translate } from "../shared/i18n";
import { CATALOGS } from "../shared/i18n/catalogs";
import type { Env } from "./env";

export type { Locale, Translate } from "../shared/i18n";

/** 画面が API に付けて送る、いまの画面の言語 */
export const LOCALE_HEADER = "x-kumo-locale";

const cache = new Map<Locale, Translate>();

export function translator(locale: Locale): Translate {
  let t = cache.get(locale);
  if (!t) {
    t = locale === "ja" ? makeTranslator("ja") : makeTranslator(locale, CATALOGS[locale], locale === FALLBACK_LOCALE ? undefined : CATALOGS[FALLBACK_LOCALE]);
    cache.set(locale, t);
  }
  return t;
}

export function requestLocale(req: Request): Locale {
  return matchLocale(req.headers.get(LOCALE_HEADER)) ?? negotiateLocale(req.headers.get("accept-language")) ?? FALLBACK_LOCALE;
}

/** ユーザーの言語がまだ分からないときの言語（wrangler.jsonc の DEFAULT_LOCALE。空なら英語） */
export const defaultLocale = (env: Env): Locale => matchLocale(env.DEFAULT_LOCALE) ?? FALLBACK_LOCALE;

/** 保存された言語（なければ既定の言語） */
export const userLocale = (env: Env, stored: unknown): Locale => (isLocale(stored) ? stored : defaultLocale(env));

/** ユーザーIDから、その人の言語の翻訳関数を返す（通知の文面用） */
export async function translatorForUser(env: Env, userId: string): Promise<Translate> {
  const row = await env.DB.prepare("SELECT locale FROM users WHERE id = ?").bind(userId).first<{ locale: string | null }>();
  return translator(userLocale(env, row?.locale));
}
