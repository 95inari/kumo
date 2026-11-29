import type { DbProperty, DbRow, DbView, FilterOperator, ViewFilter, ViewSort } from "../../shared/types";
import { asDate, asFiles, asIds, parseDateStr, resolveDateFilterValue, startOfDay, toISODate, type DbCompute } from "./compute";
import { isDate, isEmptyValue, valueToString, type FValue } from "./formula";
import { collator, t } from "../lib/i18n";

export type FilterKind = "text" | "number" | "select" | "multi" | "person" | "date" | "checkbox" | "files" | "relation" | "computed";

export function filterKind(prop: DbProperty): FilterKind {
  switch (prop.type) {
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
      return "text";
    case "number":
    case "char_count":
      return "number";
    case "select":
    case "status":
      return "select";
    case "multi_select":
      return "multi";
    case "person":
    case "created_by":
    case "last_edited_by":
      return "person";
    case "date":
    case "created_time":
    case "last_edited_time":
      return "date";
    case "checkbox":
      return "checkbox";
    case "files":
      return "files";
    case "relation":
      return "relation";
    default:
      return "computed";
  }
}

const OPS: Record<FilterKind, FilterOperator[]> = {
  text: ["contains", "not_contains", "equals", "not_equals", "starts_with", "ends_with", "is_empty", "is_not_empty"],
  number: ["equals", "not_equals", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"],
  select: ["equals", "not_equals", "is_empty", "is_not_empty"],
  multi: ["contains", "not_contains", "is_empty", "is_not_empty"],
  person: ["contains", "not_contains", "is_empty", "is_not_empty"],
  date: ["equals", "before", "after", "on_or_before", "on_or_after", "is_empty", "is_not_empty"],
  checkbox: ["is_checked", "is_not_checked"],
  files: ["is_empty", "is_not_empty"],
  relation: ["contains", "not_contains", "is_empty", "is_not_empty"],
  computed: ["contains", "not_contains", "equals", "not_equals", "gt", "gte", "lt", "lte", "is_checked", "is_not_checked", "is_empty", "is_not_empty"],
};

export const operatorsFor = (prop: DbProperty) => OPS[filterKind(prop)];
export const defaultOperator = (prop: DbProperty): FilterOperator => OPS[filterKind(prop)][0];
export const needsValue = (op: FilterOperator) => !["is_empty", "is_not_empty", "is_checked", "is_not_checked"].includes(op);

export function operatorLabel(op: FilterOperator, kind: FilterKind): string {
  if (kind === "number" || (kind === "computed" && ["gt", "gte", "lt", "lte"].includes(op))) {
    const m: Partial<Record<FilterOperator, string>> = { equals: "＝", not_equals: "≠", gt: "＞", gte: "≧", lt: "＜", lte: "≦" }; // i18n-ignore（記号）
    if (m[op]) return m[op]!;
  }
  if (kind === "date") {
    const m: Partial<Record<FilterOperator, string>> = {
      equals: t("が次の日付"),
      before: t("が次より前"),
      after: t("が次より後"),
      on_or_before: t("が次の日付以前"),
      on_or_after: t("が次の日付以降"),
    };
    if (m[op]) return m[op]!;
  }
  const labels: Record<FilterOperator, string> = {
    equals: t("が次と一致"),
    not_equals: t("が次と一致しない"),
    contains: t("を含む"),
    not_contains: t("を含まない"),
    starts_with: t("で始まる"),
    ends_with: t("で終わる"),
    is_empty: t("が空"),
    is_not_empty: t("が空ではない"),
    gt: "＞", // i18n-ignore（記号）
    gte: "≧",
    lt: "＜", // i18n-ignore（記号）
    lte: "≦",
    before: t("より前"),
    after: t("より後"),
    on_or_before: t("以前"),
    on_or_after: t("以降"),
    is_checked: t("がチェックあり"),
    is_not_checked: t("がチェックなし"),
  };
  return labels[op];
}

export const ME = "__me__";

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

function textMatch(op: FilterOperator, actual: string, expected: string): boolean {
  const a = norm(actual);
  const e = norm(expected);
  switch (op) {
    case "equals":
      return a === e;
    case "not_equals":
      return a !== e;
    case "contains":
      return a.includes(e);
    case "not_contains":
      return !a.includes(e);
    case "starts_with":
      return a.startsWith(e);
    case "ends_with":
      return a.endsWith(e);
    case "is_empty":
      return a.trim() === "";
    case "is_not_empty":
      return a.trim() !== "";
  }
  return true;
}

function numMatch(op: FilterOperator, actual: number | null, expected: number): boolean {
  if (op === "is_empty") return actual == null;
  if (op === "is_not_empty") return actual != null;
  if (actual == null) return op === "not_equals";
  switch (op) {
    case "equals":
      return actual === expected;
    case "not_equals":
      return actual !== expected;
    case "gt":
      return actual > expected;
    case "gte":
      return actual >= expected;
    case "lt":
      return actual < expected;
    case "lte":
      return actual <= expected;
  }
  return true;
}

function dateMatch(op: FilterOperator, start: Date | null, end: Date | null, expected: Date | null): boolean {
  if (op === "is_empty") return !start;
  if (op === "is_not_empty") return !!start;
  if (!start) return false;
  if (!expected) return true;
  const s = startOfDay(start).getTime();
  const e = startOfDay(end ?? start).getTime();
  const x = expected.getTime();
  switch (op) {
    case "equals":
      return s <= x && x <= e;
    case "before":
      return s < x;
    case "after":
      return e > x;
    case "on_or_before":
      return s <= x;
    case "on_or_after":
      return e >= x;
  }
  return true;
}

function idsMatch(op: FilterOperator, ids: string[], expected: unknown): boolean {
  if (op === "is_empty") return ids.length === 0;
  if (op === "is_not_empty") return ids.length > 0;
  const want = Array.isArray(expected) ? expected.map(String) : typeof expected === "string" && expected ? [expected] : [];
  if (!want.length) return true;
  const has = want.some((w) => ids.includes(w));
  if (op === "contains" || op === "equals") return has;
  if (op === "not_contains" || op === "not_equals") return !has;
  return true;
}

function computedMatch(op: FilterOperator, v: FValue, expected: unknown): boolean {
  if (op === "is_empty") return isEmptyValue(v);
  if (op === "is_not_empty") return !isEmptyValue(v);
  if (op === "is_checked") return v === true;
  if (op === "is_not_checked") return v !== true;
  if (expected === undefined || expected === null || expected === "") return true;
  if (["gt", "gte", "lt", "lte"].includes(op)) {
    if (isDate(v)) {
      const d = resolveDateFilterValue(expected);
      if (!d) return true;
      const t = v.getTime();
      const x = d.getTime();
      return op === "gt" ? t > x : op === "gte" ? t >= x : op === "lt" ? t < x : t <= x;
    }
    const n = typeof v === "number" ? v : Number(valueToString(v));
    const x = Number(expected);
    if (!Number.isFinite(n) || !Number.isFinite(x)) return false;
    return numMatch(op, n, x);
  }
  if (typeof v === "number" && (op === "equals" || op === "not_equals")) {
    const x = Number(expected);
    if (Number.isFinite(x)) return op === "equals" ? v === x : v !== x;
  }
  return textMatch(op, valueToString(v), String(expected));
}

export function matchFilter(row: DbRow, f: ViewFilter, compute: DbCompute, meId: string | null): boolean {
  const prop = compute.propById.get(f.propertyId);
  if (!prop) return true;
  const kind = filterKind(prop);
  const op = f.operator;
  const raw = row.properties[prop.id];
  // 値が未入力のフィルターは無視
  if (needsValue(op) && (f.value === undefined || f.value === null || f.value === "" || (Array.isArray(f.value) && !f.value.length))) return true;
  switch (kind) {
    case "text":
      return textMatch(op, prop.type === "title" ? row.title : typeof raw === "string" ? raw : "", String(f.value ?? ""));
    case "number": {
      const x = Number(f.value);
      if (needsValue(op) && !Number.isFinite(x)) return true;
      return numMatch(op, typeof raw === "number" ? raw : null, x);
    }
    case "select":
      return idsMatch(op, typeof raw === "string" && raw ? [raw] : [], f.value);
    case "multi":
      return idsMatch(op, asIds(raw), f.value);
    case "relation":
      return idsMatch(op, asIds(raw), f.value);
    case "person": {
      const ids = prop.type === "created_by" ? (row.createdBy ? [row.createdBy] : []) : prop.type === "last_edited_by" ? (row.updatedBy ? [row.updatedBy] : []) : asIds(raw);
      const want = (Array.isArray(f.value) ? f.value : [f.value]).map((v) => (v === ME ? meId : v)).filter((v): v is string => typeof v === "string" && !!v);
      return idsMatch(op, ids, want);
    }
    case "date": {
      let start: Date | null = null;
      let end: Date | null = null;
      if (prop.type === "created_time") start = new Date(row.createdAt);
      else if (prop.type === "last_edited_time") start = new Date(row.updatedAt);
      else {
        const dv = asDate(raw);
        start = dv ? parseDateStr(dv.start) : null;
        end = dv?.end ? parseDateStr(dv.end) : null;
      }
      return dateMatch(op, start, end, resolveDateFilterValue(f.value));
    }
    case "checkbox":
      return op === "is_checked" ? raw === true : raw !== true;
    case "files": {
      const n = asFiles(raw).length;
      return op === "is_empty" ? n === 0 : n > 0;
    }
    case "computed": {
      if (prop.type === "formula") {
        const r = compute.formula(row, prop);
        if (!r.ok) return op === "is_empty";
        return computedMatch(op, r.value, f.value);
      }
      return computedMatch(op, compute.fvalue(row, prop), f.value);
    }
  }
  return true;
}

// ---------- 並べ替え ----------
function sortValue(row: DbRow, prop: DbProperty, compute: DbCompute): number | string | null {
  const raw = row.properties[prop.id];
  switch (prop.type) {
    case "select":
    case "status": {
      const i = prop.config.options?.findIndex((o) => o.id === raw) ?? -1;
      return i >= 0 ? i : null;
    }
    case "number":
      return typeof raw === "number" ? raw : null;
    case "checkbox":
      return raw === true ? 1 : 0;
    case "date": {
      const dv = asDate(raw);
      const d = dv ? parseDateStr(dv.start) : null;
      return d ? d.getTime() : null;
    }
    case "created_time":
      return row.createdAt;
    case "last_edited_time":
      return row.updatedAt;
    case "title":
      return row.title?.trim() ? row.title : null;
  }
  const v = compute.fvalue(row, prop);
  if (isEmptyValue(v)) return null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isDate(v)) return v.getTime();
  return valueToString(v);
}

export function compareRows(a: DbRow, b: DbRow, sorts: ViewSort[], compute: DbCompute, cache?: Map<string, number | string | null>): number {
  for (const s of sorts) {
    const prop = compute.propById.get(s.propertyId);
    if (!prop) continue;
    const get = (r: DbRow) => {
      const k = `${r.id}\u0000${prop.id}`;
      if (cache?.has(k)) return cache.get(k)!;
      const v = sortValue(r, prop, compute);
      cache?.set(k, v);
      return v;
    };
    const va = get(a);
    const vb = get(b);
    if (va === vb) continue;
    // 空は常に末尾
    if (va == null) return 1;
    if (vb == null) return -1;
    let c: number;
    if (typeof va === "number" && typeof vb === "number") c = va - vb;
    else c = collator.compare(String(va), String(vb));
    if (c !== 0) return s.direction === "desc" ? -c : c;
  }
  return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0;
}

/** ビューのフィルター・並べ替え・検索を適用 */
export function applyView(rows: DbRow[], view: DbView | undefined, compute: DbCompute, opts: { search?: string; meId?: string | null } = {}): DbRow[] {
  const cfg = view?.config ?? {};
  const filters = (cfg.filters ?? []).filter((f) => compute.propById.has(f.propertyId));
  let out = rows;
  if (filters.length) {
    const mode = cfg.filterMode ?? "and";
    out = out.filter((r) =>
      mode === "or" ? filters.some((f) => matchFilter(r, f, compute, opts.meId ?? null)) : filters.every((f) => matchFilter(r, f, compute, opts.meId ?? null)),
    );
  }
  const q = opts.search?.trim();
  if (q) {
    const nq = norm(q);
    out = out.filter((r) => {
      if (norm(r.title ?? "").includes(nq)) return true;
      for (const p of compute.props) {
        if (p.type === "title" || p.type === "files" || p.type === "checkbox") continue;
        if (norm(compute.text(r, p)).includes(nq)) return true;
      }
      return false;
    });
  }
  const sorts = (cfg.sorts ?? []).filter((s) => compute.propById.has(s.propertyId));
  if (sorts.length) {
    const cache = new Map<string, number | string | null>();
    out = [...out].sort((a, b) => compareRows(a, b, sorts, compute, cache));
  }
  return out;
}

/** フィルター条件から新規行の初期値を作る（AND のとき） */
export function defaultsFromFilters(view: DbView | undefined, compute: DbCompute, meId: string | null): { title?: string; properties: Record<string, unknown> } {
  const out: { title?: string; properties: Record<string, unknown> } = { properties: {} };
  const cfg = view?.config;
  const filters = cfg?.filters ?? [];
  if (!filters.length || (cfg?.filterMode === "or" && filters.length > 1)) return out;
  for (const f of filters) {
    const prop = compute.propById.get(f.propertyId);
    if (!prop) continue;
    const v = f.value;
    switch (prop.type) {
      case "select":
      case "status":
        if (f.operator === "equals" && typeof v === "string" && v) out.properties[prop.id] = v;
        break;
      case "multi_select":
      case "relation":
        if (f.operator === "contains" && typeof v === "string" && v) out.properties[prop.id] = [v];
        break;
      case "person":
        if (f.operator === "contains" && typeof v === "string" && v) {
          const id = v === ME ? meId : v;
          if (id) out.properties[prop.id] = [id];
        }
        break;
      case "checkbox":
        if (f.operator === "is_checked") out.properties[prop.id] = true;
        break;
      case "number":
        if (f.operator === "equals" && Number.isFinite(Number(v)) && v !== "") out.properties[prop.id] = Number(v);
        break;
      case "text":
      case "url":
      case "email":
      case "phone":
        if ((f.operator === "equals" || f.operator === "contains" || f.operator === "starts_with") && typeof v === "string" && v) out.properties[prop.id] = v;
        break;
      case "title":
        if ((f.operator === "equals" || f.operator === "contains" || f.operator === "starts_with") && typeof v === "string" && v) out.title = v;
        break;
      case "date":
        if (["equals", "on_or_before", "on_or_after"].includes(f.operator)) {
          const d = resolveDateFilterValue(v);
          if (d) out.properties[prop.id] = { start: toISODate(d), end: null };
        }
        break;
    }
  }
  return out;
}
