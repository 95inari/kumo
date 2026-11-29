import type { PropertyConfig, PropertyType, SelectOption, User } from "../../shared/types";

/** Notion の CSV の列から Kumo のプロパティの種類を推定し、値を変換する */
export interface InferredProperty {
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  /** CSV のセル → Kumo の値（undefined なら空） */
  convert: (raw: string) => unknown;
}

const COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

interface ParsedDate {
  y: number;
  m: number;
  d: number;
  hh?: number;
  mm?: number;
}

function parseOneDate(raw: string): ParsedDate | null {
  const s = raw.trim().replace(/\s*\((GMT|UTC)[^)]*\)\s*$/i, "");
  if (!s) return null;
  let m: RegExpMatchArray | null;
  const time = (rest: string | undefined) => {
    if (!rest) return {};
    const t = rest.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM|午前|午後)?$/i);
    if (!t) return null;
    let hh = Number(t[1]);
    const ap = t[3]?.toUpperCase();
    if ((ap === "PM" || ap === "午後") && hh < 12) hh += 12; // i18n-ignore（Notion の日付の読み取り）
    if ((ap === "AM" || ap === "午前") && hh === 12) hh = 0; // i18n-ignore（Notion の日付の読み取り）
    return { hh, mm: Number(t[2]) };
  };
  // November 4, 2026 3:05 PM / Nov 4, 2026
  if ((m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})(?:\s+(.+))?$/))) {
    const mon = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    const t = time(m[4]);
    if (!mon || t === null) return null;
    return { y: Number(m[3]), m: mon, d: Number(m[2]), ...t };
  }
  // 4 November 2026
  if ((m = s.match(/^(\d{1,2}) ([A-Za-z]{3,9}) (\d{4})(?:\s+(.+))?$/))) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const t = time(m[4]);
    if (!mon || t === null) return null;
    return { y: Number(m[3]), m: mon, d: Number(m[1]), ...t };
  }
  // 2026年11月4日 15:05 / 2026/11/04 / 2026-11-04 / 2026-11-04T15:05
  if ((m = s.match(/^(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})日?(?:[ T](.+))?$/))) {
    const t = time(m[4]?.replace(/Z$|[+-]\d{2}:?\d{2}$/, "").replace(/\.\d+$/, ""));
    if (t === null) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), ...t };
  }
  // 11/04/2026（米国式）
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(.+))?$/))) {
    const t = time(m[4]);
    if (t === null) return null;
    return { y: Number(m[3]), m: Number(m[1]), d: Number(m[2]), ...t };
  }
  return null;
}

const toValue = (p: ParsedDate, withTime: boolean) =>
  withTime && p.hh != null ? new Date(p.y, p.m - 1, p.d, p.hh, p.mm ?? 0).toISOString() : `${p.y}-${pad(p.m)}-${pad(p.d)}`;

export function parseNotionDate(raw: string): { start: ParsedDate; end: ParsedDate | null } | null {
  const parts = raw.split(/\s*→\s*/);
  const start = parseOneDate(parts[0] ?? "");
  if (!start) return null;
  const end = parts[1] ? parseOneDate(parts[1]) : null;
  return { start, end };
}

const parseNumber = (raw: string): number | null => {
  const s = raw.trim().replace(/[,，\s]/g, "").replace(/^[¥￥$€£]/, "").replace(/[円]$/, "");
  if (!s) return null;
  const pct = s.endsWith("%");
  const n = Number(pct ? s.slice(0, -1) : s);
  if (!Number.isFinite(n)) return null;
  return pct ? n / 100 : n;
};

const YES = /^(yes|true|✓|✔|はい|済|☑)$/i;
const NO = /^(no|false|いいえ|☐|)$/i;
const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim());
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
const splitMulti = (s: string) =>
  s
    .split(/,\s*/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Notion のリレーション・リンク表記「名前 (https://www.notion.so/…)」を名前だけにする */
export const stripNotionLinks = (s: string) => s.replace(/\s*\((https?:\/\/(www\.)?notion\.so\/[^)]*|[^)]*%20[0-9a-f]{32}\.md)\)/gi, "").trim();

function statusGroup(name: string): SelectOption["group"] {
  if (/done|完了|済|complete|finished|closed|resolved|公開済|リリース済|archived|アーカイブ/i.test(name)) return "done";
  if (/progress|進行|対応中|作業中|doing|review|レビュー|確認|testing|テスト中|wip/i.test(name)) return "in_progress";
  return "todo";
}

export function inferProperties(header: string[], records: string[][], users: User[]): InferredProperty[] {
  return header.map((name, col) => {
    const values = records.map((r) => (r[col] ?? "").trim());
    const filled = values.filter(Boolean);
    const n = filled.length;
    const lower = name.toLowerCase();

    if (col === 0) return { name, type: "title", config: {}, convert: () => undefined };
    if (n === 0) return { name, type: "text", config: {}, convert: (v) => v.trim() || undefined };

    // チェックボックス
    if (values.every((v) => YES.test(v) || NO.test(v)) && filled.some((v) => YES.test(v) || /^no$/i.test(v))) {
      return { name, type: "checkbox", config: {}, convert: (v) => YES.test(v.trim()) };
    }
    // 日付（8割以上が日付として読める）
    const dates = filled.map(parseNotionDate);
    if (dates.filter(Boolean).length >= Math.ceil(n * 0.8)) {
      const withTime = dates.some((d) => d && (d.start.hh != null || d.end?.hh != null));
      return {
        name,
        type: "date",
        config: withTime ? { dateIncludeTime: true } : {},
        convert: (v) => {
          const d = parseNotionDate(v);
          if (!d) return undefined;
          return { start: toValue(d.start, withTime), end: d.end ? toValue(d.end, withTime) : null };
        },
      };
    }
    // 数値
    if (filled.every((v) => parseNumber(v) !== null)) {
      const pct = filled.some((v) => v.trim().endsWith("%"));
      const yen = filled.some((v) => /^[¥￥]|円$/.test(v.trim()));
      const dollar = filled.some((v) => v.trim().startsWith("$"));
      return {
        name,
        type: "number",
        config: { numberFormat: pct ? "percent" : yen ? "yen" : dollar ? "dollar" : filled.some((v) => v.includes(",")) ? "comma" : "number" },
        convert: (v) => parseNumber(v) ?? undefined,
      };
    }
    if (filled.every(isEmail)) return { name, type: "email", config: {}, convert: (v) => v.trim() || undefined };
    if (filled.every(isUrl) && !filled.some((v) => /notion\.so\//.test(v))) return { name, type: "url", config: {}, convert: (v) => v.trim() || undefined };

    // 人（Kumo のユーザー名・メールと一致する場合だけ）
    const norm = (x: string) => x.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
    const userOf = (token: string) =>
      users.find(
        (u) =>
          norm(u.name) === norm(token) || u.email.toLowerCase() === token.toLowerCase() || u.email.toLowerCase().split("@")[0] === token.toLowerCase(),
      );
    if (/person|people|担当|assignee|owner|作成者|メンバー|member|user|ユーザー/i.test(name) || filled.every((v) => splitMulti(v).every((t) => !!userOf(t)))) {
      const all = filled.flatMap(splitMulti);
      if (all.length && all.every((t) => !!userOf(t))) {
        return { name, type: "person", config: {}, convert: (v) => splitMulti(v).map((t) => userOf(t)!.id) };
      }
    }

    // セレクト / マルチセレクト / ステータス
    const cleaned = filled.map(stripNotionLinks);
    const tokens = cleaned.flatMap(splitMulti);
    const distinctValues = new Set(cleaned);
    const distinctTokens = new Set(tokens);
    const avgLen = tokens.reduce((a, t) => a + t.length, 0) / Math.max(1, tokens.length);
    const hasComma = cleaned.some((v) => splitMulti(v).length > 1);
    const tagHint = /tag|タグ|カテゴリ|category|label|ラベル|ジャンル|genre|platform|プラットフォーム/i.test(name);
    const statusHint = /status|ステータス|状態|進捗|state|ステージ|stage/i.test(lower);
    // 列名から「選択肢っぽい」と分かる場合は、件数が少なくてもセレクトにする
    const selectHint = statusHint || /priority|優先|重要度|severity|種類|種別|type|kind|category|カテゴリ|分類|phase|フェーズ|段階|ルート|route|章|chapter|職種|role|部署|team|チーム|platform|ジャンル/i.test(lower);
    const selectLike = avgLen <= 30 && distinctTokens.size <= (selectHint || tagHint ? 40 : Math.max(3, Math.min(40, Math.ceil(n * 0.7))));
    const relationLike = filled.some((v) => /notion\.so\/|%20[0-9a-f]{32}\.md/i.test(v));
    if (!relationLike && selectLike && (hasComma || tagHint) && distinctTokens.size < tokens.length + (tagHint ? 1 : 0)) {
      const options = [...distinctTokens].map((t, i) => ({ id: crypto.randomUUID().slice(0, 12), name: t, color: COLORS[i % COLORS.length] }));
      const byName = new Map(options.map((o) => [o.name, o.id]));
      return { name, type: "multi_select", config: { options }, convert: (v) => splitMulti(stripNotionLinks(v)).map((t) => byName.get(t)).filter(Boolean) };
    }
    if (!relationLike && !hasComma && selectLike && distinctValues.size <= (selectHint ? 40 : Math.max(2, Math.min(30, Math.ceil(n * 0.6))))) {
      const names = [...distinctValues];
      const isStatus = statusHint;
      const options: SelectOption[] = names.map((t, i) => ({
        id: crypto.randomUUID().slice(0, 12),
        name: t,
        color: isStatus ? (statusGroup(t) === "done" ? "green" : statusGroup(t) === "in_progress" ? "blue" : "gray") : COLORS[i % COLORS.length],
        ...(isStatus ? { group: statusGroup(t) } : {}),
      }));
      const byName = new Map(options.map((o) => [o.name, o.id]));
      return { name, type: isStatus ? "status" : "select", config: { options }, convert: (v) => byName.get(stripNotionLinks(v)) ?? undefined };
    }
    // それ以外は文章（リレーションなどは名前だけ残す）
    return { name, type: "text", config: {}, convert: (v) => (relationLike ? stripNotionLinks(v) : v.trim()) || undefined };
  });
}
