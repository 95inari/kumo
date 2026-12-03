import { useState } from "react";
import clsx from "clsx";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import type { DbProperty, DbRow, Page } from "../../shared/types";
import { Popover } from "../components/ui";
import { PropIcon } from "./meta";
import { PropertyValue } from "./PropertyValue";
import { CellEditorPopover, isEditableType } from "./PropertyEditor";
import { AddPropertyMenu, PropertyMenu } from "./PropertyMenu";
import { pageToRow } from "./dbApi";
import { readLocal, writeLocal } from "./hooks";
import { DbContext, useDb, useDbModel } from "./useDatabase";
import { t } from "../lib/i18n";
import { CaptureSources } from "../capture/CaptureSources";

/**
 * データベース行ページのタイトル下に出すプロパティ一覧（Notion 風の縦並び）。
 * 値の編集は PATCH /api/pages/:id（楽観的に ["database", databaseId] を更新）。
 */
export function RowProperties({ page, canEdit }: { page: Page; canEdit: boolean }) {
  if (!page.databaseId) return null;
  return <RowPropertiesInner databaseId={page.databaseId} page={page} canEdit={canEdit} />;
}

function RowPropertiesInner({ databaseId, page, canEdit }: { databaseId: string; page: Page; canEdit: boolean }) {
  const { model, query } = useDbModel(databaseId, { readOnly: !canEdit || page.archivedAt != null });
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const hideKey = `kumo-db-hide-empty:${databaseId}`;
  const [hideEmpty, setHideEmpty] = useState(() => readLocal(hideKey) === "1");

  if (!model) {
    if (query.isError) return null;
    return (
      <div className="py-2 space-y-1.5" aria-busy>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[30px] rounded bg-[var(--bg-hover)] animate-pulse" style={{ width: `${60 - i * 12}%` }} />
        ))}
      </div>
    );
  }
  const row = model.compute.rowById.get(page.id) ?? pageToRow(page);
  const props = model.data.properties.filter((p) => p.type !== "title");
  const empties = props.filter((p) => p.type !== "checkbox" && model.compute.isEmpty(row, p));
  const shown = hideEmpty ? props.filter((p) => !empties.includes(p)) : props;

  return (
    <DbContext.Provider value={model}>
      <div className="py-1.5 text-sm">
        {shown.map((p) => (
          <PropRow key={p.id} row={row} prop={p} />
        ))}
        <div className="flex items-center gap-1 flex-wrap">
          {empties.length > 0 && (
            <button
              type="button"
              className="flex items-center gap-1 h-[30px] px-1.5 rounded text-faint hover-bg text-[13px]"
              onClick={() => {
                setHideEmpty(!hideEmpty);
                writeLocal(hideKey, hideEmpty ? null : "1");
              }}
            >
              {hideEmpty ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              {hideEmpty ? t("空のプロパティ {0}件を表示", empties.length) : t("空のプロパティを非表示")}
            </button>
          )}
          {model.canEdit && (
            <button type="button" className="flex items-center gap-1 h-[30px] px-1.5 rounded text-faint hover-bg text-[13px]" onClick={(e) => setAddAnchor(e.currentTarget)}>
              <Plus size={14} /> {t("プロパティを追加")}
            </button>
          )}
        </div>
        <Popover anchor={addAnchor} open={!!addAnchor} onClose={() => setAddAnchor(null)}>
          <AddPropertyMenu onCreated={() => setAddAnchor(null)} />
        </Popover>
        <CaptureSources pageId={page.id} />
      </div>
    </DbContext.Provider>
  );
}

function PropRow({ row, prop }: { row: DbRow; prop: DbProperty }) {
  const db = useDb();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [edit, setEdit] = useState<{ anchor: HTMLElement | { x: number; y: number }; width?: number } | null>(null);
  const editable = db.canEdit && isEditableType(prop.type);
  const empty = prop.type !== "checkbox" && db.compute.isEmpty(row, prop);
  const textual = ["text", "number", "url", "email", "phone"].includes(prop.type);

  const onValueClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (!editable) return;
    if (prop.type === "checkbox") {
      void db.actions.setValue(row.id, prop.id, row.properties[prop.id] === true ? null : true);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    setEdit(textual ? { anchor: { x: r.left, y: r.top }, width: r.width } : { anchor: e.currentTarget });
  };

  return (
    <div className="flex items-start gap-1 min-h-[34px] group/prop">
      <button
        type="button"
        className={clsx("w-[34%] max-w-[180px] min-w-[96px] shrink-0 flex items-center gap-1.5 h-[34px] px-1.5 rounded text-soft text-left", db.canEdit && "hover-bg")}
        onClick={(e) => db.canEdit && setMenuAnchor(e.currentTarget)}
        title={prop.name}
      >
        <PropIcon type={prop.type} size={15} />
        <span className="truncate text-[14px]">{prop.name}</span>
      </button>
      <div
        className={clsx(
          "flex-1 min-w-0 min-h-[34px] flex items-center px-2 py-1 rounded text-[14px]",
          editable && "cursor-pointer hover-bg",
          edit && "bg-[var(--bg-hover)]",
        )}
        onClick={onValueClick}
      >
        {empty ? (
          <span className="text-faint">{editable ? t("空") : isEditableType(prop.type) ? t("空") : ""}</span>
        ) : (
          <PropertyValue
            row={row}
            prop={prop}
            variant="page"
            wrap
            onToggleCheckbox={editable && prop.type === "checkbox" ? () => void db.actions.setValue(row.id, prop.id, row.properties[prop.id] === true ? null : true) : undefined}
          />
        )}
      </div>
      {menuAnchor && (
        <Popover anchor={menuAnchor} open onClose={() => setMenuAnchor(null)}>
          <PropertyMenu prop={prop} onClose={() => setMenuAnchor(null)} />
        </Popover>
      )}
      {edit && (
        <CellEditorPopover anchor={edit.anchor} row={row} prop={prop} minWidth={edit.width} onClose={() => setEdit(null)} />
      )}
    </div>
  );
}
