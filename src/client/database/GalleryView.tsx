import { useRef, useState } from "react";
import clsx from "clsx";
import { Plus } from "lucide-react";
import type { DbRow, DbView } from "../../shared/types";
import { RowCard } from "./Card";
import { visibleProps } from "./viewUtils";
import { useDb, useDbUi } from "./useDatabase";
import { useEmbedMaxHeight } from "./hooks";
import { t } from "../lib/i18n";

const SIZES = {
  small: { min: 180, img: 110 },
  medium: { min: 240, img: 150 },
  large: { min: 320, img: 210 },
};

export function GalleryView({ view, rows, onNewRow }: { view: DbView; rows: DbRow[]; onNewRow: () => void }) {
  const db = useDb();
  const ui = useDbUi();
  const boxRef = useRef<HTMLDivElement>(null);
  const embedMaxH = useEmbedMaxHeight(boxRef, ui.embedded);
  const size = SIZES[view.config.cardSize ?? "medium"] ?? SIZES.medium;
  const props = visibleProps(view, db.data.properties);
  const sorted = (view.config.sorts ?? []).some((s) => db.compute.propById.has(s.propertyId));
  const showPreview = (view.config.cardPreview ?? "cover") !== "none";
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: "before" | "after" } | null>(null);

  return (
    <div ref={boxRef} style={{ maxHeight: embedMaxH }} className={clsx("pt-3 pb-2", ui.embedded && "overflow-y-auto scrollbar-thin")}>
      <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${size.min}px, 100%), 1fr))` }}>
        {rows.map((r) => (
          <div
            key={r.id}
            className="relative"
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              const side = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
              if (drop?.id !== r.id || drop.side !== side) setDrop({ id: r.id, side });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag && drop && drag !== drop.id) void db.actions.updateRow(drag, drop.side === "before" ? { beforeId: drop.id } : { afterId: drop.id });
              setDrag(null);
              setDrop(null);
            }}
          >
            {drop?.id === r.id && drag !== r.id && (
              <div className={clsx("absolute top-0 bottom-0 w-[3px] rounded bg-[var(--accent)] z-[1]", drop.side === "before" ? "-left-[8px]" : "-right-[8px]")} />
            )}
            <RowCard
              row={r}
              view={view}
              props={props}
              previewFallback="cover"
              imageHeight={size.img}
              draggable={db.canEdit && !sorted}
              dragging={drag === r.id}
              onDragStart={(e) => {
                setDrag(r.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/x-kumo-row", r.id);
              }}
              onDragEnd={() => {
                setDrag(null);
                setDrop(null);
              }}
            />
          </div>
        ))}
        {db.canEdit && (
          <button
            type="button"
            onClick={onNewRow}
            className="rounded-lg border border-dashed border-c text-faint text-sm hover-bg flex items-center justify-center gap-1.5"
            style={{ minHeight: showPreview ? size.img + 44 : 72 }}
          >
            <Plus size={15} /> {t("新規")}
          </button>
        )}
      </div>
      {rows.length === 0 && !db.canEdit && <div className="py-6 text-center text-sm text-faint">{t("ページがありません")}</div>}
    </div>
  );
}
