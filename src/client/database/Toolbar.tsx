import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, Copy, Eye, Funnel, Group, Pencil, Plus, Search, Settings2, Trash, X } from "lucide-react";
import type { DbView, ViewType } from "../../shared/types";
import { Popover } from "../components/ui";
import { VIEW_TYPES, ViewIcon, viewMeta } from "./meta";
import { FilterPanel, GroupPanel, LayoutPanel, PropertiesPanel, SortPanel } from "./Panels";
import { operatorLabel, filterKind, needsValue, ME } from "./filters";
import { useDb } from "./useDatabase";
import { t } from "../lib/i18n";

export type PanelName = "filter" | "sort" | "properties" | "settings" | "group";

const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

function IconBtn({
  label,
  active,
  onClick,
  children,
  btnRef,
  showLabel,
}: {
  label: string;
  active?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  btnRef?: React.Ref<HTMLButtonElement>;
  showLabel?: boolean;
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={clsx(
        "inline-flex items-center gap-1 h-7 rounded-md px-1.5 text-[13px] shrink-0 hover-bg",
        active ? "text-[var(--accent)]" : "text-soft",
      )}
    >
      {children}
      {showLabel && <span className="hidden lg:inline">{label}</span>}
    </button>
  );
}

/** ビューのメニュー（名前変更・種類変更・複製・削除） */
function ViewMenu({ view, onClose, onActivate }: { view: DbView; onClose: () => void; onActivate: (id: string) => void }) {
  const db = useDb();
  const [name, setName] = useState(view.name);
  const save = () => {
    const n = name.trim();
    if (n && n !== view.name) void db.actions.updateView(view.id, { name: n });
  };
  const canDelete = db.data.views.length > 1;
  return (
    <div className="w-[240px] p-1 text-sm">
      <div className="p-1 flex items-center gap-1.5">
        <Pencil size={14} className="text-faint shrink-0 ml-1" />
        <input
          className="input py-1"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") {
              save();
              onClose();
            }
          }}
        />
      </div>
      <div className="px-2 pt-1 pb-0.5 text-[11px] text-faint">{t("種類")}</div>
      {VIEW_TYPES.map((vt) => (
        <button
          type="button"
          key={vt.type}
          className={clsx("menu-item py-1", view.type === vt.type && "text-[var(--accent)]")}
          onClick={() => {
            if (vt.type !== view.type) void db.actions.updateView(view.id, { type: vt.type });
            onClose();
          }}
        >
          <vt.icon size={14} strokeWidth={1.8} />
          {vt.label}
        </button>
      ))}
      <div className="my-1 border-t border-c" />
      <button
        type="button"
        className="menu-item"
        onClick={async () => {
          onClose();
          const v = await db.actions.duplicateView(view.id);
          if (v) onActivate(v.id);
        }}
      >
        <Copy size={14} className="text-soft" /> {t("複製")}
      </button>
      <button
        type="button"
        className={clsx("menu-item text-red-600 dark:text-red-400", !canDelete && "opacity-40 pointer-events-none")}
        onClick={() => {
          if (!confirm(t("ビュー「{0}」を削除しますか？", view.name))) return;
          onClose();
          const other = db.data.views.find((v) => v.id !== view.id);
          if (other) onActivate(other.id);
          void db.actions.deleteView(view.id);
        }}
      >
        <Trash size={14} /> {t("削除")}
      </button>
    </div>
  );
}

function AddViewMenu({ onCreated }: { onCreated: (id: string) => void }) {
  const db = useDb();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const create = async (type: ViewType) => {
    setBusy(true);
    const v = await db.actions.createView({ type, name: name.trim() || undefined });
    setBusy(false);
    if (v) onCreated(v.id);
  };
  return (
    <div className={clsx("w-[280px] p-1 text-sm", busy && "opacity-60 pointer-events-none")}>
      <div className="p-1">
        <input className="input py-1 text-[13px]" placeholder={t("ビュー名（省略可）")} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div className="px-2 pt-1 pb-0.5 text-[11px] text-faint">{t("ビューを追加")}</div>
      {VIEW_TYPES.map((vt) => (
        <button type="button" key={vt.type} className="menu-item py-1.5" onClick={() => void create(vt.type)}>
          <vt.icon size={16} className="text-soft shrink-0" strokeWidth={1.7} />
          <span className="flex-1">
            <span className="block">{vt.label}</span>
            <span className="block text-[11px] text-faint">{vt.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** ビューのタブ + 操作ボタン */
export function Toolbar({
  view,
  onActivate,
  search,
  setSearch,
  panel,
  setPanel,
  onNew,
}: {
  view: DbView;
  onActivate: (id: string) => void;
  search: string;
  setSearch: (s: string) => void;
  panel: PanelName | null;
  setPanel: (p: PanelName | null) => void;
  onNew: () => void;
}) {
  const db = useDb();
  const [menu, setMenu] = useState<{ view: DbView; anchor: HTMLElement } | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(!!search);
  const [dragId, setDragId] = useState<string | null>(null);
  const refs = {
    filter: useRef<HTMLButtonElement>(null),
    sort: useRef<HTMLButtonElement>(null),
    group: useRef<HTMLButtonElement>(null),
    properties: useRef<HTMLButtonElement>(null),
    settings: useRef<HTMLButtonElement>(null),
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);
  // アクティブなタブが見えるように（タブ列だけを横スクロール。ページ自体は動かさない）
  useEffect(() => {
    const el = tabsRef.current;
    const tab = el?.querySelector<HTMLElement>(`[data-view="${view.id}"]`);
    if (!el || !tab) return;
    const left = tab.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
    const right = left + tab.offsetWidth;
    if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left - 8);
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth + 8;
  }, [view.id]);

  const toggle = (p: PanelName) => setPanel(panel === p ? null : p);
  const nFilters = (view.config.filters ?? []).length;
  const nSorts = (view.config.sorts ?? []).length;
  const anchor = panel ? refs[panel].current : null;

  return (
    <div className="flex items-center gap-2 border-b border-c min-h-[40px]">
      <div ref={tabsRef} className="flex items-center gap-0.5 overflow-x-auto min-w-0 flex-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {db.data.views.map((v) => {
          const active = v.id === view.id;
          return (
            <button
              type="button"
              key={v.id}
              data-view={v.id}
              draggable={db.canEdit}
              onDragStart={(e) => {
                setDragId(v.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/x-kumo-view", v.id);
              }}
              onDragOver={(e) => dragId && dragId !== v.id && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!dragId || dragId === v.id) return;
                const ids = db.data.views.map((x) => x.id);
                const before = ids.indexOf(dragId) > ids.indexOf(v.id);
                void db.actions.updateView(dragId, before ? { beforeId: v.id } : { afterId: v.id });
                setDragId(null);
              }}
              onDragEnd={() => setDragId(null)}
              onClick={(e) => {
                if (active && db.canEdit) setMenu({ view: v, anchor: e.currentTarget });
                else onActivate(v.id);
              }}
              onContextMenu={(e) => {
                if (!db.canEdit) return;
                e.preventDefault();
                setMenu({ view: v, anchor: e.currentTarget });
              }}
              className={clsx(
                "relative inline-flex items-center gap-1.5 h-[40px] px-2 text-[14px] whitespace-nowrap shrink-0",
                active ? "text-[var(--fg)] font-medium" : "text-soft hover:text-[var(--fg)]",
              )}
            >
              <span className={clsx("inline-flex items-center gap-1.5 rounded-md px-1 py-0.5", !active && "hover-bg")}>
                <ViewIcon type={v.type} size={15} />
                <span className="max-w-[160px] truncate">{v.name}</span>
                {active && db.canEdit && <ChevronDown size={12} className="text-faint" />}
              </span>
              {active && <span className="absolute left-1 right-1 -bottom-px h-[2px] rounded bg-[var(--fg)]" />}
            </button>
          );
        })}
        {db.canEdit && (
          <button type="button" className="inline-flex items-center justify-center h-7 w-7 rounded-md text-faint hover-bg shrink-0" title={t("ビューを追加")} onClick={(e) => setAddAnchor(e.currentTarget)}>
            <Plus size={15} />
          </button>
        )}
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <IconBtn label={t("フィルター")} btnRef={refs.filter} active={nFilters > 0} onClick={() => toggle("filter")}>
          <Funnel size={15} />
          {nFilters > 0 && <span className="text-[11px]">{nFilters}</span>}
        </IconBtn>
        <IconBtn label={t("並べ替え")} btnRef={refs.sort} active={nSorts > 0} onClick={() => toggle("sort")}>
          <ArrowUpDown size={15} />
          {nSorts > 0 && <span className="text-[11px]">{nSorts}</span>}
        </IconBtn>
        {view.type === "board" && (
          <IconBtn label={t("グループ")} btnRef={refs.group} onClick={() => toggle("group")}>
            <Group size={15} />
          </IconBtn>
        )}
        <IconBtn label={t("プロパティ")} btnRef={refs.properties} onClick={() => toggle("properties")}>
          <Eye size={15} />
        </IconBtn>
        <div className={clsx("flex items-center transition-all", searchOpen ? "w-[150px] sm:w-[180px]" : "w-7")}>
          {searchOpen ? (
            <div className="flex items-center gap-1 w-full h-7 rounded-md px-1.5 bg-[var(--bg-hover)]">
              <Search size={14} className="text-faint shrink-0" />
              <input
                ref={searchRef}
                value={search}
                placeholder={t("検索…")}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setSearch("");
                    setSearchOpen(false);
                  }
                }}
                onBlur={() => !search && setSearchOpen(false)}
                className="flex-1 min-w-0 bg-transparent outline-none text-[13px]"
              />
              {search && (
                <button
                  type="button"
                  className="text-faint hover:text-[var(--fg)]"
                  aria-label={t("検索をクリア")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearch("");
                    setSearchOpen(false);
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ) : (
            <IconBtn label={t("検索")} onClick={() => setSearchOpen(true)}>
              <Search size={15} />
            </IconBtn>
          )}
        </div>
        <IconBtn label={t("レイアウト")} btnRef={refs.settings} onClick={() => toggle("settings")}>
          <Settings2 size={15} />
        </IconBtn>
        {db.canEdit && (
          <button type="button" className="btn btn-primary h-7 px-2.5 py-0 text-[13px] ml-1" onClick={onNew}>
            <Plus size={14} className="sm:hidden" />
            <span className="hidden sm:inline">{t("新規")}</span>
          </button>
        )}
      </div>

      <Popover anchor={anchor} open={!!panel && !!anchor} onClose={() => setPanel(null)} placement="bottom-end">
        {panel === "filter" && <FilterPanel view={view} />}
        {panel === "sort" && <SortPanel view={view} />}
        {panel === "group" && <GroupPanel view={view} />}
        {panel === "properties" && <PropertiesPanel view={view} />}
        {panel === "settings" && <LayoutPanel view={view} />}
      </Popover>
      {menu && (
        <Popover anchor={menu.anchor} open onClose={() => setMenu(null)}>
          <ViewMenu view={menu.view} onClose={() => setMenu(null)} onActivate={onActivate} />
        </Popover>
      )}
      <Popover anchor={addAnchor} open={!!addAnchor} onClose={() => setAddAnchor(null)}>
        <AddViewMenu
          onCreated={(id) => {
            setAddAnchor(null);
            onActivate(id);
          }}
        />
      </Popover>
    </div>
  );
}

/** フィルター・並べ替えの概要チップ（ツールバー下） */
export function ActiveChips({ view, setPanel }: { view: DbView; setPanel: (p: PanelName) => void }) {
  const db = useDb();
  const filters = view.config.filters ?? [];
  const sorts = (view.config.sorts ?? []).filter((s) => db.compute.propById.has(s.propertyId));
  if (!filters.length && !sorts.length) return null;
  const valueLabel = (pid: string, v: unknown): string => {
    const p = db.compute.propById.get(pid);
    if (v == null || v === "") return "";
    if (!p) return String(v);
    if (p.type === "select" || p.type === "status" || p.type === "multi_select") return p.config.options?.find((o) => o.id === v)?.name ?? "";
    if (p.type === "person" || p.type === "created_by" || p.type === "last_edited_by") return v === ME ? t("自分") : (db.compute.users(String(v))?.name ?? "");
    if (p.type === "relation") return db.compute.related(p.config.relationDatabaseId)?.rowById.get(String(v))?.title ?? "";
    return String(v);
  };
  return (
    <div className="flex items-center gap-1.5 py-1.5 flex-wrap">
      {sorts.length > 0 && (
        <button type="button" onClick={() => setPanel("sort")} className="inline-flex items-center gap-1 h-6 rounded-full border border-c px-2 text-[12px] text-[var(--accent)] hover-bg">
          {sorts[0].direction === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
          <span className="max-w-[140px] truncate">
            {sorts.length === 1 ? db.compute.propById.get(sorts[0].propertyId)?.name : t("{0}件の並べ替え", sorts.length)}
          </span>
          <ChevronDown size={11} />
        </button>
      )}
      {sorts.length > 0 && filters.length > 0 && <span className="h-4 w-px bg-[var(--border)]" />}
      {filters.map((f) => {
        const p = db.compute.propById.get(f.propertyId);
        if (!p) return null;
        const val = needsValue(f.operator) ? valueLabel(f.propertyId, f.value) : "";
        const activeF = !needsValue(f.operator) || !!val;
        return (
          <button
            type="button"
            key={f.id}
            onClick={() => setPanel("filter")}
            className={clsx(
              "inline-flex items-center gap-1 h-6 rounded-full border px-2 text-[12px] hover-bg max-w-[260px]",
              activeF ? "border-[color-mix(in_srgb,var(--accent)_40%,transparent)] text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_6%,transparent)]" : "border-c text-soft",
            )}
          >
            <span className="truncate">
              {p.name}
              {needsValue(f.operator) ? (val ? `: ${val}` : "") : ` ${operatorLabel(f.operator, filterKind(p))}`}
            </span>
            <ChevronDown size={11} className="shrink-0" />
          </button>
        );
      })}
      {filters.length > 1 && <span className="text-[11px] text-faint">{(view.config.filterMode ?? "and") === "and" ? t("すべて一致") : t("いずれか一致")}</span>}
    </div>
  );
}

export { viewMeta };
