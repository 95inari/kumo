import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Copy, GripVertical, Maximize2, Plus, Trash, X } from "lucide-react";
import type { DbProperty, DbRow, DbView } from "../../shared/types";
import { Popover } from "../components/ui";
import { PropIcon } from "./meta";
import { CheckBox, PropertyValue } from "./PropertyValue";
import { CellEditorPopover, isEditableType } from "./PropertyEditor";
import { AddPropertyMenu, PropertyMenu } from "./PropertyMenu";
import { colWidth, orderedProps, visibleProps } from "./viewUtils";
import { useDb, useDbUi } from "./useDatabase";
import { useEmbedMaxHeight } from "./hooks";
import { t } from "../lib/i18n";

const GUTTER = 30;
const ADD_COL = 44;

interface Editing {
  rowId: string;
  propId: string;
  anchor: { x: number; y: number };
  width: number;
}

export function TableView({ view, rows, onNewRow }: { view: DbView; rows: DbRow[]; onNewRow: (init?: { afterId?: string | null }) => void }) {
  const db = useDb();
  const ui = useDbUi();
  const props = visibleProps(view, db.data.properties);
  const wrap = !!view.config.wrapCells;
  const canEdit = db.canEdit;
  const sorted = (view.config.sorts ?? []).some((s) => db.compute.propById.has(s.propertyId));

  const [editing, setEditing] = useState<Editing | null>(null);
  const [headerMenu, setHeaderMenu] = useState<{ prop: DbProperty; anchor: HTMLElement } | null>(null);
  const [addColAnchor, setAddColAnchor] = useState<HTMLElement | null>(null);
  const [resize, setResize] = useState<{ pid: string; width: number } | null>(null);
  const [dragRow, setDragRow] = useState<string | null>(null);
  const [dropRow, setDropRow] = useState<{ id: string; pos: "before" | "after" } | null>(null);
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [dropCol, setDropCol] = useState<{ id: string; side: "left" | "right" } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const embedMaxH = useEmbedMaxHeight(boxRef, ui.embedded);

  const width = (p: DbProperty) => (resize?.pid === p.id ? resize.width : colWidth(view, p));
  const total = props.reduce((s, p) => s + width(p), 0) + GUTTER + (canEdit ? ADD_COL : 0);
  const titleProp = db.compute.titleProp;

  // 選択の掃除（行が消えたら外す）
  const rowIds = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  useEffect(() => {
    setSelected((s) => {
      const n = new Set([...s].filter((id) => rowIds.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [rowIds]);

  // 新規作成した行のタイトルをすぐ編集
  useEffect(() => {
    const id = ui.editTitleOf;
    if (!id || !titleProp || !rowIds.has(id)) return;
    ui.setEditTitleOf(null);
    requestAnimationFrame(() => {
      const el = rootRef.current?.querySelector<HTMLElement>(`[data-cell="${id}:${titleProp.id}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      setEditing({ rowId: id, propId: titleProp.id, anchor: { x: r.left, y: r.top }, width: r.width });
    });
  }, [ui, titleProp, rowIds]);

  const openEditor = (el: HTMLElement, row: DbRow, prop: DbProperty) => {
    const r = el.getBoundingClientRect();
    setEditing({ rowId: row.id, propId: prop.id, anchor: { x: r.left, y: r.top }, width: r.width });
  };

  const onCellClick = (e: React.MouseEvent<HTMLElement>, row: DbRow, prop: DbProperty) => {
    if (!canEdit) {
      if (prop.type === "title" && db.canOpenRows) db.openRow(row.id);
      return;
    }
    if (prop.type === "checkbox") {
      void db.actions.setValue(row.id, prop.id, row.properties[prop.id] === true ? null : true);
      return;
    }
    if (!isEditableType(prop.type)) return;
    openEditor(e.currentTarget, row, prop);
  };

  // ----- 列幅 -----
  const startResize = (e: React.PointerEvent, p: DbProperty) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = width(p);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    resizingRef.current = true;
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.max(70, Math.min(900, startW + ev.clientX - startX));
      setResize({ pid: p.id, width: w });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      resizingRef.current = false;
      setResize(null);
      if (w !== startW) void db.actions.updateView(view.id, { config: { columnWidths: { ...(view.config.columnWidths ?? {}), [p.id]: Math.round(w) } } });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  // ----- 列の並べ替え -----
  const dropColumn = () => {
    if (!dragCol || !dropCol || dragCol === dropCol.id) return;
    const ids = orderedProps(view, db.data.properties).map((p) => p.id);
    ids.splice(ids.indexOf(dragCol), 1);
    const i = ids.indexOf(dropCol.id);
    ids.splice(dropCol.side === "left" ? i : i + 1, 0, dragCol);
    void db.actions.updateView(view.id, { config: { propertyOrder: ids } });
  };

  // ----- 行の並べ替え -----
  const dropRowHere = () => {
    if (!dragRow || !dropRow || dragRow === dropRow.id) return;
    void db.actions.updateRow(dragRow, dropRow.pos === "before" ? { beforeId: dropRow.id } : { afterId: dropRow.id });
  };

  const toggleSel = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  const editingRow = editing ? db.compute.rowById.get(editing.rowId) : undefined;
  const editingProp = editing ? db.compute.propById.get(editing.propId) : undefined;

  return (
    <div ref={rootRef} className="relative">
      {selected.size > 0 && canEdit && (
        <div className="flex items-center gap-2 py-1 text-[13px]">
          <span className="text-[var(--accent)] font-medium">{t("{0}件を選択中", selected.size)}</span>
          <button
            type="button"
            className="btn btn-ghost py-0.5 px-2 text-[13px] text-red-600 dark:text-red-400"
            onClick={() => {
              if (!confirm(t("{0}件のページをゴミ箱に移動しますか？", selected.size))) return;
              void db.actions.deleteRows([...selected]);
              setSelected(new Set());
            }}
          >
            <Trash size={13} /> {t("削除")}
          </button>
          {selected.size === 1 && (
            <button
              type="button"
              className="btn btn-ghost py-0.5 px-2 text-[13px]"
              onClick={() => {
                void db.actions.duplicateRow([...selected][0]);
                setSelected(new Set());
              }}
            >
              <Copy size={13} /> {t("複製")}
            </button>
          )}
          <button type="button" className="btn btn-ghost p-1" aria-label={t("選択を解除")} onClick={() => setSelected(new Set())}>
            <X size={14} />
          </button>
        </div>
      )}
      {/* フルページでは行ハンドル用の左余白をページの余白側に出して、列をタイトルと揃える */}
      <div ref={boxRef} style={{ maxHeight: embedMaxH }} className={clsx("overflow-x-auto scrollbar-thin", ui.embedded ? "overflow-y-auto" : "md:-ml-[30px]")}>
        <div style={{ width: total, minWidth: "100%" }} className="text-sm">
          {/* ヘッダー */}
          <div className="flex border-y border-c sticky top-0 z-[2] bg-[var(--bg)]">
            <div className="shrink-0 flex items-center justify-center group/sel" style={{ width: GUTTER }}>
              {canEdit && rows.length > 0 && (
                <span className={clsx(selected.size ? "opacity-100" : "opacity-0 group-hover/sel:opacity-100")}>
                  <CheckBox checked={allSelected} size={14} onToggle={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} />
                </span>
              )}
            </div>
            {props.map((p, i) => (
              <div
                key={p.id}
                className={clsx(
                  "relative shrink-0 flex items-center gap-1.5 px-2 h-[33px] text-[13px] text-soft select-none cursor-pointer hover-bg",
                  i < props.length - 1 || canEdit ? "border-r border-c" : "",
                  dragCol === p.id && "opacity-40",
                )}
                style={{ width: width(p) }}
                draggable={canEdit && !resize}
                onDragStart={(e) => {
                  if (resizingRef.current) {
                    e.preventDefault();
                    return;
                  }
                  setDragCol(p.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/x-kumo-col", p.id);
                }}
                onDragOver={(e) => {
                  if (!dragCol) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  const side = e.clientX < r.left + r.width / 2 ? "left" : "right";
                  if (dropCol?.id !== p.id || dropCol.side !== side) setDropCol({ id: p.id, side });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  dropColumn();
                  setDragCol(null);
                  setDropCol(null);
                }}
                onDragEnd={() => {
                  setDragCol(null);
                  setDropCol(null);
                }}
                onClick={(e) => setHeaderMenu({ prop: p, anchor: e.currentTarget })}
              >
                <PropIcon type={p.type} />
                <span className="truncate">{p.name}</span>
                {dropCol?.id === p.id && dragCol !== p.id && (
                  <span className={clsx("absolute top-0 bottom-0 w-[3px] bg-[var(--accent)] z-[3]", dropCol.side === "left" ? "-left-[2px]" : "-right-[2px]")} />
                )}
                {canEdit && (
                  <span
                    className="absolute -right-[3px] top-0 bottom-0 w-[6px] cursor-col-resize z-[3] hover:bg-[var(--accent)] hover:opacity-60 touch-none"
                    onPointerDown={(e) => startResize(e, p)}
                    onClick={(e) => e.stopPropagation()}
                    draggable={false}
                  />
                )}
              </div>
            ))}
            {canEdit && (
              <button
                type="button"
                className="shrink-0 flex items-center justify-center h-[33px] text-faint hover-bg"
                style={{ width: ADD_COL }}
                title={t("プロパティを追加")}
                onClick={(e) => setAddColAnchor(e.currentTarget)}
              >
                <Plus size={15} />
              </button>
            )}
            <div className="flex-1" />
          </div>

          {/* 行 */}
          {rows.map((row) => {
            const isSel = selected.has(row.id);
            // 改行を含む文章がある行は、ほかのセルも上そろえにする
            const tall = wrap || props.some((x) => x.type === "text" && typeof row.properties[x.id] === "string" && (row.properties[x.id] as string).trim().includes("\n"));
            const drop = dropRow?.id === row.id && dragRow !== row.id ? dropRow.pos : null;
            return (
              <div
                key={row.id}
                className={clsx(
                  "flex border-b border-c group/row relative",
                  isSel && "bg-[color-mix(in_srgb,var(--accent)_8%,transparent)]",
                  dragRow === row.id && "opacity-40",
                )}
                onDragOver={(e) => {
                  if (!dragRow) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY < r.top + r.height / 2 ? "before" : "after";
                  if (dropRow?.id !== row.id || dropRow.pos !== pos) setDropRow({ id: row.id, pos });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  dropRowHere();
                  setDragRow(null);
                  setDropRow(null);
                }}
              >
                {drop && <div className={clsx("absolute left-0 right-0 h-[3px] bg-[var(--accent)] z-[3] pointer-events-none", drop === "before" ? "-top-[2px]" : "-bottom-[2px]")} />}
                <div className="shrink-0 flex items-center justify-end gap-0.5 pr-0.5" style={{ width: GUTTER }}>
                  {canEdit && (
                    <>
                      {!sorted && (
                        <span
                          draggable
                          title={t("ドラッグして移動")}
                          className="opacity-0 group-hover/row:opacity-100 cursor-grab text-faint hover:text-[var(--fg)] rounded hover-bg py-0.5 hidden sm:inline-flex"
                          onDragStart={(e) => {
                            setDragRow(row.id);
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/x-kumo-row", row.id);
                            const rowEl = e.currentTarget.closest<HTMLElement>(".group\\/row");
                            if (rowEl) e.dataTransfer.setDragImage(rowEl, 20, 16);
                          }}
                          onDragEnd={() => {
                            setDragRow(null);
                            setDropRow(null);
                          }}
                        >
                          <GripVertical size={14} />
                        </span>
                      )}
                      <span className={clsx(isSel ? "opacity-100" : "opacity-0 group-hover/row:opacity-100", "inline-flex")}>
                        <CheckBox checked={isSel} size={14} onToggle={() => toggleSel(row.id)} />
                      </span>
                    </>
                  )}
                </div>
                {props.map((p, i) => {
                  const editable = canEdit && isEditableType(p.type);
                  const isTitle = p.type === "title";
                  return (
                    <div
                      key={p.id}
                      data-cell={`${row.id}:${p.id}`}
                      className={clsx(
                        "relative shrink-0 flex px-2 min-h-[34px] overflow-hidden",
                        tall ? "items-start py-[7px]" : "items-center py-1",
                        i < props.length - 1 || canEdit ? "border-r border-c" : "",
                        (editable || (isTitle && db.canOpenRows)) && "cursor-pointer",
                        editing?.rowId === row.id && editing.propId === p.id && "shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--accent)_60%,transparent)]",
                        p.type === "number" && "justify-end",
                      )}
                      style={{ width: width(p) }}
                      onClick={(e) => onCellClick(e, row, p)}
                    >
                      {isTitle ? (
                        <>
                          {row.icon && <span className="mr-1.5 shrink-0">{row.icon}</span>}
                          <span className={clsx("min-w-0 font-medium", wrap ? "whitespace-pre-wrap break-words" : "truncate")}>
                            {row.title || <span className="text-faint font-normal">{t("無題")}</span>}
                          </span>
                          {db.canOpenRows && (
                            <button
                              type="button"
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus:opacity-100 inline-flex items-center gap-1 rounded border border-c bg-[var(--bg)] px-1.5 h-6 text-[12px] text-soft shadow-sm hover:bg-[var(--bg-soft)]"
                              onClick={(e) => {
                                e.stopPropagation();
                                db.openRow(row.id);
                              }}
                            >
                              <Maximize2 size={12} /> {t("開く")}
                            </button>
                          )}
                        </>
                      ) : (
                        <PropertyValue
                          row={row}
                          prop={p}
                          wrap={wrap}
                          onToggleCheckbox={canEdit && p.type === "checkbox" ? () => void db.actions.setValue(row.id, p.id, row.properties[p.id] === true ? null : true) : undefined}
                        />
                      )}
                    </div>
                  );
                })}
                {canEdit && <div className="shrink-0" style={{ width: ADD_COL }} />}
                <div className="flex-1" />
              </div>
            );
          })}

          {/* フッター */}
          <div className="flex items-center border-b border-c text-faint">
            {canEdit ? (
              <button
                type="button"
                className="flex items-center gap-1.5 h-[34px] hover-bg flex-1 text-left text-[14px]"
                style={{ paddingLeft: GUTTER + 6 }}
                onClick={() => onNewRow()}
              >
                <Plus size={15} /> {t("新規")}
              </button>
            ) : (
              <div className="flex-1 h-[34px]" />
            )}
            <span className="px-3 text-[12px] whitespace-nowrap sticky right-0 bg-[var(--bg)]">
              <span className="text-[10px] tracking-wider mr-1">{t("件数")}</span>
              {rows.length}
            </span>
          </div>
        </div>
      </div>

      {editing && editingRow && editingProp && (
        <CellEditorPopover key={`${editing.rowId}:${editing.propId}`} anchor={editing.anchor} row={editingRow} prop={editingProp} minWidth={editing.width} onClose={() => setEditing(null)} />
      )}
      {headerMenu && (
        <Popover anchor={headerMenu.anchor} open onClose={() => setHeaderMenu(null)}>
          <PropertyMenu key={headerMenu.prop.id} prop={headerMenu.prop} view={view} onClose={() => setHeaderMenu(null)} />
        </Popover>
      )}
      <Popover anchor={addColAnchor} open={!!addColAnchor} onClose={() => setAddColAnchor(null)} placement="bottom-end">
        <AddPropertyMenu
          afterId={props[props.length - 1]?.id ?? null}
          onCreated={(p) => {
            setAddColAnchor(null);
            // ビュー固有の並び順がある場合は末尾に追加
            if (view.config.propertyOrder?.length) void db.actions.updateView(view.id, { config: { propertyOrder: [...view.config.propertyOrder, p.id] } });
          }}
        />
      </Popover>
    </div>
  );
}
