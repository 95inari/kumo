import type { DbProperty, DbRow, PropertyType, SelectOption } from "../../../shared/types";
import { asIds, optionById, type DbCompute } from "../compute";
import { collator, t } from "../../lib/i18n";

export const NONE = "__none__";
/** タイムラインでグループ化できる型 */
export const TL_GROUPABLE: PropertyType[] = ["status", "select", "multi_select", "person", "relation", "checkbox"];

export interface TlGroup {
  key: string;
  kind: "option" | "person" | "relation" | "checkbox" | "none" | "all";
  option?: SelectOption;
  label: string;
  rowIds: string[];
}

/** 行がどのグループに入るか（複数値なら複数のグループ） */
export function groupKeysOf(row: DbRow, prop: DbProperty): string[] {
  const raw = row.properties[prop.id];
  switch (prop.type) {
    case "select":
    case "status":
      return optionById(prop, raw) ? [raw as string] : [NONE];
    case "multi_select": {
      const ids = asIds(raw).filter((id) => optionById(prop, id));
      return ids.length ? [...new Set(ids)] : [NONE];
    }
    case "person":
    case "relation": {
      const ids = asIds(raw);
      return ids.length ? [...new Set(ids)] : [NONE];
    }
    case "checkbox":
      return [raw === true ? "true" : "false"];
  }
  return [NONE];
}

/** グループに新しく作る行の値 */
export function initialGroupValue(prop: DbProperty, key: string): unknown {
  if (key === NONE) return undefined;
  if (prop.type === "checkbox") return key === "true" ? true : undefined;
  if (prop.type === "multi_select" || prop.type === "person" || prop.type === "relation") return [key];
  return key;
}

export function buildGroups(rows: DbRow[], prop: DbProperty | undefined, compute: DbCompute, hideEmpty?: boolean): TlGroup[] {
  if (!prop) return [{ key: "all", kind: "all", label: "", rowIds: rows.map((r) => r.id) }];
  const map = new Map<string, string[]>();
  for (const r of rows) for (const k of groupKeysOf(r, prop)) map.set(k, [...(map.get(k) ?? []), r.id]);
  const list: TlGroup[] = [];
  if (prop.type === "checkbox") {
    list.push({ key: "false", kind: "checkbox", label: t("チェックなし"), rowIds: map.get("false") ?? [] });
    list.push({ key: "true", kind: "checkbox", label: t("チェックあり"), rowIds: map.get("true") ?? [] });
  } else if (prop.type === "person") {
    const ids = [...map.keys()].filter((k) => k !== NONE);
    ids.sort((a, b) => collator.compare(compute.userName(a), compute.userName(b)));
    for (const id of ids) list.push({ key: id, kind: "person", label: compute.userName(id), rowIds: map.get(id) ?? [] });
  } else if (prop.type === "relation") {
    const rel = compute.related(prop.config.relationDatabaseId);
    const ids = [...map.keys()].filter((k) => k !== NONE);
    const order = (id: string) => rel?.rowById.get(id)?.sortKey ?? "￿";
    ids.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    for (const id of ids) {
      const r = rel?.rowById.get(id);
      list.push({ key: id, kind: "relation", label: r ? r.title || t("無題") : rel ? t("（削除済み）") : "…", rowIds: map.get(id) ?? [] });
    }
  } else {
    for (const o of prop.config.options ?? []) list.push({ key: o.id, kind: "option", option: o, label: o.name, rowIds: map.get(o.id) ?? [] });
  }
  if (prop.type !== "checkbox") {
    const none = map.get(NONE) ?? [];
    if (none.length)
      list.push({ key: NONE, kind: "none", label: prop.type === "person" ? t("担当なし") : t("{0}なし", prop.name), rowIds: none });
  }
  return hideEmpty ? list.filter((g) => g.rowIds.length > 0) : list;
}
