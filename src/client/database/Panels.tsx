import { useEffect, useState } from "react";
import clsx from "clsx";
import { Check, Eye, EyeOff, GripVertical, Plus, Trash, X } from "lucide-react";
import type { DbProperty, DbView, FilterOperator, ViewFilter, ViewSort } from "../../shared/types";
import { Popover, Toggle } from "../components/ui";
import { RELATIVE_DATES } from "./compute";
import { defaultOperator, filterKind, ME, needsValue, operatorLabel, operatorsFor } from "./filters";
import { PropIcon, VIEW_TYPES } from "./meta";
import { AddPropertyMenu } from "./PropertyMenu";
import { orderedProps, isPropVisible, visibilityConfig } from "./viewUtils";
import { randomId, useDb } from "./useDatabase";
import { useDebouncedCallback } from "./hooks";
import { OptionTag } from "./PropertyValue";
import { t } from "../lib/i18n";

const selCls = "input py-1 px-1.5 text-[13px] w-auto min-w-0";

// ======================================================================
// フィルター
// ======================================================================
function DebouncedInput({ value, onChange, type = "text", placeholder }: { value: string; onChange: (v: string) => void; type?: string; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const push = useDebouncedCallback(onChange, 450);
  return (
    <input
      className={clsx(selCls, "flex-1 min-w-[80px]")}
      type={type}
      inputMode={type === "number" ? "decimal" : undefined}
      value={v}
      placeholder={placeholder ?? t("値")}
      onChange={(e) => {
        setV(e.target.value);
        push(e.target.value);
      }}
    />
  );
}

interface PickItem {
  id: string;
  label: string;
  color?: string;
}

/** 選択肢を複数選べるフィルターの値（いずれかに一致）。以前の 1 つだけの値もそのまま扱う */
function MultiPick({ items, value, placeholder, dot, onChange }: { items: PickItem[]; value: unknown; placeholder: string; dot?: boolean; onChange: (v: string[] | null) => void }) {
  const selected = Array.isArray(value) ? value.map(String) : typeof value === "string" && value ? [value] : [];
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [q, setQ] = useState("");
  const byId = new Map(items.map((o) => [o.id, o]));
  const shown = q ? items.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : items;
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    onChange(next.length ? next : null);
  };
  const tag = (o: PickItem | undefined, id: string) =>
    o?.color !== undefined ? (
      <OptionTag key={id} name={o.label} color={o.color} dot={dot} />
    ) : (
      <span key={id} className="truncate">
        {o?.label ?? t("（削除済み）")}
      </span>
    );
  return (
    <>
      <button
        type="button"
        className={clsx(selCls, "flex-1 min-w-[120px] flex items-center gap-1 overflow-hidden text-left")}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        {selected.length ? (
          <span className="flex items-center gap-1 min-w-0 overflow-hidden">
            {selected.slice(0, 3).map((id) => tag(byId.get(id), id))}
            {selected.length > 3 && <span className="text-[12px] text-faint shrink-0">{t("ほか {0}", selected.length - 3)}</span>}
          </span>
        ) : (
          <span className="text-faint">{placeholder}</span>
        )}
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          open
          onClose={() => {
            setAnchor(null);
            setQ("");
          }}
        >
          <div className="w-[240px] p-1 text-sm">
            {items.length > 8 && <input className="input py-1 mb-1" autoFocus placeholder={t("検索")} value={q} onChange={(e) => setQ(e.target.value)} />}
            <div className="text-[11px] text-faint px-2 pt-0.5 pb-1">{t("複数選ぶと、どれかに一致する行が対象になります")}</div>
            <div className="max-h-[260px] overflow-auto scrollbar-thin">
              {shown.map((o) => {
                const on = selected.includes(o.id);
                return (
                  <button key={o.id} type="button" className="menu-item w-full" onClick={() => toggle(o.id)}>
                    <span
                      className={clsx(
                        "h-4 w-4 shrink-0 rounded border flex items-center justify-center",
                        on ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-c",
                      )}
                    >
                      {on && <Check size={12} />}
                    </span>
                    <span className="min-w-0 flex">{tag(o, o.id)}</span>
                  </button>
                );
              })}
              {!shown.length && <div className="px-2 py-2 text-faint text-xs">{t("見つかりません")}</div>}
            </div>
            {selected.length > 0 && (
              <button type="button" className="menu-item w-full text-soft" onClick={() => onChange(null)}>
                <X size={14} /> {t("選択をすべて外す")}
              </button>
            )}
          </div>
        </Popover>
      )}
    </>
  );
}

function FilterValue({ filter, prop, onChange }: { filter: ViewFilter; prop: DbProperty; onChange: (v: unknown) => void }) {
  const db = useDb();
  const kind = filterKind(prop);
  if (!needsValue(filter.operator)) return <div className="flex-1" />;
  const v = filter.value;
  switch (kind) {
    case "select":
    case "multi":
      return (
        <MultiPick
          items={(prop.config.options ?? []).map((o) => ({ id: o.id, label: o.name, color: o.color }))}
          value={v}
          dot={prop.type === "status"}
          placeholder={t("オプションを選択")}
          onChange={onChange}
        />
      );
    case "person":
      return (
        <MultiPick
          items={[...(db.meId ? [{ id: ME, label: t("自分") }] : []), ...db.users.map((u) => ({ id: u.id, label: u.name }))]}
          value={v}
          placeholder={t("ユーザーを選択")}
          onChange={onChange}
        />
      );
    case "relation": {
      const rel = db.compute.related(prop.config.relationDatabaseId);
      return (
        <MultiPick
          items={(rel?.rows ?? []).slice(0, 300).map((r) => ({ id: r.id, label: r.title || t("無題") }))}
          value={v}
          placeholder={t("ページを選択")}
          onChange={onChange}
        />
      );
    }
    case "date": {
      const isRel = typeof v === "string" && RELATIVE_DATES.some((r) => r.value === v);
      const mode = isRel ? (v as string) : "exact";
      return (
        <div className="flex-1 flex gap-1 min-w-0">
          <select
            className={clsx(selCls, "shrink-0")}
            value={mode}
            onChange={(e) => onChange(e.target.value === "exact" ? new Date().toISOString().slice(0, 10) : e.target.value)}
          >
            {RELATIVE_DATES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
            <option value="exact">{t("日付を指定")}</option>
          </select>
          {!isRel && <input type="date" className={clsx(selCls, "flex-1")} value={typeof v === "string" ? v.slice(0, 10) : ""} onChange={(e) => onChange(e.target.value || null)} />}
        </div>
      );
    }
    case "number":
      return <DebouncedInput type="number" value={v == null ? "" : String(v)} onChange={(s) => onChange(s === "" ? null : Number(s))} />;
    default:
      return <DebouncedInput value={v == null ? "" : String(v)} onChange={(s) => onChange(s)} />;
  }
}

export function FilterPanel({ view }: { view: DbView }) {
  const db = useDb();
  const filters = view.config.filters ?? [];
  const mode = view.config.filterMode ?? "and";
  const props = orderedProps(view, db.data.properties);
  const save = (next: ViewFilter[]) => void db.actions.updateView(view.id, { config: { filters: next } });
  const patch = (id: string, p: Partial<ViewFilter>) => save(filters.map((f) => (f.id === id ? { ...f, ...p } : f)));
  const add = () => {
    const prop = props.find((p) => p.type !== "title") ?? props[0];
    if (!prop) return;
    save([...filters, { id: randomId(), propertyId: prop.id, operator: defaultOperator(prop) }]);
  };
  const readOnly = !db.canEdit;
  return (
    <div className="p-2 w-[min(560px,calc(100vw-16px))] text-sm">
      {filters.length === 0 && <div className="px-1 py-2 text-faint text-[13px]">{t("フィルターはまだありません。条件に合う行だけを表示できます。")}</div>}
      <div className="space-y-1.5">
        {filters.map((f, i) => {
          const prop = db.compute.propById.get(f.propertyId);
          return (
            <div key={f.id} className={clsx("flex items-center gap-1 flex-wrap sm:flex-nowrap", readOnly && "pointer-events-none opacity-80")}>
              <div className="w-[64px] shrink-0 text-[13px] text-soft">
                {i === 0 ? (
                  t("条件")
                ) : i === 1 ? (
                  <select className={clsx(selCls, "w-full")} value={mode} onChange={(e) => void db.actions.updateView(view.id, { config: { filterMode: e.target.value as "and" | "or" } })}>
                    <option value="and">{t("かつ")}</option>
                    <option value="or">{t("または")}</option>
                  </select>
                ) : (
                  <span className="px-1.5">{mode === "and" ? t("かつ") : t("または")}</span>
                )}
              </div>
              <select
                className={clsx(selCls, "max-w-[150px]")}
                value={f.propertyId}
                onChange={(e) => {
                  const p = db.compute.propById.get(e.target.value);
                  if (p) patch(f.id, { propertyId: p.id, operator: defaultOperator(p), value: undefined });
                }}
              >
                {props.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {!prop && <option value={f.propertyId}>{t("（削除済み）")}</option>}
              </select>
              {prop && (
                <>
                  <select className={clsx(selCls, "max-w-[150px]")} value={f.operator} onChange={(e) => patch(f.id, { operator: e.target.value as FilterOperator })}>
                    {operatorsFor(prop).map((op) => (
                      <option key={op} value={op}>
                        {operatorLabel(op, filterKind(prop))}
                      </option>
                    ))}
                  </select>
                  <FilterValue filter={f} prop={prop} onChange={(value) => patch(f.id, { value: value ?? undefined })} />
                </>
              )}
              <button type="button" className="btn btn-ghost p-1 shrink-0" aria-label={t("フィルターを削除")} onClick={() => save(filters.filter((x) => x.id !== f.id))}>
                <Trash size={14} className="text-soft" />
              </button>
            </div>
          );
        })}
      </div>
      {!readOnly && (
        <div className="flex items-center justify-between mt-2">
          <button type="button" className="btn btn-ghost text-soft text-[13px] px-2" onClick={add}>
            <Plus size={14} /> {t("フィルターを追加")}
          </button>
          {filters.length > 0 && (
            <button type="button" className="btn btn-ghost text-soft text-[13px] px-2" onClick={() => save([])}>
              {t("すべて削除")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ======================================================================
// 並べ替え
// ======================================================================
export function SortPanel({ view }: { view: DbView }) {
  const db = useDb();
  const sorts = view.config.sorts ?? [];
  const props = orderedProps(view, db.data.properties);
  const [drag, setDrag] = useState<number | null>(null);
  const save = (next: ViewSort[]) => void db.actions.updateView(view.id, { config: { sorts: next } });
  const add = () => {
    const used = new Set(sorts.map((s) => s.propertyId));
    const prop = props.find((p) => !used.has(p.id));
    if (prop) save([...sorts, { propertyId: prop.id, direction: "asc" }]);
  };
  const readOnly = !db.canEdit;
  return (
    <div className="p-2 w-[min(420px,calc(100vw-16px))] text-sm">
      {sorts.length === 0 && <div className="px-1 py-2 text-faint text-[13px]">{t("並べ替えはまだありません。手動の並び順で表示しています。")}</div>}
      <div className="space-y-1.5">
        {sorts.map((s, i) => (
          <div
            key={`${s.propertyId}-${i}`}
            className={clsx("flex items-center gap-1", readOnly && "pointer-events-none opacity-80", drag === i && "opacity-50")}
            draggable={!readOnly}
            onDragStart={(e) => {
              setDrag(i);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/x-kumo-sort", String(i));
            }}
            onDragOver={(e) => drag != null && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (drag == null || drag === i) return;
              const xs = [...sorts];
              const [m] = xs.splice(drag, 1);
              xs.splice(i, 0, m);
              save(xs);
              setDrag(null);
            }}
            onDragEnd={() => setDrag(null)}
          >
            <GripVertical size={14} className="text-faint cursor-grab shrink-0" />
            <select
              className={clsx(selCls, "flex-1")}
              value={s.propertyId}
              onChange={(e) => save(sorts.map((x, j) => (j === i ? { ...x, propertyId: e.target.value } : x)))}
            >
              {props.map((p) => (
                <option key={p.id} value={p.id} disabled={p.id !== s.propertyId && sorts.some((x) => x.propertyId === p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
            <select className={selCls} value={s.direction} onChange={(e) => save(sorts.map((x, j) => (j === i ? { ...x, direction: e.target.value as "asc" | "desc" } : x)))}>
              <option value="asc">{t("昇順")}</option>
              <option value="desc">{t("降順")}</option>
            </select>
            <button type="button" className="btn btn-ghost p-1 shrink-0" aria-label={t("並べ替えを削除")} onClick={() => save(sorts.filter((_, j) => j !== i))}>
              <X size={14} className="text-soft" />
            </button>
          </div>
        ))}
      </div>
      {!readOnly && (
        <div className="flex items-center justify-between mt-2">
          <button type="button" className="btn btn-ghost text-soft text-[13px] px-2" onClick={add} disabled={sorts.length >= props.length}>
            <Plus size={14} /> {t("並べ替えを追加")}
          </button>
          {sorts.length > 0 && (
            <button type="button" className="btn btn-ghost text-soft text-[13px] px-2" onClick={() => save([])}>
              <Trash size={14} /> {t("並べ替えを削除")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ======================================================================
// プロパティの表示/非表示・並び順
// ======================================================================
export function PropertiesPanel({ view }: { view: DbView }) {
  const db = useDb();
  const props = orderedProps(view, db.data.properties);
  const [drag, setDrag] = useState<string | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const [q, setQ] = useState("");
  const readOnly = !db.canEdit;
  const shown = props.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const setVisible = (pid: string, visible: boolean) =>
    void db.actions.updateView(view.id, { config: visibilityConfig(view, db.data.properties, (h) => (visible ? h.delete(pid) : h.add(pid))) });
  const setAll = (visible: boolean) =>
    void db.actions.updateView(view.id, {
      config: visibilityConfig(view, db.data.properties, (h) => {
        for (const p of db.data.properties) if (p.type !== "title") visible ? h.delete(p.id) : h.add(p.id);
      }),
    });
  const move = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const ids = props.map((p) => p.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    ids.splice(from, 1);
    ids.splice(to, 0, fromId);
    void db.actions.updateView(view.id, { config: { propertyOrder: ids } });
  };
  return (
    <div className="p-1 w-[280px] text-sm">
      <div className="p-1">
        <input className="input py-1 text-[13px]" placeholder={t("プロパティを検索")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="flex items-center justify-between px-2 py-1 text-[11px] text-faint">
        <span>{t("このビューのプロパティ")}</span>
        {!readOnly && (
          <span className="flex gap-2">
            <button type="button" className="hover:underline" onClick={() => setAll(true)}>
              {t("すべて表示")}
            </button>
            <button type="button" className="hover:underline" onClick={() => setAll(false)}>
              {t("すべて非表示")}
            </button>
          </span>
        )}
      </div>
      <div className="max-h-[360px] overflow-auto scrollbar-thin">
        {shown.map((p) => {
          const visible = isPropVisible(view, p);
          return (
            <div
              key={p.id}
              className={clsx("menu-item py-1 group/p", drag === p.id && "opacity-50")}
              draggable={!readOnly && !q}
              onDragStart={(e) => {
                setDrag(p.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/x-kumo-prop", p.id);
              }}
              onDragOver={(e) => drag && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) move(drag, p.id);
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
            >
              {!readOnly && !q && <GripVertical size={12} className="text-faint cursor-grab -ml-1 shrink-0" />}
              <PropIcon type={p.type} />
              <span className={clsx("flex-1 truncate", !visible && "text-faint")}>{p.name}</span>
              {p.type === "title" ? (
                <span className="text-[11px] text-faint">{t("常に表示")}</span>
              ) : (
                <button
                  type="button"
                  className="p-0.5 rounded hover-bg"
                  disabled={readOnly}
                  aria-label={visible ? t("非表示にする") : t("表示する")}
                  onClick={() => setVisible(p.id, !visible)}
                >
                  {visible ? <Eye size={15} className="text-soft" /> : <EyeOff size={15} className="text-faint" />}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {!readOnly && (
        <>
          <div className="my-1 border-t border-c" />
          <button type="button" className="menu-item text-soft" onClick={(e) => setAddAnchor(e.currentTarget)}>
            <Plus size={14} /> {t("プロパティを追加")}
          </button>
          <Popover anchor={addAnchor} open={!!addAnchor} onClose={() => setAddAnchor(null)} placement="right-start">
            <AddPropertyMenu onCreated={() => setAddAnchor(null)} />
          </Popover>
        </>
      )}
    </div>
  );
}

// ======================================================================
// グループ（ボード）
// ======================================================================
export const GROUPABLE: DbProperty["type"][] = ["status", "select", "multi_select", "checkbox", "person"];

export function GroupPanel({ view }: { view: DbView }) {
  const db = useDb();
  const props = db.data.properties.filter((p) => GROUPABLE.includes(p.type));
  const readOnly = !db.canEdit;
  return (
    <div className="p-1 w-[260px] text-sm">
      <div className="px-2 py-1 text-[11px] text-faint">{t("グループ化するプロパティ")}</div>
      {props.map((p) => (
        <button
          type="button"
          key={p.id}
          disabled={readOnly}
          className="menu-item py-1"
          onClick={() => void db.actions.updateView(view.id, { config: { groupBy: p.id } })}
        >
          <PropIcon type={p.type} />
          <span className="flex-1 truncate">{p.name}</span>
          {view.config.groupBy === p.id && <Check size={14} />}
        </button>
      ))}
      {!props.length && <div className="px-2 py-2 text-[13px] text-faint">{t("ステータス・セレクト・チェックボックスなどのプロパティを追加してください")}</div>}
      <div className="my-1 border-t border-c" />
      <label className="flex items-center justify-between gap-2 px-2 py-1">
        <span>{t("空のグループを非表示")}</span>
        <Toggle checked={!!view.config.hideEmptyGroups} disabled={readOnly} onChange={(v) => void db.actions.updateView(view.id, { config: { hideEmptyGroups: v } })} />
      </label>
    </div>
  );
}

// ======================================================================
// レイアウト（ビューの種類と種類ごとの設定）
// ======================================================================
export function LayoutPanel({ view }: { view: DbView }) {
  const db = useDb();
  const readOnly = !db.canEdit;
  const set = (config: Parameters<typeof db.actions.updateView>[1]["config"]) => void db.actions.updateView(view.id, { config });
  const fileProps = db.data.properties.filter((p) => p.type === "files");
  const dateProps = db.data.properties.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "last_edited_time");
  return (
    <div className={clsx("p-2 w-[300px] text-sm space-y-2", readOnly && "pointer-events-none opacity-80")}>
      <div className="grid grid-cols-5 gap-1">
        {VIEW_TYPES.map((vt) => (
          <button
            type="button"
            key={vt.type}
            className={clsx(
              "flex flex-col items-center gap-1 rounded-md border py-2 text-[11px]",
              view.type === vt.type ? "border-[var(--accent)] text-[var(--accent)]" : "border-c hover-bg text-soft",
            )}
            onClick={() => view.type !== vt.type && void db.actions.updateView(view.id, { type: vt.type })}
          >
            <vt.icon size={18} strokeWidth={1.7} />
            {vt.label}
          </button>
        ))}
      </div>
      {view.type === "table" && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span>{t("セル内で折り返す")}</span>
          <Toggle checked={!!view.config.wrapCells} onChange={(v) => set({ wrapCells: v })} />
        </label>
      )}
      {view.type === "board" && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="shrink-0">{t("グループ")}</span>
          <select className={selCls} value={view.config.groupBy ?? ""} onChange={(e) => set({ groupBy: e.target.value || null })}>
            <option value="">{t("なし")}</option>
            {db.data.properties
              .filter((p) => GROUPABLE.includes(p.type))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {view.type === "board" && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span>{t("空のグループを非表示")}</span>
          <Toggle checked={!!view.config.hideEmptyGroups} onChange={(v) => set({ hideEmptyGroups: v })} />
        </label>
      )}
      {(view.type === "gallery" || view.type === "board") && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="shrink-0">{t("カードのプレビュー")}</span>
          <select className={selCls} value={view.config.cardPreview ?? (view.type === "gallery" ? "cover" : "none")} onChange={(e) => set({ cardPreview: e.target.value })}>
            <option value="none">{t("なし")}</option>
            <option value="cover">{t("ページのカバー")}</option>
            {fileProps.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {(view.type === "gallery" || view.type === "board") && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="shrink-0">{t("カードのサイズ")}</span>
          <select className={selCls} value={view.config.cardSize ?? "medium"} onChange={(e) => set({ cardSize: e.target.value as "small" | "medium" | "large" })}>
            <option value="small">{t("小::サイズ")}</option>
            <option value="medium">{t("中::サイズ")}</option>
            <option value="large">{t("大::サイズ")}</option>
          </select>
        </label>
      )}
      {view.type === "calendar" && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="shrink-0">{t("表示する日付")}</span>
          <select className={selCls} value={view.config.calendarBy ?? ""} onChange={(e) => set({ calendarBy: e.target.value || null })}>
            <option value="">{t("選択してください")}</option>
            {dateProps.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
