import { useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Plus } from "lucide-react";
import type { DbProperty, DbRow, DbView, SelectOption } from "../../shared/types";
import { Popover } from "../components/ui";
import { asIds, optionById } from "./compute";
import { CheckBox, OptionTag, UserChip } from "./PropertyValue";
import { OptionMenu } from "./PropertyEditor";
import { RowCard } from "./Card";
import { GROUPABLE } from "./Panels";
import { visibleProps } from "./viewUtils";
import { useDb, useDbUi } from "./useDatabase";
import { useEmbedMaxHeight } from "./hooks";
import { t } from "../lib/i18n";

const NONE = "__none__";

interface BoardGroup {
  key: string;
  label: ReactNode;
  option?: SelectOption;
  rows: DbRow[];
}

/** 行の、グループ化プロパティ上でのキー（複数値なら複数） */
function groupKeys(row: DbRow, prop: DbProperty): string[] {
  const raw = row.properties[prop.id];
  switch (prop.type) {
    case "select":
    case "status":
      return optionById(prop, raw) ? [raw as string] : [NONE];
    case "multi_select": {
      const ids = asIds(raw).filter((id) => optionById(prop, id));
      return ids.length ? ids : [NONE];
    }
    case "checkbox":
      return [raw === true ? "true" : "false"];
    case "person": {
      const ids = asIds(raw);
      return ids.length ? ids : [NONE];
    }
  }
  return [NONE];
}

/** from グループ → to グループへ移したときの新しい値 */
function movedValue(row: DbRow, prop: DbProperty, from: string, to: string): unknown {
  const raw = row.properties[prop.id];
  switch (prop.type) {
    case "select":
    case "status":
      return to === NONE ? null : to;
    case "checkbox":
      return to === "true" ? true : null;
    case "multi_select":
    case "person": {
      if (to === NONE) return null;
      const ids = asIds(raw).filter((id) => id !== from);
      if (!ids.includes(to)) ids.push(to);
      return ids;
    }
  }
  return raw;
}

function initialValue(prop: DbProperty, key: string): unknown {
  if (key === NONE) return undefined;
  if (prop.type === "checkbox") return key === "true" ? true : undefined;
  if (prop.type === "multi_select" || prop.type === "person") return [key];
  return key;
}

export function BoardView({ view, rows }: { view: DbView; rows: DbRow[] }) {
  const db = useDb();
  const ui = useDbUi();
  const boxRef = useRef<HTMLDivElement>(null);
  const embedMaxH = useEmbedMaxHeight(boxRef, ui.embedded);
  const configured = view.config.groupBy ? db.compute.propById.get(view.config.groupBy) : undefined;
  const gp = configured && GROUPABLE.includes(configured.type) ? configured : db.data.properties.find((p) => p.type === "status" || p.type === "select");
  const sorted = (view.config.sorts ?? []).some((s) => db.compute.propById.has(s.propertyId));
  const cardProps = visibleProps(view, db.data.properties).filter((p) => p.id !== gp?.id);
  const size = view.config.cardSize ?? "medium";
  const colW = size === "small" ? 220 : size === "large" ? 320 : 264;
  const imgH = size === "small" ? 90 : size === "large" ? 180 : 130;

  const [drag, setDrag] = useState<{ rowId: string; from: string } | null>(null);
  const [drop, setDrop] = useState<{ key: string; index: number } | null>(null);
  const [optMenu, setOptMenu] = useState<{ opt: SelectOption; anchor: HTMLElement } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const groups: BoardGroup[] = useMemo(() => {
    if (!gp) return [];
    const map = new Map<string, DbRow[]>();
    for (const r of rows) for (const k of groupKeys(r, gp)) map.set(k, [...(map.get(k) ?? []), r]);
    const list: BoardGroup[] = [];
    if (gp.type === "checkbox") {
      list.push({ key: "false", label: <span className="inline-flex items-center gap-1.5"><CheckBox checked={false} size={14} /> {t("チェックなし")}</span>, rows: map.get("false") ?? [] });
      list.push({ key: "true", label: <span className="inline-flex items-center gap-1.5"><CheckBox checked size={14} /> {t("チェックあり")}</span>, rows: map.get("true") ?? [] });
      return list;
    }
    if (gp.type === "person") {
      const ids = [...map.keys()].filter((k) => k !== NONE);
      for (const id of ids) list.push({ key: id, label: <UserChip user={db.compute.users(id)} />, rows: map.get(id) ?? [] });
    } else {
      for (const o of gp.config.options ?? []) list.push({ key: o.id, option: o, label: <OptionTag option={o} dot={gp.type === "status"} />, rows: map.get(o.id) ?? [] });
    }
    // 「なし」は末尾（ドラッグ中に現れても他の列がずれないように）
    list.push({ key: NONE, label: <span className="text-soft">{gp.type === "person" ? t("担当なし") : t("{0}なし", gp.name)}</span>, rows: map.get(NONE) ?? [] });
    return list;
  }, [gp, rows, db.compute]);

  if (!gp) return <NoGroupProp view={view} />;

  const shown = groups.filter((g) => {
    // 「なし」は中身があるとき（またはドラッグ中に値を外すため）だけ表示
    if (g.key === NONE) return g.rows.length > 0 || (!!drag && drag.from !== NONE);
    return !view.config.hideEmptyGroups || g.rows.length > 0;
  });

  const onDrop = (to: string) => {
    if (!drag || !drop) return;
    const row = db.compute.rowById.get(drag.rowId);
    if (!row) return;
    const target = (groups.find((g) => g.key === to)?.rows ?? []).filter((r) => r.id !== row.id);
    const patch: { properties?: Record<string, unknown>; afterId?: string | null; beforeId?: string | null } = {};
    if (drag.from !== to) patch.properties = { [gp.id]: movedValue(row, gp, drag.from, to) };
    if (!sorted) {
      const idx = Math.min(drop.index, target.length);
      if (idx > 0) patch.afterId = target[idx - 1].id;
      else if (target.length) patch.beforeId = target[0].id;
    }
    // 位置も値も変わらないなら何もしない
    if (!patch.properties) {
      const col = groups.find((g) => g.key === to)?.rows ?? [];
      const cur = col.findIndex((r) => r.id === row.id);
      const idx = Math.min(drop.index, target.length);
      if (cur === idx) return;
    }
    if (patch.properties || patch.afterId || patch.beforeId) void db.actions.updateRow(row.id, patch);
  };

  const onOver = (e: React.DragEvent<HTMLDivElement>, key: string) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")].filter((el) => el.dataset.card !== drag.rowId);
    let index = cards.length;
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        index = i;
        break;
      }
    }
    if (drop?.key !== key || drop.index !== index) setDrop({ key, index });
  };

  const create = async (key: string) => {
    const v = initialValue(gp, key);
    const row = await db.actions.createRow({ properties: v === undefined ? {} : { [gp.id]: v } });
    if (row) ui.setEditTitleOf(row.id);
  };

  return (
    <div ref={boxRef} style={{ maxHeight: embedMaxH }} className={clsx("overflow-x-auto scrollbar-thin pb-3", ui.embedded && "overflow-y-auto")}>
      <div className="flex gap-3 items-start pt-2 min-w-max">
        {shown.map((g) => {
          const visibleRows = g.rows;
          const dropIdx = drop?.key === g.key ? drop.index : null;
          let k = 0;
          return (
            <div
              key={g.key}
              className="shrink-0 rounded-lg flex flex-col"
              style={{ width: colW }}
              onDragOver={(e) => onOver(e, g.key)}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.key === g.key ? null : d));
              }}
              onDrop={(e) => {
                e.preventDefault();
                onDrop(g.key);
                setDrag(null);
                setDrop(null);
              }}
            >
              <div className="flex items-center gap-2 px-1 h-8 text-sm">
                {g.option && db.canEdit ? (
                  <button type="button" className="min-w-0 flex" onClick={(e) => setOptMenu({ opt: g.option!, anchor: e.currentTarget })}>
                    {g.label}
                  </button>
                ) : (
                  <span className="min-w-0 flex">{g.label}</span>
                )}
                <span className="text-faint text-[13px]">{g.rows.length}</span>
                <span className="flex-1" />
                {db.canEdit && (
                  <button type="button" className="h-6 w-6 inline-flex items-center justify-center rounded text-faint hover-bg" title={t("新規")} onClick={() => void create(g.key)}>
                    <Plus size={14} />
                  </button>
                )}
              </div>
              <div
                className={clsx(
                  "flex flex-col gap-2 rounded-lg p-1 min-h-[60px] transition-colors",
                  dropIdx != null ? "bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]" : "bg-[var(--bg-soft)] dark:bg-white/[0.03]",
                )}
              >
                {visibleRows.map((r) => {
                  const isDragged = drag?.rowId === r.id && drag.from === g.key;
                  const myIndex = isDragged ? -1 : k++;
                  return (
                    <div key={r.id}>
                      {dropIdx != null && myIndex === dropIdx && <DropLine />}
                      <RowCard
                        row={r}
                        view={view}
                        props={cardProps}
                        previewFallback="none"
                        imageHeight={imgH}
                        draggable={db.canEdit}
                        dragging={isDragged}
                        compact={size === "small"}
                        onDragStart={(e) => {
                          setDrag({ rowId: r.id, from: g.key });
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/x-kumo-row", r.id);
                        }}
                        onDragEnd={() => {
                          setDrag(null);
                          setDrop(null);
                        }}
                      />
                    </div>
                  );
                })}
                {dropIdx != null && dropIdx >= k && <DropLine />}
                {db.canEdit && (
                  <button type="button" className="flex items-center gap-1.5 h-8 px-2 rounded-md text-faint text-sm hover-bg text-left" onClick={() => void create(g.key)}>
                    <Plus size={14} /> {t("新規")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {db.canEdit && gp.type !== "checkbox" && gp.type !== "person" && (
          <div className="shrink-0" style={{ width: colW }}>
            {adding != null ? (
              <input
                autoFocus
                className="input py-1 text-sm"
                placeholder={t("グループ名")}
                value={adding}
                onChange={(e) => setAdding(e.target.value)}
                onBlur={() => {
                  if (adding.trim()) db.actions.addOption(gp, adding.trim());
                  setAdding(null);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    if (adding.trim()) db.actions.addOption(gp, adding.trim());
                    setAdding("");
                  } else if (e.key === "Escape") setAdding(null);
                }}
              />
            ) : (
              <button type="button" className="flex items-center gap-1.5 h-8 px-2 rounded-md text-faint text-sm hover-bg" onClick={() => setAdding("")}>
                <Plus size={14} /> {t("グループを追加")}
              </button>
            )}
          </div>
        )}
      </div>
      {optMenu && (
        <Popover anchor={optMenu.anchor} open onClose={() => setOptMenu(null)}>
          <OptionMenu key={optMenu.opt.id} prop={gp} option={optMenu.opt} onClose={() => setOptMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

function DropLine() {
  return <div className="h-[3px] rounded bg-[var(--accent)] my-0.5" />;
}

function NoGroupProp({ view }: { view: DbView }) {
  const db = useDb();
  const candidates = db.data.properties.filter((p) => GROUPABLE.includes(p.type));
  return (
    <div className="py-10 text-center text-sm text-soft space-y-3">
      <div>{t("ボードをグループ化するプロパティがありません")}</div>
      {db.canEdit && (
        <div className="flex items-center justify-center gap-2 flex-wrap">
          {candidates.map((p) => (
            <button type="button" key={p.id} className="btn text-[13px]" onClick={() => void db.actions.updateView(view.id, { config: { groupBy: p.id } })}>
              {t("「{0}」でグループ化", p.name)}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-primary text-[13px]"
            onClick={async () => {
              const p = await db.actions.createProperty({ name: t("ステータス"), type: "status" });
              if (p) void db.actions.updateView(view.id, { config: { groupBy: p.id } });
            }}
          >
            {t("ステータスを作成")}
          </button>
        </div>
      )}
    </div>
  );
}
