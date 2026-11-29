import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Copy, Ellipsis, FileText, Maximize2, Trash } from "lucide-react";
import type { DbProperty, DbRow, DbView } from "../../shared/types";
import { MenuButton } from "../components/ui";
import { asFiles } from "./compute";
import { CheckBox, PropertyValue, isImageFile } from "./PropertyValue";
import { useDb, useDbUi } from "./useDatabase";
import { t } from "../lib/i18n";

/** カードのプレビュー画像 URL（cover / files プロパティ） */
export function cardImage(row: DbRow, view: DbView, fallback: "cover" | "none"): string | null {
  const mode = view.config.cardPreview ?? fallback;
  if (mode === "none") return null;
  if (mode === "cover") {
    const c = row.cover;
    if (c && (/^(https?:|\/files\/|data:image)/.test(c) || c.startsWith("/"))) return c;
    return null;
  }
  const f = asFiles(row.properties[mode]).find(isImageFile);
  return f?.url ?? null;
}

/** カバー文字列が CSS グラデーション等の場合の背景 */
export function coverStyle(row: DbRow): React.CSSProperties | undefined {
  const c = row.cover;
  if (!c) return undefined;
  if (/^(linear|radial)-gradient\(/.test(c) || /^#[0-9a-f]{3,8}$/i.test(c)) return { background: c };
  return undefined;
}

/** ボード・ギャラリー共通のカード */
export function RowCard({
  row,
  view,
  props,
  previewFallback,
  imageHeight,
  draggable,
  onDragStart,
  onDragEnd,
  dragging,
  compact,
}: {
  row: DbRow;
  view: DbView;
  props: DbProperty[];
  previewFallback: "cover" | "none";
  imageHeight: number;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  dragging?: boolean;
  compact?: boolean;
}) {
  const db = useDb();
  const ui = useDbUi();
  const img = cardImage(row, view, previewFallback);
  const coverBg = (view.config.cardPreview ?? previewFallback) === "cover" && !img ? coverStyle(row) : undefined;
  const showPreview = (view.config.cardPreview ?? previewFallback) !== "none";
  const editingTitle = ui.editTitleOf === row.id && db.canEdit;
  const values = props.filter((p) => p.type !== "title" && !db.compute.isEmpty(row, p));
  return (
    <div
      data-card={row.id}
      draggable={draggable && !editingTitle}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={(e) => {
        // ポータル（メニュー）内のクリックは React ツリー経由で届くので無視
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (!editingTitle && db.canOpenRows) db.openRow(row.id);
      }}
      className={clsx(
        "group/card relative rounded-lg border border-c bg-[var(--bg)] dark:bg-[#202020] shadow-[0_1px_2px_rgba(15,15,15,0.06)] overflow-hidden text-sm",
        db.canOpenRows && "cursor-pointer hover:bg-[var(--bg-soft)] dark:hover:bg-[#262626]",
        dragging && "opacity-40",
      )}
    >
      {showPreview && (
        <div className="border-b border-c bg-[var(--bg-soft)] overflow-hidden" style={{ height: imageHeight, ...(coverBg ?? {}) }}>
          {img ? (
            <img src={img} alt="" className="w-full h-full object-cover" loading="lazy" draggable={false} />
          ) : coverBg ? null : (
            <div className="w-full h-full flex items-center justify-center text-faint">
              {row.icon ? <span className="text-4xl opacity-80">{row.icon}</span> : <FileText size={28} strokeWidth={1.3} />}
            </div>
          )}
        </div>
      )}
      <div className={clsx("px-2.5", compact ? "py-1.5" : "py-2", "space-y-1.5")}>
        <div className="flex items-start gap-1.5 font-medium leading-5 pr-6">
          {row.icon && !showPreview && <span className="shrink-0">{row.icon}</span>}
          {editingTitle ? <InlineTitle row={row} /> : <span className={clsx("break-words min-w-0", !row.title && "text-faint font-normal")}>{row.title || t("無題")}</span>}
        </div>
        {values.map((p) => (
          <div key={p.id} className="flex min-w-0 text-[13px]" title={p.name}>
            <CompactValue row={row} prop={p} variant="card" />
          </div>
        ))}
      </div>
      {db.canEdit && !editingTitle && (
        <div className="absolute right-1.5 top-1.5 opacity-0 group-hover/card:opacity-100 focus-within:opacity-100" style={showPreview ? { top: imageHeight + 6 } : undefined}>
          <MenuButton
            placement="bottom-end"
            button={({ onClick }) => (
              <button type="button" className="h-6 w-6 inline-flex items-center justify-center rounded border border-c bg-[var(--bg)] text-soft shadow-sm hover:bg-[var(--bg-soft)]" onClick={onClick} aria-label={t("メニュー")}>
                <Ellipsis size={14} />
              </button>
            )}
            items={[
              { label: t("開く"), icon: <Maximize2 size={14} />, onClick: () => db.openRow(row.id) },
              { label: t("名前を変更"), icon: <FileText size={14} />, onClick: () => ui.setEditTitleOf(row.id) },
              { label: t("複製"), icon: <Copy size={14} />, onClick: () => void db.actions.duplicateRow(row.id) },
              { divider: true, label: "" },
              { label: t("削除"), icon: <Trash size={14} />, danger: true, onClick: () => void db.actions.deleteRows([row.id]) },
            ]}
          />
        </div>
      )}
    </div>
  );
}

/** カード・リスト用の値表示（チェックボックスは名前付き） */
export function CompactValue({ row, prop, variant }: { row: DbRow; prop: DbProperty; variant: "card" | "cell" }) {
  if (prop.type === "checkbox")
    return (
      <span className="inline-flex items-center gap-1.5 min-w-0">
        <CheckBox checked={row.properties[prop.id] === true} size={14} />
        <span className="truncate text-soft">{prop.name}</span>
      </span>
    );
  return <PropertyValue row={row} prop={prop} variant={variant} />;
}

/** カード上でタイトルをその場で編集 */
export function InlineTitle({ row }: { row: DbRow }) {
  const db = useDb();
  const ui = useDbUi();
  const [v, setV] = useState(row.title);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    if (v !== row.title) void db.actions.updateRow(row.id, { title: v.replace(/\n/g, " ") });
    ui.setEditTitleOf(null);
  };
  return (
    <textarea
      ref={ref}
      rows={1}
      value={v}
      placeholder={t("無題")}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          finish();
        }
      }}
      className="w-full resize-none bg-transparent outline-none font-medium leading-5 p-0"
    />
  );
}
