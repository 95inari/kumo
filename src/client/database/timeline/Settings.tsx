import clsx from "clsx";
import { Plus } from "lucide-react";
import type { DbProperty, DbView } from "../../../shared/types";
import { Toggle } from "../../components/ui";
import { PropIcon } from "../meta";
import { useDb } from "../useDatabase";
import { CheckBox } from "../PropertyValue";
import { TL_GROUPABLE } from "./groups";
import { ZOOMS, type Zoom } from "./layout";
import { t } from "../../lib/i18n";

const selCls = "input py-1 px-1.5 text-[13px] w-auto min-w-0 flex-1";

/** 自分自身のデータベースへのリレーション（依存関係に使える） */
export const selfRelations = (props: DbProperty[], dbId: string) => props.filter((p) => p.type === "relation" && p.config.relationDatabaseId === dbId);

export function ZoomSwitch({ zoom, onZoom, className }: { zoom: Zoom; onZoom: (z: Zoom) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={t("表示単位")} className={clsx("inline-flex items-center rounded-md p-0.5 bg-[var(--bg-hover)]", className)}>
      {ZOOMS.map((z) => (
        <button
          type="button"
          role="radio"
          aria-checked={zoom === z.value}
          key={z.value}
          onClick={() => onZoom(z.value)}
          className={clsx(
            "h-6 px-2 rounded text-[12px] whitespace-nowrap transition-colors",
            zoom === z.value ? "bg-[var(--bg)] dark:bg-[#3a3a3a] shadow-sm font-medium" : "text-soft hover:text-[var(--fg)]",
          )}
        >
          {z.label}
        </button>
      ))}
    </div>
  );
}

/** タイムラインの設定（日付・単位・グループ・依存関係・左側の列） */
export function TimelineSettings({ view, dateProp, zoom, onZoom }: { view: DbView; dateProp: DbProperty; zoom: Zoom; onZoom: (z: Zoom) => void }) {
  const db = useDb();
  const readOnly = !db.canEdit;
  const cfg = view.config;
  const props = db.data.properties;
  const set = (config: Parameters<typeof db.actions.updateView>[1]["config"]) => void db.actions.updateView(view.id, { config });
  const dateProps = props.filter((p) => p.type === "date");
  const groupProps = props.filter((p) => TL_GROUPABLE.includes(p.type));
  const relProps = selfRelations(props, db.databaseId);
  const depOk = !!cfg.timelineDependency && relProps.some((p) => p.id === cfg.timelineDependency);
  const cols = cfg.timelineColumns ?? [];
  const groupOk = !!cfg.groupBy && groupProps.some((p) => p.id === cfg.groupBy);

  const toggleCol = (id: string) => set({ timelineColumns: cols.includes(id) ? cols.filter((x) => x !== id) : [...cols.filter((x) => props.some((p) => p.id === x)), id] });

  return (
    <div className="p-2 w-[300px] max-w-[calc(100vw-16px)] text-sm space-y-2.5">
      <div className="px-1 text-[11px] text-faint">{t("タイムラインの設定")}</div>
      <label className="flex items-center gap-2 px-1">
        <span className="shrink-0 w-[84px] text-soft">{t("日付")}</span>
        <select className={selCls} disabled={readOnly} value={dateProp.id} onChange={(e) => set({ timelineBy: e.target.value })}>
          {dateProps.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2 px-1">
        <span className="shrink-0 w-[84px] text-soft">{t("表示単位")}</span>
        <ZoomSwitch zoom={zoom} onZoom={onZoom} />
      </div>
      <label className="flex items-center gap-2 px-1">
        <span className="shrink-0 w-[84px] text-soft">{t("グループ")}</span>
        <select className={selCls} disabled={readOnly} value={groupOk ? cfg.groupBy! : ""} onChange={(e) => set({ groupBy: e.target.value || null })}>
          <option value="">{t("なし")}</option>
          {groupProps.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {groupOk && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="text-soft">{t("空のグループを非表示")}</span>
          <Toggle checked={!!cfg.hideEmptyGroups} disabled={readOnly} onChange={(v) => set({ hideEmptyGroups: v })} />
        </label>
      )}
      <div className="px-1 space-y-1">
        <label className="flex items-center gap-2">
          <span className="shrink-0 w-[84px] text-soft">{t("依存関係")}</span>
          <select className={selCls} disabled={readOnly} value={depOk ? cfg.timelineDependency! : ""} onChange={(e) => set({ timelineDependency: e.target.value || null })}>
            <option value="">{t("なし")}</option>
            {relProps.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {!relProps.length && !readOnly && (
          <button
            type="button"
            className="menu-item text-[13px] text-soft"
            onClick={async () => {
              const p = await db.actions.createProperty({ name: t("前提タスク"), type: "relation", config: { relationDatabaseId: db.databaseId } });
              if (p) set({ timelineDependency: p.id });
            }}
          >
            <Plus size={14} /> {t("「前提タスク」プロパティを作成")}
          </button>
        )}
        <div className="text-[11px] text-faint leading-4 pl-[92px]">{t("バーの右端の ● を別のバーへドラッグすると、前提タスクとしてつながります")}</div>
      </div>
      <div className="border-t border-c pt-2">
        <div className="px-1 pb-1 text-[11px] text-faint">{t("左側に表示するプロパティ")}</div>
        <div className="max-h-[200px] overflow-auto scrollbar-thin">
          {props
            .filter((p) => p.type !== "title")
            .map((p) => (
              <button type="button" key={p.id} disabled={readOnly} className={clsx("menu-item py-1", readOnly && "opacity-60")} onClick={() => toggleCol(p.id)}>
                <CheckBox checked={cols.includes(p.id)} size={14} />
                <PropIcon type={p.type} className="text-faint shrink-0" />
                <span className="flex-1 truncate">{p.name}</span>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
