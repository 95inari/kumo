/**
 * すべての言語の訳（サーバー用。リクエストやユーザーごとに言語が違うため、全部を読み込んでおく）。
 * ブラウザは src/client/lib/i18n.ts で、いまの言語の分だけを読み込む。
 */
import type { Locale, Messages } from "./index";
import en from "./messages/en.json";
import zhCN from "./messages/zh-CN.json";
import zhTW from "./messages/zh-TW.json";
import ko from "./messages/ko.json";
import es from "./messages/es.json";
import fr from "./messages/fr.json";
import de from "./messages/de.json";
import ptBR from "./messages/pt-BR.json";

export const CATALOGS: Partial<Record<Locale, Messages>> = {
  en,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  ko,
  es,
  fr,
  de,
  "pt-BR": ptBR,
};
