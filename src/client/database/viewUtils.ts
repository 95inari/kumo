import type { DbProperty, DbView, ViewType } from "../../shared/types";

/** ビューごとのプロパティ順（propertyOrder にないものは元の順で後ろへ） */
export function orderedProps(view: DbView | undefined, props: DbProperty[]): DbProperty[] {
  const order = view?.config.propertyOrder;
  if (!order?.length) return props;
  const idx = new Map(order.map((id, i) => [id, i]));
  return props
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const ia = idx.get(a.p.id);
      const ib = idx.get(b.p.id);
      if (ia != null && ib != null) return ia - ib;
      if (ia != null) return -1;
      if (ib != null) return 1;
      return a.i - b.i;
    })
    .map((x) => x.p);
}

/** 表示中か（タイトルは常に表示） */
export function isPropVisible(view: DbView | undefined, prop: DbProperty): boolean {
  if (prop.type === "title") return true;
  const cfg = view?.config;
  if (!cfg) return true;
  if (cfg.visibleProperties) return cfg.visibleProperties.includes(prop.id);
  if (cfg.hiddenProperties?.includes(prop.id)) return false;
  // ボード・ギャラリー・リスト・カレンダーは既定で数を絞る
  if (defaultHidden(view!.type, prop)) return false;
  return true;
}

/** カード系ビューで既定では隠すプロパティ（自動プロパティなど） */
function defaultHidden(type: ViewType, prop: DbProperty): boolean {
  if (type === "table") return false;
  return prop.type === "created_time" || prop.type === "last_edited_time" || prop.type === "created_by" || prop.type === "last_edited_by";
}

export function visibleProps(view: DbView | undefined, props: DbProperty[]): DbProperty[] {
  return orderedProps(view, props).filter((p) => isPropVisible(view, p));
}

/**
 * 表示切り替え後の設定。
 * テーブルは非表示リスト（新しいプロパティは表示される）、それ以外は表示リスト（新しいプロパティは隠れる）。
 */
export function visibilityConfig(view: DbView, props: DbProperty[], change: (hidden: Set<string>) => void) {
  const hidden = new Set(props.filter((p) => !isPropVisible(view, p)).map((p) => p.id));
  change(hidden);
  if (view.type === "table") return { hiddenProperties: [...hidden], visibleProperties: null };
  return { visibleProperties: props.filter((p) => p.type !== "title" && !hidden.has(p.id)).map((p) => p.id), hiddenProperties: null };
}
export function toggledVisibility(view: DbView, props: DbProperty[], propId: string, visible: boolean) {
  return visibilityConfig(view, props, (h) => (visible ? h.delete(propId) : h.add(propId)));
}

export const DEFAULT_COL_WIDTH = 200;
export const TITLE_COL_WIDTH = 280;
export const colWidth = (view: DbView | undefined, prop: DbProperty) =>
  view?.config.columnWidths?.[prop.id] ?? (prop.type === "title" ? TITLE_COL_WIDTH : prop.type === "checkbox" ? 120 : DEFAULT_COL_WIDTH);
