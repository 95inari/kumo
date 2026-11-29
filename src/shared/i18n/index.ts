/**
 * 画面の言語（翻訳）。サーバーとブラウザの両方で使う。
 *
 * 日本語の文言そのものをキーにして、各言語の訳を messages/<言語>.json に持つ（日本語は訳なし＝そのまま）。
 *   t("ページを作成")                       … 訳がなければ英語、それもなければ日本語のまま
 *   t("{0} 件のページを移動しました", n)    … {0} {1} … に引数を入れる
 *   訳の中では ICU の複数形も使える:      "{0, plural, one {Moved # page} other {Moved # pages}}"
 *   m("メモ")                               … データの中の文言に印を付けるだけ（表示するときに t(値) で訳す）
 *
 * 訳の一覧の更新: node scripts/i18n.mjs extract（t() と m() の文言を集める）→ 各言語の JSON を翻訳 → node scripts/i18n.mjs check
 */

export const LOCALES = [
  { code: "ja", name: "日本語" },
  { code: "en", name: "English" },
  { code: "zh-CN", name: "简体中文" },
  { code: "zh-TW", name: "繁體中文" },
  { code: "ko", name: "한국어" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "pt-BR", name: "Português (Brasil)" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];
export type Messages = Record<string, string>;
export type Param = string | number;
export type Translate = (source: string, ...params: Param[]) => string;

/** 対応していない言語や、訳が抜けているときに使う言語 */
export const FALLBACK_LOCALE: Locale = "en";

const CODES = new Set<string>(LOCALES.map((l) => l.code));
export const isLocale = (v: unknown): v is Locale => typeof v === "string" && CODES.has(v);

/** "ja-JP" や "zh-Hant-HK" などを、対応している言語に寄せる（対応外なら null） */
export function matchLocale(tag: string | null | undefined): Locale | null {
  const s = tag?.trim().toLowerCase().replace(/_/g, "-");
  if (!s) return null;
  const [lang, ...rest] = s.split("-");
  if (lang === "zh") return rest.some((r) => r === "hant" || r === "tw" || r === "hk" || r === "mo") ? "zh-TW" : "zh-CN";
  if (lang === "pt") return "pt-BR";
  return LOCALES.find((l) => l.code.toLowerCase() === lang)?.code ?? null;
}

/** Accept-Language（"ja,en-US;q=0.9,en;q=0.8"）から、対応している中で一番合う言語 */
export function negotiateLocale(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const items = header.split(",").map((part, i) => {
    const [tag, ...params] = part.trim().split(";");
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    return { tag, q: q ? Number(q.slice(2)) || 0 : 1, i };
  });
  items.sort((a, b) => b.q - a.q || a.i - b.i);
  for (const it of items) {
    if (it.q <= 0) continue;
    const l = matchLocale(it.tag);
    if (l) return l;
  }
  return null;
}

/** データの中の文言に印を付ける（そのまま返す）。表示するときに t(値) で訳す */
export const m = (source: string): string => source;

/**
 * 同じ日本語でも意味によって訳し分けたいときは「文言::意味」と書く（例: t("ボード::ビュー")）。
 * 日本語ではそのまま表示するときに「::」から後ろを外す。
 */
export const stripContext = (source: string): string => {
  const i = source.indexOf("::");
  return i > 0 ? source.slice(0, i) : source;
};

/** 訳を探して {0} などを埋めた文言を返す関数を作る（primary: その言語の訳、fallback: 抜けていたときの訳） */
export function makeTranslator(locale: Locale, primary?: Messages, fallback?: Messages): Translate {
  return (source, ...params) => formatMessage(primary?.[source] || fallback?.[source] || stripContext(source), params, locale);
}

// ---- 文言の組み立て（{0} と、ICU の plural だけに対応）----

export function formatMessage(template: string, params: readonly Param[], locale: Locale): string {
  if (!template.includes("{")) return template;
  return render(template, params, locale, null);
}

function render(s: string, params: readonly Param[], locale: Locale, hash: string | null): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "{") {
      const end = matchBrace(s, i);
      if (end < 0) return out + s.slice(i);
      out += placeholder(s.slice(i + 1, end), params, locale, s.slice(i, end + 1));
      i = end + 1;
    } else if (ch === "#" && hash !== null) {
      out += hash;
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function matchBrace(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

function placeholder(body: string, params: readonly Param[], locale: Locale, raw: string): string {
  const simple = /^\s*(\d+)\s*$/.exec(body);
  if (simple) {
    const v = params[Number(simple[1])];
    return v === undefined ? raw : String(v);
  }
  const plural = /^\s*(\d+)\s*,\s*plural\s*,([\s\S]*)$/.exec(body);
  if (plural) {
    const v = params[Number(plural[1])];
    // 書式済みの文字列（"1,234" や "1.234"）で渡されたときは、数字だけを読んで複数形を決め、表示はそのまま使う
    const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d-]/g, ""));
    const branches = parseBranches(plural[2]);
    let chosen = branches.get(`=${n}`);
    if (chosen === undefined) {
      let category = "other";
      try {
        category = new Intl.PluralRules(locale).select(n);
      } catch {
        /* 古い環境 */
      }
      chosen = branches.get(category) ?? branches.get("other") ?? "";
    }
    return render(chosen, params, locale, typeof v === "number" ? v.toLocaleString(locale) : String(v ?? ""));
  }
  return raw;
}

function parseBranches(s: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    const start = i;
    while (i < s.length && !/[\s{]/.test(s[i])) i++;
    const key = s.slice(start, i);
    while (i < s.length && /\s/.test(s[i])) i++;
    if (!key || s[i] !== "{") break;
    const end = matchBrace(s, i);
    if (end < 0) break;
    map.set(key, s.slice(i + 1, end));
    i = end + 1;
  }
  return map;
}
