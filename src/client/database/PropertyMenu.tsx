import { useState } from "react";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  Check,
  ChevronRight,
  Ellipsis,
  EyeOff,
  Funnel,
  GripVertical,
  Plus,
  SquareFunction,
  Trash,
} from "lucide-react";
import type { DbProperty, DbView, PropertyType, SelectOption } from "../../shared/types";
import { Popover, Toggle } from "../components/ui";
import { NUMBER_FORMATS, PROP_TYPES, PropIcon, ROLLUP_FUNCTIONS, defaultPropName, propMeta } from "./meta";
import { OptionMenu } from "./PropertyEditor";
import { OptionTag } from "./PropertyValue";
import { FormulaEditor } from "./FormulaEditor";
import { defaultOperator } from "./filters";
import { orderedProps, toggledVisibility } from "./viewUtils";
import { randomId, useAppSafe, useDb, useDbUi, useRelatedDatabase } from "./useDatabase";
import { t } from "../lib/i18n";

const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** プロパティの型を選ぶリスト */
export function TypePicker({ value, onPick, exclude }: { value?: PropertyType; onPick: (t: PropertyType) => void; exclude?: PropertyType[] }) {
  const [q, setQ] = useState("");
  const list = PROP_TYPES.filter((m) => !exclude?.includes(m.type) && (!q.trim() || m.label.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <div className="p-1 w-[240px] text-sm">
      <input className="input py-1 text-[13px] mb-1" placeholder={t("種類を検索")} autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-[360px] overflow-auto scrollbar-thin">
        {list.map((m) => (
          <button type="button" key={m.type} className="menu-item py-1" onClick={() => onPick(m.type)}>
            <m.icon size={15} className="text-soft shrink-0" strokeWidth={1.8} />
            <span className="flex-1">{m.label}</span>
            {value === m.type && <Check size={14} />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** プロパティを追加するポップオーバーの中身（型選択 → 作成） */
export function AddPropertyMenu({ onCreated, afterId }: { onCreated?: (p: DbProperty) => void; afterId?: string | null }) {
  const db = useDb();
  const app = useAppSafe();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [relationStep, setRelationStep] = useState(false);
  const create = async (type: PropertyType, config?: DbProperty["config"]) => {
    if (busy) return;
    setBusy(true);
    const p = await db.actions.createProperty({ name: name.trim() || defaultPropName(type, db.data.properties), type, config, afterId: afterId ?? null });
    setBusy(false);
    if (p) onCreated?.(p);
  };
  if (relationStep) {
    const dbs = (app?.pages ?? []).filter((p) => p.type === "database" && p.id !== db.databaseId);
    return (
      <div className={clsx("w-[260px] p-1 text-sm", busy && "opacity-60 pointer-events-none")}>
        <button type="button" className="menu-item text-soft" onClick={() => setRelationStep(false)}>
          <ArrowLeft size={14} /> {t("関連先のデータベース")}
        </button>
        <div className="max-h-[320px] overflow-auto scrollbar-thin">
          <button type="button" className="menu-item" onClick={() => void create("relation", { relationDatabaseId: db.databaseId })}>
            <span className="w-4 text-center">{db.data.database.icon ?? "🗂️"}</span>
            <span className="flex-1 truncate">{t("このデータベース")}</span>
          </button>
          {dbs.map((d) => (
            <button type="button" key={d.id} className="menu-item" onClick={() => void create("relation", { relationDatabaseId: d.id })}>
              <span className="w-4 text-center">{d.icon ?? "🗂️"}</span>
              <span className="flex-1 truncate">{d.title || t("無題")}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className={clsx("text-sm", busy && "opacity-60 pointer-events-none")}>
      <div className="p-2 pb-0">
        <input
          className="input py-1 text-[13px]"
          placeholder={t("プロパティ名（省略可）")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") void create("text");
          }}
        />
      </div>
      <div className="px-3 pt-2 pb-1 text-[11px] text-faint">{t("種類")}</div>
      <div className="p-1 pt-0 w-[260px] max-h-[360px] overflow-auto scrollbar-thin">
        {PROP_TYPES.map((m) => (
          <button type="button" key={m.type} className="menu-item py-1" onClick={() => (m.type === "relation" ? setRelationStep(true) : void create(m.type))}>
            <m.icon size={15} className="text-soft shrink-0" strokeWidth={1.8} />
            <span className="flex-1">{m.label}</span>
            {m.type === "relation" && <ChevronRight size={14} className="text-faint" />}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 選択肢の一覧編集（プロパティ設定内） */
export function OptionsSettings({ prop }: { prop: DbProperty }) {
  const db = useDb();
  const live = db.compute.propById.get(prop.id) ?? prop;
  const options = live.config.options ?? [];
  const [adding, setAdding] = useState("");
  const [menu, setMenu] = useState<{ opt: SelectOption; anchor: HTMLElement } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const add = () => {
    const n = adding.trim();
    if (!n) return;
    if (options.some((o) => o.name === n)) {
      setAdding("");
      return;
    }
    db.actions.addOption(live, n);
    setAdding("");
  };
  return (
    <div className="px-1">
      <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
        <span className="text-[11px] text-faint">{t("オプション")}</span>
      </div>
      <div className="max-h-[220px] overflow-auto scrollbar-thin">
        {options.map((o, i) => (
          <div
            key={o.id}
            className="menu-item group/o py-1 pr-1"
            draggable
            onDragStart={(e) => {
              setDrag(i);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/x-kumo-option", o.id);
            }}
            onDragOver={(e) => drag != null && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (drag == null || drag === i) return;
              void db.actions.updateOptions(live, (os) => {
                const xs = [...os];
                const [m] = xs.splice(drag, 1);
                xs.splice(i, 0, m);
                return xs;
              });
              setDrag(null);
            }}
            onDragEnd={() => setDrag(null)}
            onClick={(e) => setMenu({ opt: o, anchor: e.currentTarget })}
          >
            <GripVertical size={12} className="text-faint shrink-0 cursor-grab -ml-1" />
            <span className="flex-1 min-w-0 flex">
              <OptionTag option={o} dot={live.type === "status"} />
            </span>
            <Ellipsis size={14} className="text-faint opacity-0 group-hover/o:opacity-100 shrink-0" />
          </div>
        ))}
      </div>
      <div className="flex items-center gap-1 px-1 py-1">
        <Plus size={14} className="text-faint shrink-0 ml-1" />
        <input
          className="flex-1 bg-transparent outline-none text-[13px] py-1"
          placeholder={t("オプションを追加")}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") add();
          }}
          onBlur={add}
        />
      </div>
      {menu && (
        <Popover anchor={menu.anchor} open onClose={() => setMenu(null)} placement="right-start">
          <OptionMenu key={menu.opt.id} prop={live} option={menu.opt} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

function SelectRow({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-2 px-3 py-1 text-sm">
      <span className="text-soft shrink-0">{label}</span>
      <select className="input py-0.5 px-1.5 text-[13px] w-auto max-w-[160px]" value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

/** 型ごとの設定（数値形式・リレーション先・ロールアップなど） */
export function PropertyConfigSection({ prop, onEditFormula }: { prop: DbProperty; onEditFormula?: () => void }) {
  const db = useDb();
  const app = useAppSafe();
  const live = db.compute.propById.get(prop.id) ?? prop;
  const c = live.config;
  const relProp = live.type === "rollup" ? db.compute.propById.get(c.rollupRelationPropertyId ?? "") : undefined;
  const relDbId = relProp?.config.relationDatabaseId;
  const relQ = useRelatedDatabase(relDbId && relDbId !== db.databaseId ? relDbId : undefined);
  const relProps = relDbId === db.databaseId ? db.data.properties : (relQ.data?.properties ?? []);
  const set = (patch: Partial<typeof c>) => void db.actions.updatePropertyConfig(live, patch);

  switch (live.type) {
    case "select":
    case "multi_select":
    case "status":
      return <OptionsSettings prop={live} />;
    case "number":
      return (
        <SelectRow label={t("数値の形式")} value={c.numberFormat ?? "number"} onChange={(v) => set({ numberFormat: v as typeof c.numberFormat })}>
          {NUMBER_FORMATS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </SelectRow>
      );
    case "date":
      return (
        <label className="flex items-center justify-between gap-2 px-3 py-1 text-sm">
          <span className="text-soft">{t("時刻を含める")}</span>
          <Toggle checked={!!c.dateIncludeTime} onChange={(v) => set({ dateIncludeTime: v })} />
        </label>
      );
    case "relation": {
      const dbs = (app?.pages ?? []).filter((p) => p.type === "database");
      const hasCurrent = !c.relationDatabaseId || dbs.some((d) => d.id === c.relationDatabaseId) || c.relationDatabaseId === db.databaseId;
      return (
        <SelectRow label={t("関連先")} value={c.relationDatabaseId ?? ""} onChange={(v) => set({ relationDatabaseId: v || undefined })}>
          <option value="">{t("選択してください")}</option>
          <option value={db.databaseId}>{t("このデータベース")}</option>
          {dbs
            .filter((d) => d.id !== db.databaseId)
            .map((d) => (
              <option key={d.id} value={d.id}>
                {d.icon ?? "🗂️"} {d.title || t("無題")}
              </option>
            ))}
          {!hasCurrent && <option value={c.relationDatabaseId}>{t("（アクセスできないデータベース）")}</option>}
        </SelectRow>
      );
    }
    case "rollup": {
      const rels = db.data.properties.filter((p) => p.type === "relation");
      return (
        <>
          <SelectRow label={t("リレーション")} value={c.rollupRelationPropertyId ?? ""} onChange={(v) => set({ rollupRelationPropertyId: v || undefined, rollupTargetPropertyId: undefined })}>
            <option value="">{t("選択してください")}</option>
            {rels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectRow>
          {rels.length === 0 && <div className="px-3 pb-1 text-[11px] text-faint">{t("先にリレーションプロパティを追加してください")}</div>}
          {relProp && (
            <SelectRow label={t("プロパティ")} value={c.rollupTargetPropertyId ?? ""} onChange={(v) => set({ rollupTargetPropertyId: v || undefined })}>
              <option value="">{t("選択してください")}</option>
              {relProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </SelectRow>
          )}
          <SelectRow label={t("計算")} value={c.rollupFunction ?? "show_original"} onChange={(v) => set({ rollupFunction: v as typeof c.rollupFunction })}>
            {ROLLUP_FUNCTIONS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </SelectRow>
        </>
      );
    }
    case "formula":
      return (
        <button type="button" className="menu-item" onClick={onEditFormula}>
          <SquareFunction size={14} className="text-soft" />
          <span className="flex-1">{t("数式を編集")}</span>
          <span className="text-[11px] text-faint font-mono truncate max-w-[120px]">{c.expression || t("未設定")}</span>
        </button>
      );
  }
  return null;
}

/**
 * プロパティのメニュー（テーブルのヘッダー・行ページのプロパティ名から開く）。
 * view を渡すと並べ替え・フィルター・非表示などビュー操作も出す。
 */
export function PropertyMenu({ prop, view, onClose }: { prop: DbProperty; view?: DbView; onClose: () => void }) {
  const db = useDb();
  const ui = useDbUi();
  const live = db.compute.propById.get(prop.id) ?? prop;
  const [page, setPage] = useState<"main" | "type" | "formula">("main");
  const [name, setName] = useState(live.name);
  const canEdit = db.canEdit;
  const isTitle = live.type === "title";

  const saveName = () => {
    const n = name.trim();
    if (n && n !== live.name) void db.actions.updateProperty(live.id, { name: n });
  };

  if (page === "type")
    return (
      <div>
        <button type="button" className="menu-item text-soft m-1 w-auto" onClick={() => setPage("main")}>
          <ArrowLeft size={14} /> {t("種類を変更")}
        </button>
        <TypePicker
          value={live.type}
          onPick={(t) => {
            if (t !== live.type) void db.actions.updateProperty(live.id, { type: t });
            setPage("main");
          }}
        />
      </div>
    );
  if (page === "formula")
    return (
      <FormulaEditor
        prop={live}
        onCancel={() => setPage("main")}
        onDone={(expression) => {
          if (expression !== (live.config.expression ?? "")) void db.actions.updatePropertyConfig(live, { expression });
          onClose();
        }}
      />
    );

  const sortBy = (direction: "asc" | "desc") => {
    if (!view) return;
    const others = (view.config.sorts ?? []).filter((s) => s.propertyId !== live.id);
    void db.actions.updateView(view.id, { config: { sorts: [{ propertyId: live.id, direction }, ...others] } });
    onClose();
  };
  const addFilter = () => {
    if (!view) return;
    const filters = [...(view.config.filters ?? []), { id: randomId(), propertyId: live.id, operator: defaultOperator(live) }];
    void db.actions.updateView(view.id, { config: { filters } });
    onClose();
    ui.openPanel("filter");
  };
  const hide = () => {
    if (!view) return;
    void db.actions.updateView(view.id, { config: toggledVisibility(view, db.data.properties, live.id, false) });
    onClose();
  };
  const insert = async (side: "left" | "right") => {
    if (!view) return;
    const ordered = orderedProps(view, db.data.properties).map((p) => p.id);
    onClose();
    const p = await db.actions.createProperty({ name: defaultPropName("text", db.data.properties), type: "text", afterId: live.id });
    if (!p) return;
    const i = ordered.indexOf(live.id);
    ordered.splice(side === "left" ? i : i + 1, 0, p.id);
    void db.actions.updateView(view.id, { config: { propertyOrder: ordered } });
  };
  const remove = () => {
    if (!confirm(t("プロパティ「{0}」を削除しますか？\nすべての行からこのプロパティの値が削除されます。", live.name))) return;
    void db.actions.deleteProperty(live.id);
    onClose();
  };

  const meta = propMeta(live.type);
  return (
    <div className="w-[260px] text-sm py-1">
      <div className="px-2 pb-1 flex items-center gap-1.5">
        <span className="w-7 h-7 flex items-center justify-center rounded border border-c shrink-0">
          <PropIcon type={live.type} size={15} className="text-soft" />
        </span>
        <input
          className="input py-1"
          value={name}
          disabled={!canEdit}
          autoFocus={canEdit}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") {
              saveName();
              onClose();
            }
          }}
        />
      </div>
      {canEdit && !isTitle && (
        <button type="button" className="menu-item" onClick={() => setPage("type")}>
          <meta.icon size={14} className="text-soft" strokeWidth={1.8} />
          <span className="flex-1">{t("種類")}</span>
          <span className="text-faint text-[13px]">{meta.label}</span>
          <ChevronRight size={14} className="text-faint" />
        </button>
      )}
      {canEdit && <PropertyConfigSection prop={live} onEditFormula={() => setPage("formula")} />}
      {view && (
        <>
          <div className="my-1 border-t border-c" />
          <button type="button" className="menu-item" onClick={() => sortBy("asc")}>
            <ArrowUp size={14} className="text-soft" /> {t("昇順で並べ替え")}
          </button>
          <button type="button" className="menu-item" onClick={() => sortBy("desc")}>
            <ArrowDown size={14} className="text-soft" /> {t("降順で並べ替え")}
          </button>
          <button type="button" className="menu-item" onClick={addFilter}>
            <Funnel size={14} className="text-soft" /> {t("フィルター")}
          </button>
          {!isTitle && (
            <button type="button" className="menu-item" onClick={hide}>
              <EyeOff size={14} className="text-soft" /> {t("ビューで非表示")}
            </button>
          )}
          {canEdit && view.type === "table" && (
            <>
              <button type="button" className="menu-item" onClick={() => void insert("left")}>
                <ArrowLeftToLine size={14} className="text-soft" /> {t("左に挿入")}
              </button>
              <button type="button" className="menu-item" onClick={() => void insert("right")}>
                <ArrowRightToLine size={14} className="text-soft" /> {t("右に挿入")}
              </button>
            </>
          )}
        </>
      )}
      {canEdit && !isTitle && (
        <>
          <div className="my-1 border-t border-c" />
          <button type="button" className="menu-item text-red-600 dark:text-red-400" onClick={remove}>
            <Trash size={14} /> {t("プロパティを削除")}
          </button>
        </>
      )}
    </div>
  );
}
