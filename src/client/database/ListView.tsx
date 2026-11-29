import { useRef, useState } from "react";
import clsx from "clsx";
import { FileText, GripVertical, Plus } from "lucide-react";
import type { DbRow, DbView } from "../../shared/types";
import { CompactValue, InlineTitle } from "./Card";
import { visibleProps } from "./viewUtils";
import { useDb, useDbUi } from "./useDatabase";
import { useEmbedMaxHeight } from "./hooks";
import { t } from "../lib/i18n";

export function ListView({ view, rows, onNewRow }: { view: DbView; rows: DbRow[]; onNewRow: () => void }) {
  const db = useDb();
  const ui = useDbUi();
  const boxRef = useRef<HTMLDivElement>(null);
  const embedMaxH = useEmbedMaxHeight(boxRef, ui.embedded);
  const props = visibleProps(view, db.data.properties).filter((p) => p.type !== "title");
  const sorted = (view.config.sorts ?? []).some((s) => db.compute.propById.has(s.propertyId));
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; pos: "before" | "after" } | null>(null);

  return (
    <div ref={boxRef} style={{ maxHeight: embedMaxH }} className={clsx("pt-1", ui.embedded && "overflow-y-auto scrollbar-thin")}>
      {rows.length === 0 && <div className="py-6 text-center text-sm text-faint">{t("ページがありません")}</div>}
      {rows.map((row) => {
        const values = props.filter((p) => !db.compute.isEmpty(row, p));
        const editing = ui.editTitleOf === row.id && db.canEdit;
        const d = drop?.id === row.id && drag !== row.id ? drop.pos : null;
        return (
          <div
            key={row.id}
            className={clsx("group/row relative flex items-center gap-2 pl-1 pr-2 min-h-[38px] rounded-md hover-bg", db.canOpenRows && "cursor-pointer", drag === row.id && "opacity-40")}
            onClick={(e) => {
              if (!e.currentTarget.contains(e.target as Node) || editing) return;
              if (db.canOpenRows) db.openRow(row.id);
            }}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              const pos = e.clientY < r.top + r.height / 2 ? "before" : "after";
              if (drop?.id !== row.id || drop.pos !== pos) setDrop({ id: row.id, pos });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag && drop && drag !== drop.id) void db.actions.updateRow(drag, drop.pos === "before" ? { beforeId: drop.id } : { afterId: drop.id });
              setDrag(null);
              setDrop(null);
            }}
          >
            {d && <div className={clsx("absolute left-0 right-0 h-[3px] bg-[var(--accent)] pointer-events-none", d === "before" ? "-top-[2px]" : "-bottom-[2px]")} />}
            {db.canEdit && !sorted ? (
              <span
                draggable
                onClick={(e) => e.stopPropagation()}
                onDragStart={(e) => {
                  setDrag(row.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/x-kumo-row", row.id);
                  const el = e.currentTarget.closest<HTMLElement>(".group\\/row");
                  if (el) e.dataTransfer.setDragImage(el, 16, 16);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setDrop(null);
                }}
                className="opacity-0 group-hover/row:opacity-100 cursor-grab text-faint hidden sm:inline-flex"
              >
                <GripVertical size={14} />
              </span>
            ) : (
              <span className="w-[14px] hidden sm:inline-block" />
            )}
            <span className="shrink-0 w-5 text-center">{row.icon ?? <FileText size={16} className="inline text-faint" strokeWidth={1.6} />}</span>
            <div className="flex-1 min-w-0 text-[14px] font-medium leading-5 py-1.5">
              {editing ? <InlineTitle row={row} /> : <span className={clsx("block truncate", !row.title && "text-faint font-normal")}>{row.title || t("無題")}</span>}
            </div>
            <div className="flex items-center gap-3 min-w-0 shrink overflow-hidden justify-end max-w-[60%] text-[13px] text-soft">
              {values.slice(0, 6).map((p, i) => (
                <span key={p.id} className={clsx("flex min-w-0 max-w-[220px] shrink-0", i >= 2 && "hidden md:flex", i >= 1 && "max-sm:hidden")} title={p.name}>
                  <CompactValue row={row} prop={p} variant="cell" />
                </span>
              ))}
            </div>
          </div>
        );
      })}
      {db.canEdit && (
        <button type="button" className="flex items-center gap-1.5 h-[36px] px-2 w-full rounded-md text-faint text-sm hover-bg text-left" onClick={onNewRow}>
          <Plus size={15} /> {t("新規")}
        </button>
      )}
    </div>
  );
}
