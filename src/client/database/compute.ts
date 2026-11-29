import type { DbProperty, DbRow, PropertyConfig, SelectOption } from "../../shared/types";
import { formatNumber as formatLocaleNumber, t } from "../lib/i18n";
import { evaluate, formatDateValue, formatNumberPlain, FormulaError, isDate, isEmptyValue, parseDateString, valueToString, type FValue, type FormulaResult } from "./formula";

// ---------- 値の型 ----------
export interface DateValue {
  start: string;
  end?: string | null;
}
export interface FileValue {
  url: string;
  name: string;
}
export interface LiteUser {
  id: string;
  name: string;
  avatarUrl: string | null;
  color: string;
}
export type UserLookup = (id: string | null | undefined) => LiteUser | undefined;
export type DataLookup = (dbId: string) => { properties: DbProperty[]; rows: DbRow[] } | undefined;

export const asIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" && v ? [v] : []);
export const asFiles = (v: unknown): FileValue[] =>
  Array.isArray(v)
    ? v
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((x) => ({ url: String(x.url ?? ""), name: String(x.name ?? x.url ?? "") }))
        .filter((f) => f.url)
    : [];
export function asDate(v: unknown): DateValue | null {
  if (!v) return null;
  if (typeof v === "string") return v ? { start: v } : null;
  if (typeof v === "object" && typeof (v as DateValue).start === "string" && (v as DateValue).start) return v as DateValue;
  return null;
}

export const optionById = (prop: DbProperty, id: unknown): SelectOption | undefined =>
  typeof id === "string" ? prop.config.options?.find((o) => o.id === id) : undefined;

// ---------- 日付 ----------
const pad = (n: number) => String(n).padStart(2, "0");
export const toISODate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hasTime = (s: string | null | undefined) => !!s && s.length > 10 && s.includes("T");
export const parseDateStr = (s: string | null | undefined): Date | null => (s ? parseDateString(s) : null);
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** 日付文字列 → その日の "YYYY-MM-DD"（ローカル） */
export const dayKey = (s: string | null | undefined): string | null => {
  const d = parseDateStr(s);
  return d ? toISODate(d) : null;
};

export function formatDateStr(s: string, includeTime?: boolean): string {
  const d = parseDateStr(s);
  if (!d) return s;
  return formatDateValue(d, includeTime || hasTime(s) ? "YYYY/MM/DD HH:mm" : "YYYY/MM/DD");
}
export function formatDateValueRange(v: DateValue, includeTime?: boolean): string {
  const a = formatDateStr(v.start, includeTime);
  if (!v.end) return a;
  return `${a} → ${formatDateStr(v.end, includeTime)}`;
}
export function formatTimestamp(ms: number): string {
  return formatDateValue(new Date(ms), "YYYY/MM/DD HH:mm");
}

/** 相対日付（フィルター用） */
export const RELATIVE_DATES: { value: string; label: string }[] = [
  { value: "today", label: t("今日") },
  { value: "tomorrow", label: t("明日") },
  { value: "yesterday", label: t("昨日") },
  { value: "one_week_ago", label: t("1週間前") },
  { value: "one_week_from_now", label: t("1週間後") },
  { value: "one_month_ago", label: t("1ヶ月前") },
  { value: "one_month_from_now", label: t("1ヶ月後") },
];
export function resolveDateFilterValue(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const t = startOfDay(new Date());
  const add = (days: number) => new Date(t.getFullYear(), t.getMonth(), t.getDate() + days);
  switch (v) {
    case "today":
      return t;
    case "tomorrow":
      return add(1);
    case "yesterday":
      return add(-1);
    case "one_week_ago":
      return add(-7);
    case "one_week_from_now":
      return add(7);
    case "one_month_ago":
      return new Date(t.getFullYear(), t.getMonth() - 1, t.getDate());
    case "one_month_from_now":
      return new Date(t.getFullYear(), t.getMonth() + 1, t.getDate());
  }
  const d = parseDateString(v);
  return d ? startOfDay(d) : null;
}

// ---------- 数値 ----------
export function formatNumber(n: number, fmt?: PropertyConfig["numberFormat"]): string {
  if (!Number.isFinite(n)) return formatNumberPlain(n);
  switch (fmt) {
    case "comma":
      return formatLocaleNumber(n, { maximumFractionDigits: 10 });
    case "percent":
      return `${formatLocaleNumber(Math.round(n * 100 * 1e8) / 1e8, { maximumFractionDigits: 8 })}%`;
    case "yen":
      return `${n < 0 ? "-" : ""}¥${formatLocaleNumber(Math.abs(n), { maximumFractionDigits: 2 })}`;
    case "dollar":
      return `${n < 0 ? "-" : ""}$${formatLocaleNumber(Math.abs(n), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    default:
      return formatNumberPlain(n);
  }
}

// ---------- ロールアップ ----------
export type RollupResult =
  | { kind: "list"; target: DbProperty; items: DbRow[]; compute: DbCompute }
  | { kind: "value"; value: FValue; percent?: boolean; format?: PropertyConfig["numberFormat"] }
  | { kind: "error"; error: string }
  | { kind: "loading" };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const flatten = (v: FValue): FValue[] => (Array.isArray(v) ? v.flatMap(flatten) : [v]);

/**
 * 1つのデータベースの値を計算する（数式・ロールアップ・自動プロパティ）。
 * データが変わるたびに作り直す（中身はメモ化）。
 */
export class DbCompute {
  readonly props: DbProperty[];
  readonly propById: Map<string, DbProperty>;
  readonly propByName: Map<string, DbProperty>;
  readonly rows: DbRow[];
  readonly rowById: Map<string, DbRow>;
  readonly titleProp: DbProperty | undefined;
  private memo = new Map<string, FValue>();
  private fmemo = new Map<string, FormulaResult>();
  private rmemo = new Map<string, RollupResult>();
  private evaluating = new Set<string>();

  constructor(
    readonly dbId: string,
    data: { properties: DbProperty[]; rows: DbRow[] },
    private lookup: DataLookup,
    readonly users: UserLookup,
    private registry: Map<string, DbCompute> = new Map(),
  ) {
    this.props = data.properties;
    this.rows = data.rows;
    this.propById = new Map(this.props.map((p) => [p.id, p]));
    this.propByName = new Map(this.props.map((p) => [p.name, p]));
    this.rowById = new Map(this.rows.map((r) => [r.id, r]));
    this.titleProp = this.props.find((p) => p.type === "title");
    this.registry.set(dbId, this);
  }

  /** 関連先データベースの計算器（未取得なら undefined） */
  related(dbId: string | undefined): DbCompute | undefined {
    if (!dbId) return undefined;
    if (dbId === this.dbId) return this;
    const hit = this.registry.get(dbId);
    if (hit) return hit;
    const data = this.lookup(dbId);
    if (!data) return undefined;
    return new DbCompute(dbId, data, this.lookup, this.users, this.registry);
  }

  userName(id: string | null | undefined): string {
    if (!id) return "";
    return this.users(id)?.name ?? t("不明なユーザー");
  }

  /** 数式・検索・並べ替えで使う共通の値 */
  fvalue(row: DbRow, prop: DbProperty): FValue {
    const key = `${row.id}\u0000${prop.id}`;
    if (this.memo.has(key)) return this.memo.get(key)!;
    let v: FValue;
    try {
      v = this.fvalueStrict(row, prop);
    } catch {
      v = null;
    }
    this.memo.set(key, v);
    return v;
  }

  /** 数式から参照されたとき用（エラーを伝播する） */
  private fvalueStrict(row: DbRow, prop: DbProperty): FValue {
    const raw = row.properties[prop.id];
    switch (prop.type) {
      case "title":
        return row.title ?? "";
      case "text":
      case "url":
      case "email":
      case "phone":
        return typeof raw === "string" ? raw : raw == null ? "" : String(raw);
      case "number":
        return typeof raw === "number" ? raw : null;
      case "select":
      case "status":
        return optionById(prop, raw)?.name ?? "";
      case "multi_select":
        return asIds(raw)
          .map((id) => optionById(prop, id)?.name)
          .filter((x): x is string => !!x);
      case "date": {
        const dv = asDate(raw);
        return dv ? parseDateStr(dv.start) : null;
      }
      case "checkbox":
        return raw === true;
      case "person":
        return asIds(raw).map((id) => this.userName(id));
      case "files":
        return asFiles(raw).map((f) => f.name);
      case "relation": {
        const rel = this.related(prop.config.relationDatabaseId);
        return asIds(raw).map((id) => {
          const r = rel?.rowById.get(id);
          return r ? r.title || t("無題") : "";
        });
      }
      case "char_count":
        return row.charCount ?? 0;
      case "created_time":
        return new Date(row.createdAt);
      case "last_edited_time":
        return new Date(row.updatedAt);
      case "created_by":
        return this.userName(row.createdBy);
      case "last_edited_by":
        return this.userName(row.updatedBy);
      case "formula": {
        const r = this.formula(row, prop);
        if (!r.ok) throw new FormulaError(t("「{0}」: {1}", prop.name, r.error));
        return r.value;
      }
      case "rollup":
        return this.rollupValue(this.rollup(row, prop));
    }
    return null;
  }

  formula(row: DbRow, prop: DbProperty): FormulaResult {
    const key = `${row.id}\u0000${prop.id}`;
    const hit = this.fmemo.get(key);
    if (hit) return hit;
    if (this.evaluating.has(key)) return { ok: false, error: t("循環参照しています") };
    this.evaluating.add(key);
    let res: FormulaResult;
    try {
      res = evaluate(prop.config.expression ?? "", {
        prop: (name) => {
          const p = this.propByName.get(name);
          if (!p) throw new FormulaError(t("プロパティ「{0}」が見つかりません", name));
          if (p.id === prop.id) throw new FormulaError(t("自分自身は参照できません"));
          if (p.type === "formula") {
            const k = `${row.id}\u0000${p.id}`;
            if (this.evaluating.has(k)) throw new FormulaError(t("循環参照しています"));
          }
          return this.fvalueStrict(row, p);
        },
      });
    } finally {
      this.evaluating.delete(key);
    }
    this.fmemo.set(key, res);
    return res;
  }

  /** 保存前の数式をプレビュー評価（メモ化しない） */
  preview(row: DbRow | undefined, expression: string, selfId: string): FormulaResult {
    if (!row) return evaluate(expression, { prop: () => null });
    return evaluate(expression, {
      prop: (name) => {
        const p = this.propByName.get(name);
        if (!p) throw new FormulaError(t("プロパティ「{0}」が見つかりません", name));
        if (p.id === selfId) throw new FormulaError(t("自分自身は参照できません"));
        return this.fvalueStrict(row, p);
      },
    });
  }

  rollup(row: DbRow, prop: DbProperty): RollupResult {
    const key = `${row.id}\u0000${prop.id}`;
    const hit = this.rmemo.get(key);
    if (hit) return hit;
    const ek = `rollup\u0000${key}`;
    if (this.evaluating.has(ek)) return { kind: "error", error: t("循環参照しています") };
    this.evaluating.add(ek);
    let res: RollupResult;
    try {
      res = this.computeRollup(row, prop);
    } finally {
      this.evaluating.delete(ek);
    }
    this.rmemo.set(key, res);
    return res;
  }

  private computeRollup(row: DbRow, prop: DbProperty): RollupResult {
    const c = prop.config;
    const relProp = c.rollupRelationPropertyId ? this.propById.get(c.rollupRelationPropertyId) : undefined;
    if (!relProp || relProp.type !== "relation") return { kind: "error", error: t("リレーションを設定してください") };
    if (!relProp.config.relationDatabaseId) return { kind: "error", error: t("リレーション先が未設定です") };
    const rel = this.related(relProp.config.relationDatabaseId);
    if (!rel) return { kind: "loading" };
    const target = c.rollupTargetPropertyId ? rel.propById.get(c.rollupTargetPropertyId) : rel.titleProp;
    if (!target) return { kind: "error", error: t("対象プロパティを設定してください") };
    if (target.type === "rollup" && rel === this && target.id === prop.id) return { kind: "error", error: t("循環参照しています") };
    const items = asIds(row.properties[relProp.id])
      .map((id) => rel.rowById.get(id))
      .filter((r): r is DbRow => !!r);
    const fn = c.rollupFunction ?? "show_original";
    if (fn === "show_original") return { kind: "list", target, items, compute: rel };
    const values = items.map((r) => rel.fvalue(r, target));
    const flat = values.flatMap(flatten);
    const total = items.length;
    const empties = values.filter((v) => isEmptyValue(v) || v === false).length;
    const nums = flat.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const dates = flat.filter((v): v is Date => isDate(v));
    const fmt = target.type === "number" ? target.config.numberFormat : undefined;
    const pct = (n: number) => ({ kind: "value" as const, value: total ? n / total : 0, percent: true });
    switch (fn) {
      case "count":
        return { kind: "value", value: total };
      case "count_values":
        return { kind: "value", value: flat.filter((v) => !isEmptyValue(v) && v !== false).length };
      case "count_unique":
        return { kind: "value", value: new Set(flat.filter((v) => !isEmptyValue(v) && v !== false).map(valueToString)).size };
      case "count_empty":
        return { kind: "value", value: empties };
      case "count_not_empty":
        return { kind: "value", value: total - empties };
      case "percent_empty":
        return pct(empties);
      case "percent_not_empty":
        return pct(total - empties);
      case "sum":
        return { kind: "value", value: nums.reduce((s, n) => s + n, 0), format: fmt };
      case "average":
        return { kind: "value", value: nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : null, format: fmt };
      case "median":
        return { kind: "value", value: nums.length ? median(nums) : null, format: fmt };
      case "min":
        return { kind: "value", value: nums.length ? Math.min(...nums) : null, format: fmt };
      case "max":
        return { kind: "value", value: nums.length ? Math.max(...nums) : null, format: fmt };
      case "range":
        return { kind: "value", value: nums.length ? Math.max(...nums) - Math.min(...nums) : null, format: fmt };
      case "earliest_date":
        return { kind: "value", value: dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null };
      case "latest_date":
        return { kind: "value", value: dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null };
      case "checked":
        return { kind: "value", value: values.filter((v) => v === true).length };
      case "unchecked":
        return { kind: "value", value: values.filter((v) => v !== true).length };
      case "percent_checked":
        return pct(values.filter((v) => v === true).length);
    }
    return { kind: "error", error: t("不明な計算方法です") };
  }

  rollupValue(r: RollupResult): FValue {
    if (r.kind === "value") return r.value;
    if (r.kind === "list") return r.items.map((it) => r.compute.fvalue(it, r.target));
    if (r.kind === "error") throw new FormulaError(r.error);
    return null;
  }

  /** 表示・検索用のプレーンテキスト */
  text(row: DbRow, prop: DbProperty): string {
    const raw = row.properties[prop.id];
    switch (prop.type) {
      case "number":
        return typeof raw === "number" ? formatNumber(raw, prop.config.numberFormat) : "";
      case "date": {
        const dv = asDate(raw);
        return dv ? formatDateValueRange(dv, prop.config.dateIncludeTime) : "";
      }
      case "checkbox":
        return raw === true ? "✓" : "";
      case "created_time":
        return formatTimestamp(row.createdAt);
      case "last_edited_time":
        return formatTimestamp(row.updatedAt);
      case "formula": {
        const r = this.formula(row, prop);
        return r.ok ? valueToString(r.value) : "";
      }
      case "rollup": {
        const r = this.rollup(row, prop);
        if (r.kind === "value") {
          if (typeof r.value === "number") return r.percent ? `${formatNumberPlain(Math.round(r.value * 1000) / 10)}%` : formatNumber(r.value, r.format);
          return valueToString(r.value);
        }
        if (r.kind === "list") return r.items.map((it) => r.compute.text(it, r.target)).filter(Boolean).join(", ");
        return "";
      }
      default:
        return valueToString(this.fvalue(row, prop));
    }
  }

  isEmpty(row: DbRow, prop: DbProperty): boolean {
    if (prop.type === "checkbox") return row.properties[prop.id] !== true;
    if (prop.type === "formula") {
      const r = this.formula(row, prop);
      return !r.ok || isEmptyValue(r.value);
    }
    return isEmptyValue(this.fvalue(row, prop));
  }
}
