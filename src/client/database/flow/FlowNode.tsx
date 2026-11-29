import { memo, useCallback, type KeyboardEvent } from "react";
import clsx from "clsx";
import { FileText } from "lucide-react";
import type { DbProperty, DbRow } from "../../../shared/types";
import { TAG_COLORS } from "../../components/ui";
import { CompactValue, InlineTitle } from "../Card";
import { optionById } from "../compute";
import { useDb } from "../useDatabase";
import { t } from "../../lib/i18n";

export const NODE_WIDTH = 224;
/** 自動レイアウトで使う1枚分の高さ（タイトル2行 + プロパティの行数） */
export const estimateNodeHeight = (propCount: number) => 54 + propCount * 24;

/** ステータス色（枠の左端に使う濃い色） */
const STRONG: Record<string, string> = {
  default: "#9b9a97",
  gray: "#9b9a97",
  brown: "#a27763",
  orange: "#d9730d",
  yellow: "#cb9b00",
  green: "#0f7b6c",
  blue: "#2383e2",
  purple: "#9065b0",
  pink: "#c14c8a",
  red: "#e03e3e",
};

export const FlowNode = memo(function FlowNode({
  row,
  x,
  y,
  props,
  statusProp,
  canEdit,
  canConnect,
  dark,
  editingTitle,
  highlight,
  register,
  onKeyDown,
}: {
  row: DbRow;
  x: number;
  y: number;
  props: DbProperty[];
  statusProp: DbProperty | undefined;
  canEdit: boolean;
  canConnect: boolean;
  dark: boolean;
  editingTitle: boolean;
  /** つなぐ操作中に、離すとここへつながる */
  highlight: boolean;
  register: (id: string, el: HTMLElement | null) => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>, id: string) => void;
}) {
  const db = useDb();
  const opt = statusProp ? optionById(statusProp, row.properties[statusProp.id]) : undefined;
  const c = opt ? (TAG_COLORS[opt.color] ?? TAG_COLORS.default) : undefined;
  const strong = opt ? (STRONG[opt.color] ?? STRONG.default) : undefined;
  const values = props.filter((p) => !db.compute.isEmpty(row, p));
  const title = row.title || t("無題");
  const id = row.id;
  const ref = useCallback((el: HTMLDivElement | null) => register(id, el), [register, id]);
  return (
    <div
      ref={ref}
      data-flow-node={row.id}
      role="button"
      tabIndex={0}
      aria-label={opt ? t("{0}（{1}）", title, opt.name) : title}
      onKeyDown={(e) => onKeyDown(e, row.id)}
      className={clsx(
        "group/node absolute rounded-lg border border-c text-sm select-none outline-none",
        "shadow-[0_1px_3px_rgba(15,15,15,0.08)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
        db.canOpenRows && !editingTitle && "cursor-pointer hover:shadow-[0_2px_8px_rgba(15,15,15,0.14)]",
        highlight && "ring-2 ring-[var(--accent)]",
      )}
      style={{
        left: x,
        top: y,
        width: NODE_WIDTH,
        background: c ? `color-mix(in srgb, ${dark ? c.darkBg : c.bg} ${dark ? 32 : 38}%, ${dark ? "#202020" : "var(--bg)"})` : dark ? "#202020" : "var(--bg)",
        borderLeft: strong ? `4px solid ${strong}` : undefined,
      }}
    >
      <div className="flex items-start gap-1.5 px-2.5 pt-2 pb-1 font-medium leading-5">
        <span className="shrink-0 w-[18px] text-center">{row.icon ?? <FileText size={15} className="inline text-faint -mt-0.5" />}</span>
        {editingTitle ? (
          <InlineTitle row={row} />
        ) : (
          <span className={clsx("min-w-0 break-words line-clamp-2", !row.title && "text-faint font-normal")} title={title}>
            {title}
          </span>
        )}
      </div>
      {values.length > 0 ? (
        <div className="px-2.5 pb-2 space-y-1">
          {values.map((p) => (
            <div key={p.id} className="flex min-w-0 text-[12px]" title={p.name}>
              <CompactValue row={row} prop={p} variant="card" />
            </div>
          ))}
        </div>
      ) : (
        <div className="h-1.5" />
      )}
      {/* 入口（左）と出口（右）。出口をドラッグして別のシーンへつなぐ */}
      <span aria-hidden className="pointer-events-none absolute -left-[4px] top-1/2 -translate-y-1/2 h-2 w-2 rounded-full bg-[var(--fg-faint)] opacity-0 group-hover/node:opacity-60" />
      {canEdit && canConnect && (
        <span
          data-flow-handle={row.id}
          title={t("ドラッグして次のシーンへつなぐ")}
          className="absolute -right-[8px] top-1/2 -translate-y-1/2 h-4 w-4 rounded-full border-2 border-[var(--accent)] bg-[var(--bg)] cursor-crosshair opacity-0 group-hover/node:opacity-100 group-focus-visible/node:opacity-100 hover:scale-125 transition-transform"
        />
      )}
    </div>
  );
});
