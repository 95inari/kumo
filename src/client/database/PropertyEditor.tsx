import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Ellipsis, ExternalLink, FileText, GripVertical, Link as LinkIcon, Paperclip, Plus, Trash, Upload, X } from "lucide-react";
import type { DbProperty, DbRow, SelectOption } from "../../shared/types";
import { COLOR_NAMES, Popover, Spinner, Toggle, toast } from "../components/ui";
import { uploadFile } from "../lib/api";
import { asDate, asFiles, asIds, dayKey, hasTime, parseDateStr, toISODate, type DateValue, type FileValue } from "./compute";
import { COLOR_LABELS, STATUS_GROUPS } from "./meta";
import { MiniCalendar } from "./MiniCalendar";
import { OptionTag, TextLink, UserChip, isImageFile, safeHref, textLinks } from "./PropertyValue";
import { DbApi } from "./dbApi";
import { dbKey, useDb, useRelatedDatabase } from "./useDatabase";
import { useAutosize } from "./hooks";
import { locale, t } from "../lib/i18n";

const norm = (s: string) => s.normalize("NFKC").toLowerCase();
const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** 直接編集できる型か */
export const isEditableType = (t: DbProperty["type"]) =>
  !["formula", "rollup", "created_time", "created_by", "last_edited_time", "last_edited_by", "char_count"].includes(t);

/** 最新の行・プロパティ（楽観的更新の反映後）を取る */
function useLive(row: DbRow, prop: DbProperty) {
  const db = useDb();
  return {
    db,
    row: db.compute.rowById.get(row.id) ?? row,
    prop: db.compute.propById.get(prop.id) ?? prop,
  };
}

// ======================================================================
// セルの上に重ねて開くエディタ
// ======================================================================
export function CellEditorPopover({
  anchor,
  row,
  prop,
  onClose,
  minWidth,
}: {
  anchor: { x: number; y: number } | HTMLElement | null;
  row: DbRow;
  prop: DbProperty;
  onClose: () => void;
  minWidth?: number;
}) {
  const textual = ["title", "text", "number", "url", "email", "phone"].includes(prop.type);
  const width = textual ? Math.max(minWidth ?? 0, 240) : Math.max(minWidth ?? 0, prop.type === "date" ? 280 : 300);
  return (
    <Popover anchor={anchor} open={!!anchor} onClose={onClose} style={{ width, maxWidth: "calc(100vw - 16px)" }}>
      <PropertyEditorBody row={row} prop={prop} onClose={onClose} />
    </Popover>
  );
}

/** 型ごとの編集UI（ポップオーバーの中身） */
export function PropertyEditorBody({ row, prop, onClose }: { row: DbRow; prop: DbProperty; onClose: () => void }) {
  switch (prop.type) {
    case "title":
    case "text":
    case "number":
    case "url":
    case "email":
    case "phone":
      return <TextEditor row={row} prop={prop} onClose={onClose} />;
    case "select":
    case "status":
    case "multi_select":
      return <SelectEditor row={row} prop={prop} onClose={onClose} />;
    case "date":
      return <DateEditor row={row} prop={prop} onClose={onClose} />;
    case "person":
      return <PersonEditor row={row} prop={prop} />;
    case "files":
      return <FilesEditor row={row} prop={prop} />;
    case "relation":
      return <RelationEditor row={row} prop={prop} />;
    default:
      return <div className="p-3 text-sm text-faint">{t("このプロパティは自動で計算されます")}</div>;
  }
}

// ======================================================================
// テキスト・数値・URL など
// ======================================================================
/** いまの言語の小数点（"." か ","） */
const DECIMAL_SEPARATOR = (() => {
  try {
    return new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";
  } catch {
    return ".";
  }
})();

/**
 * 区切り文字を "." の小数点だけにそろえる。
 * 両方あれば後ろにある方が小数点（"1.234,5" / "1,234.5"）。片方だけなら、その言語の小数点はそのまま小数点、
 * そうでない方は後ろがちょうど 3 桁のときだけ桁区切り（"1,234" / "1.234"）、それ以外は小数点として扱う（"1.5" / "1,5"）。
 */
function normalizeSeparators(v: string): string {
  const lastDot = v.lastIndexOf(".");
  const lastComma = v.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const [dec, grp] = lastDot > lastComma ? [".", ","] : [",", "."];
    return v.split(grp).join("").replace(dec, ".");
  }
  const sep = lastDot >= 0 ? "." : lastComma >= 0 ? "," : null;
  if (!sep) return v;
  const parts = v.split(sep);
  if (parts.length > 2) return parts.join("");
  if (sep === DECIMAL_SEPARATOR) return parts.join(".");
  return parts[1].length === 3 ? parts.join("") : parts.join(".");
}

export function parseNumberInput(s: string, percent: boolean): number | null {
  const v = normalizeSeparators(
    s.replace(/[０-９．，－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[¥$￥€£%'\s  ]/g, ""),
  );
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return percent ? n / 100 : n;
}

function TextEditor({ row: row0, prop: prop0, onClose }: { row: DbRow; prop: DbProperty; onClose: () => void }) {
  const { db, row, prop } = useLive(row0, prop0);
  const raw = row.properties[prop.id];
  const percent = prop.type === "number" && prop.config.numberFormat === "percent";
  const initial =
    prop.type === "title"
      ? row.title
      : prop.type === "number"
        ? typeof raw === "number"
          ? String(percent ? Math.round(raw * 100 * 1e8) / 1e8 : raw)
          : ""
        : typeof raw === "string"
          ? raw
          : "";
  const [value, setValue] = useState(initial);
  const latest = useRef(value);
  latest.current = value;
  const ta = useRef<HTMLTextAreaElement>(null);
  useAutosize(ta, value);
  const multiline = prop.type === "title" || prop.type === "text";
  const links = prop.type === "text" ? [...new Set(textLinks(value).map(({ url }) => url))] : [];

  // 閉じたときに保存（Esc・外側クリック・Enter）
  useEffect(() => {
    const rowId = row.id;
    return () => {
      const v = latest.current;
      if (v === initial) return;
      if (prop.type === "title") void db.actions.updateRow(rowId, { title: v.replace(/\n/g, " ") });
      else if (prop.type === "number") {
        const n = parseNumberInput(v, percent);
        if (v.trim() && n == null) toast(t("数値を入力してください"), "error");
        else void db.actions.setValue(rowId, prop.id, n);
      } else void db.actions.setValue(rowId, prop.id, v.trim() === "" ? null : prop.type === "text" ? v : v.trim());
    };
    // 初期値だけを基準にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (composing(e)) return;
    if (e.key === "Enter" && (!e.shiftKey || !multiline || prop.type === "title")) {
      e.preventDefault();
      onClose();
    }
  };

  const link =
    value.trim() && (prop.type === "url" || prop.type === "email" || prop.type === "phone")
      ? prop.type === "email"
        ? `mailto:${value.trim()}`
        : prop.type === "phone"
          ? `tel:${value.trim()}`
          : safeHref(value.trim())
      : null;

  return (
    <div className="p-1.5">
      {multiline ? (
        <>
          <textarea
            ref={ta}
            autoFocus
            rows={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            placeholder={prop.type === "title" ? t("無題") : t("テキストを入力…")}
            className={clsx("w-full resize-none bg-transparent outline-none text-sm px-1.5 py-1 leading-6 max-h-[50vh]", prop.type === "title" && "font-medium")}
          />
          {links.length > 0 && (
            <ul className="max-h-28 space-y-1 overflow-y-auto border-t border-c px-1.5 pt-1.5 text-sm">
              {links.map((url) => (
                <li key={url}>
                  <TextLink url={url} className="block truncate" />
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <div className="flex items-center gap-1">
          <input
            autoFocus
            value={value}
            inputMode={prop.type === "number" ? "decimal" : prop.type === "phone" ? "tel" : prop.type === "email" ? "email" : prop.type === "url" ? "url" : undefined}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={prop.type === "number" ? (percent ? t("数値（%）") : t("数値")) : prop.type === "url" ? "https://" : prop.type === "email" ? "name@example.com" : t("電話番号")}
            className={clsx("w-full bg-transparent outline-none text-sm px-1.5 py-1 leading-6", prop.type === "number" && "tabular-nums")}
          />
          {link && (
            <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-ghost p-1 shrink-0" title={t("開く")}>
              <ExternalLink size={14} />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

// ======================================================================
// セレクト / マルチセレクト / ステータス
// ======================================================================
function SelectEditor({ row: row0, prop: prop0, onClose }: { row: DbRow; prop: DbProperty; onClose: () => void }) {
  const { db, row, prop } = useLive(row0, prop0);
  const multi = prop.type === "multi_select";
  const raw = row.properties[prop.id];
  const selected = multi ? asIds(raw) : typeof raw === "string" && raw ? [raw] : [];
  const options = prop.config.options ?? [];
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [menu, setMenu] = useState<{ opt: SelectOption; anchor: HTMLElement } | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const canEdit = db.canEdit;

  const filtered = q.trim() ? options.filter((o) => norm(o.name).includes(norm(q.trim()))) : options;
  const exact = options.find((o) => norm(o.name) === norm(q.trim()));
  const canCreate = canEdit && !!q.trim() && !exact;
  const total = filtered.length + (canCreate ? 1 : 0);
  useEffect(() => setActive(0), [q]);

  const setIds = (ids: string[]) => void db.actions.setValue(row.id, prop.id, multi ? (ids.length ? ids : null) : (ids[0] ?? null));
  const choose = (o: SelectOption) => {
    if (multi) {
      setIds(selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id]);
      setQ("");
    } else {
      setIds([o.id]);
      onClose();
    }
  };
  const create = () => {
    const name = q.trim();
    if (!name) return;
    const o = db.actions.addOption(prop, name);
    if (multi) {
      setIds([...selected, o.id]);
      setQ("");
    } else {
      setIds([o.id]);
      onClose();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(total - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active < filtered.length) choose(filtered[active]);
      else if (canCreate) create();
    } else if (e.key === "Backspace" && !q && selected.length) {
      setIds(selected.slice(0, -1));
    }
  };

  const reorder = (from: number, to: number) => {
    if (from === to) return;
    void db.actions.updateOptions(prop, (opts) => {
      const xs = [...opts];
      const [m] = xs.splice(from, 1);
      xs.splice(to, 0, m);
      return xs;
    });
  };

  const renderOption = (o: SelectOption, idx: number) => {
    const i = filtered.indexOf(o);
    const isSel = selected.includes(o.id);
    return (
      <div
        key={o.id}
        data-active={i === active}
        className={clsx("menu-item group/opt py-1 pr-1", dragIdx != null && "cursor-grabbing")}
        onMouseEnter={() => setActive(i)}
        onClick={() => choose(o)}
        draggable={canEdit && !q}
        onDragStart={(e) => {
          setDragIdx(idx);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/x-kumo-option", o.id);
        }}
        onDragOver={(e) => {
          if (dragIdx == null) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragIdx != null) reorder(dragIdx, idx);
          setDragIdx(null);
        }}
        onDragEnd={() => setDragIdx(null)}
      >
        {canEdit && !q && <GripVertical size={12} className="text-faint opacity-0 group-hover/opt:opacity-100 shrink-0 -ml-1 cursor-grab" />}
        <span className="flex-1 min-w-0 flex">
          <OptionTag option={o} dot={prop.type === "status"} />
        </span>
        {isSel && <Check size={14} className="text-soft shrink-0" />}
        {canEdit && (
          <button
            type="button"
            className="p-0.5 rounded hover-bg opacity-0 group-hover/opt:opacity-100 shrink-0"
            aria-label={t("オプションを編集")}
            onClick={(e) => {
              e.stopPropagation();
              setMenu({ opt: o, anchor: e.currentTarget });
            }}
          >
            <Ellipsis size={14} className="text-soft" />
          </button>
        )}
      </div>
    );
  };

  const groups =
    prop.type === "status" && !q.trim()
      ? STATUS_GROUPS.map((g) => ({ ...g, items: options.filter((o) => (o.group ?? "todo") === g.value) }))
      : null;

  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-c bg-[var(--bg-soft)] rounded-t-lg">
        {selected.map((id) => {
          const o = options.find((x) => x.id === id);
          if (!o) return null;
          return <OptionTag key={id} option={o} dot={prop.type === "status"} onRemove={canEdit ? () => setIds(selected.filter((x) => x !== id)) : undefined} />;
        })}
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={selected.length ? "" : canEdit ? t("オプションを検索または作成") : t("オプションを検索")}
          className="flex-1 min-w-[80px] bg-transparent outline-none py-0.5 text-sm"
        />
      </div>
      <div className="p-1 max-h-[320px] overflow-auto scrollbar-thin">
        <div className="px-2 py-1 text-xs text-faint">{canEdit ? t("オプションを選択するか、作成します") : t("オプションを選択")}</div>
        {groups
          ? groups.map((g) => (
              <div key={g.value}>
                <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-faint">{g.label}</div>
                {g.items.map((o) => renderOption(o, options.indexOf(o)))}
              </div>
            ))
          : filtered.map((o) => renderOption(o, options.indexOf(o)))}
        {canCreate && (
          <div data-active={active === filtered.length} className="menu-item py-1" onMouseEnter={() => setActive(filtered.length)} onClick={create}>
            <span className="text-soft shrink-0">{t("作成")}</span>
            <OptionTag name={q.trim()} color="gray" dot={prop.type === "status"} />
          </div>
        )}
        {!filtered.length && !canCreate && <div className="px-2 py-2 text-faint text-xs">{t("該当するオプションがありません")}</div>}
      </div>
      {menu && (
        <Popover anchor={menu.anchor} open onClose={() => setMenu(null)} placement="right-start">
          <OptionMenu key={menu.opt.id} prop={prop} option={menu.opt} onClose={() => setMenu(null)} />
        </Popover>
      )}
    </div>
  );
}

/** 選択肢1つの編集（名前・色・グループ・削除） */
export function OptionMenu({ prop: prop0, option, onClose }: { prop: DbProperty; option: SelectOption; onClose: () => void }) {
  const db = useDb();
  const prop = db.compute.propById.get(prop0.id) ?? prop0;
  const opt = prop.config.options?.find((o) => o.id === option.id) ?? option;
  const [name, setName] = useState(opt.name);
  const saveName = () => {
    const n = name.trim();
    if (n && n !== opt.name) void db.actions.updateOptions(prop, (os) => os.map((o) => (o.id === opt.id ? { ...o, name: n } : o)));
  };
  const patch = (p: Partial<SelectOption>) => void db.actions.updateOptions(prop, (os) => os.map((o) => (o.id === opt.id ? { ...o, ...p } : o)));
  return (
    <div className="w-[220px] p-1 text-sm">
      <div className="p-1">
        <input
          className="input py-1"
          autoFocus
          value={name}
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
      <button
        type="button"
        className="menu-item text-red-600 dark:text-red-400"
        onClick={() => {
          void db.actions.updateOptions(prop, (os) => os.filter((o) => o.id !== opt.id));
          onClose();
        }}
      >
        <Trash size={14} /> {t("削除")}
      </button>
      {prop.type === "status" && (
        <>
          <div className="my-1 border-t border-c" />
          <div className="px-2 py-1 text-[11px] text-faint">{t("グループ")}</div>
          {STATUS_GROUPS.map((g) => (
            <button type="button" key={g.value} className="menu-item py-1" onClick={() => patch({ group: g.value })}>
              <span className="flex-1">{g.label}</span>
              {(opt.group ?? "todo") === g.value && <Check size={14} />}
            </button>
          ))}
        </>
      )}
      <div className="my-1 border-t border-c" />
      <div className="px-2 py-1 text-[11px] text-faint">{t("色")}</div>
      {(["default", ...COLOR_NAMES] as string[]).map((c) => (
        <button type="button" key={c} className="menu-item py-1" onClick={() => patch({ color: c })}>
          <OptionTag name="" color={c} className="!w-4 !h-4 !p-0" />
          <span className="flex-1">{COLOR_LABELS[c] ?? c}</span>
          {opt.color === c && <Check size={14} />}
        </button>
      ))}
    </div>
  );
}

// ======================================================================
// 日付
// ======================================================================
function toInputValue(s: string | null | undefined, includeTime: boolean): string {
  if (!s) return "";
  const d = parseDateStr(s);
  if (!d) return "";
  if (!includeTime) return toISODate(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${toISODate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromInputValue(v: string, includeTime: boolean): string | null {
  if (!v) return null;
  if (!includeTime) return v.slice(0, 10);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** 日を選んだとき、元の時刻を保つ */
function withDay(day: Date, prev: string | null | undefined, includeTime: boolean): string {
  if (!includeTime) return toISODate(day);
  const p = parseDateStr(prev ?? "");
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), p && hasTime(prev) ? p.getHours() : 9, p && hasTime(prev) ? p.getMinutes() : 0);
  return d.toISOString();
}

function DateEditor({ row: row0, prop: prop0, onClose }: { row: DbRow; prop: DbProperty; onClose: () => void }) {
  const { db, row, prop } = useLive(row0, prop0);
  const dv = asDate(row.properties[prop.id]);
  const includeTime = !!prop.config.dateIncludeTime;
  const [hasEnd, setHasEnd] = useState(!!dv?.end);
  const [target, setTarget] = useState<"start" | "end">("start");
  const save = (next: DateValue | null) => void db.actions.setValue(row.id, prop.id, next);
  const start = parseDateStr(dv?.start);
  const end = parseDateStr(dv?.end ?? null);

  const pick = (day: Date) => {
    if (!hasEnd || target === "start" || !dv) {
      const s = withDay(day, dv?.start, includeTime);
      let e = hasEnd ? (dv?.end ?? s) : null;
      if (e && (parseDateStr(e)?.getTime() ?? 0) < (parseDateStr(s)?.getTime() ?? 0)) e = s;
      save({ start: s, end: e });
      if (hasEnd) setTarget("end");
    } else {
      let e = withDay(day, dv.end ?? dv.start, includeTime);
      let s = dv.start;
      if ((parseDateStr(e)?.getTime() ?? 0) < (parseDateStr(s)?.getTime() ?? 0)) [s, e] = [e, s];
      save({ start: s, end: e });
      setTarget("start");
    }
  };

  const toggleTime = (on: boolean) => {
    void db.actions.updatePropertyConfig(prop, { dateIncludeTime: on });
    if (!dv) return;
    if (!on) save({ start: dayKey(dv.start) ?? dv.start, end: dv.end ? (dayKey(dv.end) ?? dv.end) : null });
  };

  return (
    <div className="p-2 text-sm space-y-2">
      <div className={clsx("grid gap-1.5", hasEnd ? "grid-cols-2" : "grid-cols-1")}>
        <input
          type={includeTime ? "datetime-local" : "date"}
          className={clsx("input py-1 text-[13px]", hasEnd && target === "start" && "border-[var(--accent)]")}
          value={toInputValue(dv?.start, includeTime)}
          onFocus={() => setTarget("start")}
          onChange={(e) => {
            const s = fromInputValue(e.target.value, includeTime);
            if (!s) return save(null);
            save({ start: s, end: hasEnd ? (dv?.end ?? s) : null });
          }}
        />
        {hasEnd && (
          <input
            type={includeTime ? "datetime-local" : "date"}
            className={clsx("input py-1 text-[13px]", target === "end" && "border-[var(--accent)]")}
            value={toInputValue(dv?.end ?? null, includeTime)}
            onFocus={() => setTarget("end")}
            onChange={(e) => {
              const en = fromInputValue(e.target.value, includeTime);
              if (!dv) return;
              save({ start: dv.start, end: en });
            }}
          />
        )}
      </div>
      <MiniCalendar start={start} end={hasEnd ? end : null} onPick={pick} />
      <div className="border-t border-c pt-2 space-y-1.5">
        <label className="flex items-center justify-between gap-2 px-1">
          <span>{t("終了日")}</span>
          <Toggle
            checked={hasEnd}
            onChange={(v) => {
              setHasEnd(v);
              if (dv) save({ start: dv.start, end: v ? (dv.end ?? dv.start) : null });
              setTarget(v ? "end" : "start");
            }}
            disabled={!db.canEdit}
          />
        </label>
        <label className="flex items-center justify-between gap-2 px-1">
          <span>{t("時刻を含める")}</span>
          <Toggle checked={includeTime} onChange={toggleTime} disabled={!db.canEdit} />
        </label>
        <button
          type="button"
          className="menu-item text-soft"
          onClick={() => {
            save(null);
            onClose();
          }}
        >
          <X size={14} /> {t("クリア")}
        </button>
      </div>
    </div>
  );
}

// ======================================================================
// ユーザー
// ======================================================================
function PersonEditor({ row: row0, prop: prop0 }: { row: DbRow; prop: DbProperty }) {
  const { db, row, prop } = useLive(row0, prop0);
  const selected = asIds(row.properties[prop.id]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const users = db.users.filter((u) => !q.trim() || norm(u.name).includes(norm(q.trim())));
  useEffect(() => setActive(0), [q]);
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    void db.actions.setValue(row.id, prop.id, next.length ? next : null);
  };
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-c bg-[var(--bg-soft)] rounded-t-lg">
        {selected.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded bg-[var(--bg-hover)] pl-0.5 pr-1 py-0.5">
            <UserChip user={db.compute.users(id)} size={18} />
            <button type="button" className="opacity-60 hover:opacity-100" onClick={() => toggle(id)} aria-label={t("削除")}>
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(users.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter" && users[active]) {
              e.preventDefault();
              toggle(users[active].id);
              setQ("");
            } else if (e.key === "Backspace" && !q && selected.length) toggle(selected[selected.length - 1]);
          }}
          placeholder={selected.length ? "" : t("ユーザーを検索")}
          className="flex-1 min-w-[80px] bg-transparent outline-none py-0.5"
        />
      </div>
      <div className="p-1 max-h-[300px] overflow-auto scrollbar-thin">
        {users.map((u, i) => (
          <button type="button" key={u.id} data-active={i === active} className="menu-item" onMouseEnter={() => setActive(i)} onClick={() => toggle(u.id)}>
            <span className="flex-1 min-w-0 flex">
              <UserChip user={u} />
            </span>
            {selected.includes(u.id) && <Check size={14} className="text-soft" />}
          </button>
        ))}
        {!users.length && <div className="px-2 py-2 text-xs text-faint">{t("ユーザーが見つかりません")}</div>}
      </div>
    </div>
  );
}

// ======================================================================
// ファイル
// ======================================================================
function FilesEditor({ row: row0, prop: prop0 }: { row: DbRow; prop: DbProperty }) {
  const { db, row, prop } = useLive(row0, prop0);
  const files = asFiles(row.properties[prop.id]);
  const filesRef = useRef(files);
  filesRef.current = files;
  const [busy, setBusy] = useState(0);
  const [link, setLink] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const save = (next: FileValue[]) => void db.actions.setValue(row.id, prop.id, next.length ? next : null);

  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    const arr = [...list];
    setBusy((b) => b + arr.length);
    for (const f of arr) {
      try {
        const r = await uploadFile(f);
        save([...filesRef.current, { url: r.url, name: r.name }]);
        filesRef.current = [...filesRef.current, { url: r.url, name: r.name }];
      } catch (e) {
        toast(t("アップロードできませんでした: {0}", (e as Error).message), "error");
      } finally {
        setBusy((b) => b - 1);
      }
    }
  };

  const addLink = () => {
    const u = link.trim();
    if (!u) return;
    const url = safeHref(u);
    save([...files, { url, name: decodeURIComponent(url.split("/").pop() || url) || url }]);
    setLink("");
  };

  return (
    <div className="p-1 text-sm">
      {files.length > 0 && (
        <div className="mb-1 max-h-[260px] overflow-auto scrollbar-thin">
          {files.map((f, i) => (
            <div key={i} className="menu-item group/f py-1">
              {isImageFile(f) ? (
                <img src={f.url} alt="" className="h-8 w-8 rounded object-cover border border-c shrink-0" />
              ) : (
                <Paperclip size={14} className="text-faint shrink-0" />
              )}
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="flex-1 min-w-0 truncate hover:underline" title={f.name}>
                {f.name}
              </a>
              {db.canEdit && (
                <button
                  type="button"
                  className="p-0.5 rounded hover-bg opacity-60 hover:opacity-100 shrink-0"
                  aria-label={t("削除")}
                  onClick={() => save(files.filter((_, j) => j !== i))}
                >
                  <Trash size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {db.canEdit && (
        <>
          <input ref={input} type="file" multiple className="hidden" onChange={(e) => void upload(e.target.files).then(() => (e.target.value = ""))} />
          <button type="button" className="menu-item" onClick={() => input.current?.click()} disabled={busy > 0}>
            {busy > 0 ? <Spinner className="h-3.5 w-3.5" /> : <Upload size={14} className="text-soft" />}
            {busy > 0 ? t("アップロード中…") : t("ファイルをアップロード")}
          </button>
          <div className="flex items-center gap-1 p-1">
            <LinkIcon size={14} className="text-faint shrink-0 ml-1" />
            <input
              className="input py-1 text-[13px]"
              placeholder={t("リンクを貼り付け")}
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (composing(e)) return;
                if (e.key === "Enter") addLink();
              }}
            />
            <button type="button" className="btn py-1 text-[13px]" onClick={addLink} disabled={!link.trim()}>
              {t("追加")}
            </button>
          </div>
        </>
      )}
      {!files.length && !db.canEdit && <div className="px-2 py-2 text-xs text-faint">{t("ファイルはありません")}</div>}
    </div>
  );
}

// ======================================================================
// リレーション
// ======================================================================
function RelationEditor({ row: row0, prop: prop0 }: { row: DbRow; prop: DbProperty }) {
  const { db, row, prop } = useLive(row0, prop0);
  const qc = useQueryClient();
  const relId = prop.config.relationDatabaseId;
  const self = relId === db.databaseId;
  const relQ = useRelatedDatabase(relId, !self);
  const relData = self ? db.data : relQ.data;
  const ids = asIds(row.properties[prop.id]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  const rowsById = useMemo(() => new Map((relData?.rows ?? []).map((r) => [r.id, r])), [relData]);

  if (!relId) return <div className="p-3 text-sm text-faint">{t("プロパティの設定でリレーション先のデータベースを選択してください")}</div>;
  if (!relData)
    return (
      <div className="p-3 text-sm text-faint flex items-center gap-2">
        {relQ.isError ? t("関連先のデータベースを読み込めません（権限がない可能性があります）") : <Spinner />}
      </div>
    );

  const linked = ids.map((id) => rowsById.get(id)).filter((r): r is DbRow => !!r);
  const others = relData.rows.filter((r) => !ids.includes(r.id) && (!q.trim() || norm(r.title || t("無題")).includes(norm(q.trim())))).slice(0, 100);
  const canCreate = db.canEdit && !!q.trim();
  const save = (next: string[]) => void db.actions.setValue(row.id, prop.id, next.length ? next : null);
  const add = (id: string) => {
    save([...ids, id]);
    setQ("");
  };
  const remove = (id: string) => save(ids.filter((x) => x !== id));
  const create = async () => {
    const title = q.trim();
    if (!title) return;
    setCreating(true);
    try {
      const page = await DbApi.createRow(relId, { title });
      add(page.id);
      void qc.invalidateQueries({ queryKey: dbKey(relId) });
    } catch (e) {
      toast(t("作成できませんでした: {0}", (e as Error).message), "error");
    } finally {
      setCreating(false);
    }
  };
  const total = others.length + (canCreate ? 1 : 0);

  const item = (r: DbRow, right: ReactNode, onClick: () => void, i?: number) => (
    <div
      key={r.id}
      data-active={i != null && i === active}
      className="menu-item group/r py-1"
      onMouseEnter={() => i != null && setActive(i)}
      onClick={onClick}
    >
      {r.icon ? <span className="shrink-0 w-4 text-center">{r.icon}</span> : <FileText size={14} className="text-faint shrink-0" />}
      <span className={clsx("flex-1 min-w-0 truncate", !r.title && "text-faint")}>{r.title || t("無題")}</span>
      {right}
    </div>
  );

  return (
    <div className="text-sm">
      <div className="px-2 py-1.5 border-b border-c bg-[var(--bg-soft)] rounded-t-lg flex items-center gap-2">
        <span className="text-xs text-faint shrink-0 truncate max-w-[40%]">{relData.database.icon ?? "🗂️"} {relData.database.title || t("無題")}</span>
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(total - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (active < others.length) add(others[active].id);
              else if (canCreate) void create();
            }
          }}
          placeholder={t("ページを検索")}
          className="flex-1 min-w-0 bg-transparent outline-none py-0.5"
        />
      </div>
      <div className="p-1 max-h-[340px] overflow-auto scrollbar-thin">
        {linked.length > 0 && (
          <>
            <div className="px-2 py-1 text-[11px] text-faint">{t("リンク済み")}</div>
            {linked.map((r) =>
              item(
                r,
                db.canEdit ? (
                  <button
                    type="button"
                    className="p-0.5 rounded hover-bg opacity-60 hover:opacity-100 shrink-0"
                    aria-label={t("リンクを解除")}
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(r.id);
                    }}
                  >
                    <X size={13} />
                  </button>
                ) : null,
                () => db.openRow(r.id),
              ),
            )}
            <div className="my-1 border-t border-c" />
          </>
        )}
        {db.canEdit && (
          <>
            <div className="px-2 py-1 text-[11px] text-faint">{q.trim() ? t("検索結果") : t("ページをリンク")}</div>
            {others.map((r, i) => item(r, <Plus size={13} className="text-faint opacity-0 group-hover/r:opacity-100 shrink-0" />, () => add(r.id), i))}
            {!others.length && !canCreate && <div className="px-2 py-2 text-xs text-faint">{t("ページがありません")}</div>}
            {canCreate && (
              <div data-active={active === others.length} className="menu-item py-1" onMouseEnter={() => setActive(others.length)} onClick={() => void create()}>
                {creating ? <Spinner className="h-3.5 w-3.5" /> : <Plus size={14} className="text-soft" />}
                <span className="truncate">{t("「{0}」を新規作成", q.trim())}</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
