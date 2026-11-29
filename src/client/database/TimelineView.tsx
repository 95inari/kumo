import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import clsx from "clsx";
import { CalendarOff, ChevronDown, ChevronRight, CircleCheck, FileText, Link2Off, PanelLeftClose, PanelLeftOpen, Plus, Settings2, TriangleAlert } from "lucide-react";
import type { DbProperty, DbRow, DbView, User } from "../../shared/types";
import { Avatar, Popover, TAG_COLORS, toast } from "../components/ui";
import { asDate, asIds, optionById, toISODate, type DateValue, type LiteUser } from "./compute";
import { applyView, defaultsFromFilters } from "./filters";
import { InlineTitle } from "./Card";
import { CheckBox, OptionTag, PropertyValue, UserChip } from "./PropertyValue";
import { readLocal, useEmbedMaxHeight, useIsNarrow, writeLocal } from "./hooks";
import { useDb, useDbUi } from "./useDatabase";
import {
  buildLines,
  buildTicks,
  computeRange,
  dayNum,
  DEFAULT_DAYS,
  deltaDays,
  dependsOn,
  depPath,
  EXTEND,
  formatSpan,
  isConflict,
  isZoom,
  moveSpan,
  pxPerDay,
  resizeSpan,
  spanOf,
  valueFor,
  visibleTicks,
  visibleWindow,
  weekday,
  type Line,
  type Span,
  type Zoom,
} from "./timeline/layout";
import { beginPointer } from "./timeline/pointer";
import { buildGroups, initialGroupValue, TL_GROUPABLE, type TlGroup } from "./timeline/groups";
import { selfRelations, TimelineSettings, ZoomSwitch } from "./timeline/Settings";
import { t } from "../lib/i18n";

const LINE_H = 36;
const BAR_H = 24;
const UPPER_H = 22;
const LOWER_H = 30;
const HEADER_H = UPPER_H + LOWER_H;
const COL_W = 132;
const DIAMOND = 14;

/** 選択肢の色（ひし形・アクセント用の中間色） */
const ACCENT: Record<string, string> = {
  default: "#9b9a97",
  gray: "#9b9a97",
  brown: "#a27763",
  orange: "#d9730d",
  yellow: "#cb912f",
  green: "#448361",
  blue: "#337ea9",
  purple: "#9065b0",
  pink: "#c14c8a",
  red: "#d44c47",
};

type DragState =
  | { kind: "move" | "start" | "end"; rowId: string; span: Span }
  | { kind: "create"; group: string; a: number; b: number }
  | { kind: "link"; fromId: string; x1: number; y1: number; x: number; y: number; over: string | null }
  | { kind: "place"; rowId: string; cx: number; cy: number; day: number | null };

const liteToUser = (u: LiteUser | undefined): User | null => (u ? { ...u, email: "", role: "member" } : null);

/** タイムライン（ガント）ビュー */
export function TimelineView({ view, rows, onNewRow }: { view: DbView; rows: DbRow[]; onNewRow: () => void }) {
  const db = useDb();
  const configured = view.config.timelineBy ? db.compute.propById.get(view.config.timelineBy) : undefined;
  const dp = configured?.type === "date" ? configured : db.data.properties.find((p) => p.type === "date");
  if (!dp) return <NoDateProp view={view} />;
  return <Timeline key={view.id} view={view} rows={rows} dp={dp} onNewRow={onNewRow} />;
}

function NoDateProp({ view }: { view: DbView }) {
  const db = useDb();
  return (
    <div className="py-10 text-center text-sm text-soft space-y-3">
      <CalendarOff size={28} className="mx-auto text-faint" strokeWidth={1.5} />
      <div>{t("タイムラインに表示する日付プロパティがありません")}</div>
      {db.canEdit && (
        <button
          type="button"
          className="btn btn-primary text-[13px]"
          onClick={async () => {
            const p = await db.actions.createProperty({ name: t("期間"), type: "date" });
            if (p) void db.actions.updateView(view.id, { config: { timelineBy: p.id } });
          }}
        >
          {t("「期間」プロパティを作成")}
        </button>
      )}
    </div>
  );
}

function readSet(key: string): Set<string> {
  try {
    const v = JSON.parse(readLocal(key) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function Timeline({ view, rows, dp, onNewRow }: { view: DbView; rows: DbRow[]; dp: DbProperty; onNewRow: () => void }) {
  const db = useDb();
  const ui = useDbUi();
  const cfg = view.config;
  const canEdit = db.canEdit;
  const narrow = useIsNarrow(640);
  const props = db.data.properties;

  // ---------- 設定 ----------
  const [zoom, setZoom] = useState<Zoom>(() => (isZoom(cfg.timelineZoom) ? cfg.timelineZoom : "week"));
  const px = pxPerDay(zoom);
  const gpRaw = cfg.groupBy ? db.compute.propById.get(cfg.groupBy) : undefined;
  const gp = gpRaw && TL_GROUPABLE.includes(gpRaw.type) ? gpRaw : undefined;
  const statusProp = props.find((p) => p.type === "status");
  const colorProp = gp && (gp.type === "status" || gp.type === "select") ? gp : statusProp;
  const personProp = gp?.type === "person" ? gp : props.find((p) => p.type === "person");
  const depProp = cfg.timelineDependency ? selfRelations(props, db.databaseId).find((p) => p.id === cfg.timelineDependency) : undefined;
  const columns = useMemo(
    () => (cfg.timelineColumns ?? []).map((id) => db.compute.propById.get(id)).filter((p): p is DbProperty => !!p && p.type !== "title"),
    [cfg.timelineColumns, db.compute],
  );

  const paneKey = `kumo-tl-pane:${view.id}`;
  const [paneOpen, setPaneOpen] = useState(() => readLocal(paneKey) !== "0");
  const titleW = narrow ? 148 : 264;
  const leftW = paneOpen ? titleW + (narrow ? 0 : columns.length * COL_W) : 0;

  const trayKey = `kumo-tl-tray:${view.id}`;
  const [trayOpen, setTrayOpen] = useState(() => readLocal(trayKey) !== "0");
  const colKey = `kumo-tl-collapsed:${view.id}`;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readSet(colKey));

  // ---------- 保存中の値（応答までバーが戻らないように） ----------
  const [pending, setPending] = useState<Record<string, DateValue>>({});
  const pendingVer = useRef(new Map<string, number>());

  const rowMap = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const spans = useMemo(() => {
    const m = new Map<string, Span>();
    for (const r of rows) {
      const sp = spanOf(pending[r.id] ?? asDate(r.properties[dp.id]));
      if (sp) m.set(r.id, sp);
    }
    return m;
  }, [rows, dp.id, pending]);
  const undated = useMemo(() => rows.filter((r) => !spans.has(r.id)), [rows, spans]);
  const dated = useMemo(() => rows.filter((r) => spans.has(r.id)), [rows, spans]);

  const groups = useMemo(() => buildGroups(dated, gp, db.compute, cfg.hideEmptyGroups), [dated, gp, db.compute, cfg.hideEmptyGroups]);
  const groupByKey = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups]);
  const lines = useMemo(() => buildLines(groups, collapsed, { headers: !!gp, newLine: canEdit }), [groups, collapsed, gp, canEdit]);
  const lineOf = useMemo(() => {
    const m = new Map<string, number>();
    lines.forEach((l, i) => {
      if (l.kind === "row" && !m.has(l.rowId)) m.set(l.rowId, i);
    });
    return m;
  }, [lines]);

  // ---------- 範囲・スクロール ----------
  const today = dayNum(new Date());
  const bounds = useMemo(() => {
    let min: number | null = null;
    let max: number | null = null;
    for (const sp of spans.values()) {
      if (min == null || sp.s < min) min = sp.s;
      if (max == null || sp.e > max) max = sp.e;
    }
    return { min, max };
  }, [spans]);
  const [extra, setExtra] = useState({ before: 0, after: 0 });
  const extraRef = useRef(extra);
  extraRef.current = extra;
  const [vp, setVp] = useState({ top: 0, left: 0, w: 0, h: 0 });
  const chartVisW = Math.max(0, vp.w - leftW);
  const range = useMemo(
    () => computeRange(bounds.min, bounds.max, today, zoom, extra.before, extra.after, Math.ceil(chartVisW / px) + 14),
    [bounds.min, bounds.max, today, zoom, extra.before, extra.after, chartVisW, px],
  );
  const chartW = Math.round((range.end - range.start) * px);
  const totalW = leftW + chartW;
  const bodyH = Math.max((lines.length + 1) * LINE_H, 4 * LINE_H);
  const contentH = HEADER_H + bodyH;
  const ticks = useMemo(() => buildTicks(zoom, range.start, range.end, today), [zoom, range.start, range.end, today]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [winH, setWinH] = useState(() => window.innerHeight);
  useEffect(() => {
    const fn = () => setWinH(window.innerHeight);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, []);
  const embedMaxH = useEmbedMaxHeight(scrollRef, ui.embedded);
  const maxH = embedMaxH ?? Math.max(300, winH - 230);
  const height = Math.min(contentH + 12, maxH);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setVp((v) => (v.w === el.clientWidth && v.h === el.clientHeight ? v : { ...v, w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 表示位置の維持: 最初は今日、拡大縮小では中央の日、範囲の先頭が変わったらずらす
  const anchor = useRef<{ day: number; at: number } | null>({ day: today + 0.5, at: 0.3 });
  const prevRange = useRef<{ start: number; px: number } | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !vp.w) return;
    const visW = el.clientWidth - leftW;
    const a = anchor.current;
    if (a) {
      anchor.current = null;
      el.scrollLeft = Math.max(0, (a.day - range.start) * px - visW * a.at);
    } else if (prevRange.current && prevRange.current.px === px && prevRange.current.start !== range.start) {
      el.scrollLeft += (prevRange.current.start - range.start) * px;
    }
    prevRange.current = { start: range.start, px };
  });

  const scrollRaf = useRef(0);
  const onScroll = () => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      const top = Math.floor(el.scrollTop / (LINE_H * 4)) * LINE_H * 4;
      const left = Math.floor(el.scrollLeft / 240) * 240;
      setVp((v) => (v.top === top && v.left === left ? v : { ...v, top, left }));
      // 端まで来たら範囲を広げる（ドラッグ中は位置がずれるので広げない）
      const step = EXTEND[zoom];
      if (dragRef.current) return;
      if (el.scrollLeft < 40 && extraRef.current.before < step * 30) setExtra((x) => ({ ...x, before: x.before + step }));
      else if (el.scrollLeft + el.clientWidth > el.scrollWidth - 40 && extraRef.current.after < step * 30) setExtra((x) => ({ ...x, after: x.after + step }));
    });
  };
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  const centerAnchor = () => {
    const el = scrollRef.current;
    if (!el) return null;
    const visW = el.clientWidth - leftW;
    return { day: range.start + (el.scrollLeft + visW / 2) / px, at: 0.5 };
  };
  const changeZoom = (z: Zoom) => {
    if (z === zoom) return;
    anchor.current = centerAnchor();
    setZoom(z);
    setExtra({ before: 0, after: 0 });
    if (canEdit && z !== cfg.timelineZoom) void db.actions.updateView(view.id, { config: { timelineZoom: z } });
  };
  // 他の人がビューの単位を変えたとき
  useEffect(() => {
    if (!isZoom(cfg.timelineZoom) || cfg.timelineZoom === zoom) return;
    anchor.current = centerAnchor();
    setZoom(cfg.timelineZoom);
    setExtra({ before: 0, after: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.timelineZoom]);

  const scrollToDay = (day: number, at = 0.3) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ left: Math.max(0, (day - range.start) * px - (el.clientWidth - leftW) * at), behavior: "smooth" });
  };

  // ---------- ドラッグ ----------
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragRaf = useRef(0);
  const setDragSoon = (d: DragState) => {
    dragRef.current = d;
    if (!dragRaf.current)
      dragRaf.current = requestAnimationFrame(() => {
        dragRaf.current = 0;
        setDrag(dragRef.current);
      });
  };
  const endDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    cancelAnimationFrame(dragRaf.current);
    dragRaf.current = 0;
    setDrag(null);
    return d;
  };
  useEffect(() => () => cancelAnimationFrame(dragRaf.current), []);

  /** 画面座標 → 日番号（チャートの外なら null） */
  const dayAt = (cx: number, cy?: number): number | null => {
    const sc = scrollRef.current?.getBoundingClientRect();
    const body = bodyRef.current?.getBoundingClientRect();
    if (!sc || !body) return null;
    if (cy != null && (cx < sc.left + leftW || cx > sc.right || cy < sc.top + HEADER_H || cy > sc.bottom)) return null;
    return range.start + Math.floor((cx - body.left - leftW) / px);
  };
  const chartPoint = (cx: number, cy: number) => {
    const body = bodyRef.current!.getBoundingClientRect();
    return { x: cx - body.left - leftW, y: cy - body.top };
  };
  const barUnder = (ev: PointerEvent): string | null =>
    (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-bar]")?.dataset.bar ?? null;

  const commit = (row: DbRow, sp: Span) => {
    const orig = asDate(row.properties[dp.id]);
    const v = valueFor(orig, sp.s, sp.e);
    if (orig && orig.start === v.start && (orig.end ?? null) === (v.end ?? null)) return;
    const ver = (pendingVer.current.get(row.id) ?? 0) + 1;
    pendingVer.current.set(row.id, ver);
    setPending((p) => ({ ...p, [row.id]: v }));
    void db.actions.setValue(row.id, dp.id, v).finally(() => {
      if (pendingVer.current.get(row.id) !== ver) return;
      setPending((p) => {
        const n = { ...p };
        delete n[row.id];
        return n;
      });
    });
  };

  const createIn = async (group: string | null, sp?: Span) => {
    if (!canEdit) return;
    const init = defaultsFromFilters(view, db.compute, db.meId);
    const properties: Record<string, unknown> = { ...init.properties };
    if (gp && group != null) {
      const v = initialGroupValue(gp, group);
      if (v === undefined) delete properties[gp.id];
      else properties[gp.id] = v;
    }
    properties[dp.id] = sp ? valueFor(null, sp.s, sp.e) : ({ start: toISODate(new Date()), end: null } satisfies DateValue);
    const row = await db.actions.createRow({ title: init.title, properties });
    if (!row) return;
    if (applyView([row], view, db.compute, { meId: db.meId }).length === 0) db.openRow(row.id);
    else ui.setEditTitleOf(row.id);
  };

  const startBar = (e: React.PointerEvent, row: DbRow, sp: Span, kind: "move" | "start" | "end") => {
    e.stopPropagation();
    beginPointer(e, scrollRef.current, {
      leftInset: leftW,
      touchPan: true,
      onMove: (dx) => {
        if (!canEdit) return;
        const d = deltaDays(dx, px);
        setDragSoon({ kind, rowId: row.id, span: kind === "move" ? moveSpan(sp, d) : resizeSpan(sp, kind, (kind === "start" ? sp.s : sp.e) + d) });
      },
      onEnd: (end) => {
        const d = endDrag();
        if (end === "click") {
          if (db.canOpenRows) db.openRow(row.id);
          return;
        }
        if (end === "drag" && canEdit && d && "span" in d && d.rowId === row.id && (d.span.s !== sp.s || d.span.e !== sp.e)) commit(row, d.span);
      },
    });
  };

  const startLink = (e: React.PointerEvent, row: DbRow, x1: number, y1: number) => {
    e.stopPropagation();
    if (!depProp) return;
    beginPointer(e, scrollRef.current, {
      leftInset: leftW,
      onMove: (_dx, ev) => {
        const p = chartPoint(ev.clientX, ev.clientY);
        const over = barUnder(ev);
        setDragSoon({ kind: "link", fromId: row.id, x1, y1, x: p.x, y: p.y, over: over && over !== row.id ? over : null });
      },
      onEnd: (end, ev) => {
        endDrag();
        if (end !== "drag" || !ev) return;
        const over = barUnder(ev);
        if (over && over !== row.id) addDependency(over, row.id);
      },
    });
  };

  const startCreate = (e: React.PointerEvent, group: string) => {
    if (!canEdit) return;
    const d0 = dayAt(e.clientX);
    if (d0 == null) return;
    // タッチのタップはスクロールを止めただけのことが多いので作成しない（長押し→ドラッグで作成）
    const touch = e.pointerType === "touch";
    setHoverNew(null);
    beginPointer(e, scrollRef.current, {
      leftInset: leftW,
      onMove: (_dx, ev) => {
        const d = dayAt(ev.clientX);
        if (d != null) setDragSoon({ kind: "create", group, a: d0, b: d });
      },
      onEnd: (end, ev) => {
        const d = endDrag();
        if (end === "click" && !touch) void createIn(group, { s: d0, e: d0 + DEFAULT_DAYS[zoom] - 1, milestone: false });
        else if (end === "drag" && ev && d?.kind === "create") void createIn(group, { s: Math.min(d.a, d.b), e: Math.max(d.a, d.b), milestone: d.a === d.b });
      },
    });
  };

  const startPlace = (e: React.PointerEvent, row: DbRow) => {
    beginPointer(e, scrollRef.current, {
      leftInset: leftW,
      onMove: (_dx, ev) => {
        if (!canEdit) return;
        setDragSoon({ kind: "place", rowId: row.id, cx: ev.clientX, cy: ev.clientY, day: dayAt(ev.clientX, ev.clientY) });
      },
      onEnd: (end, ev) => {
        endDrag();
        if (end === "click") {
          if (db.canOpenRows) db.openRow(row.id);
          return;
        }
        if (end !== "drag" || !ev || !canEdit) return;
        const d = dayAt(ev.clientX, ev.clientY);
        if (d != null) commit(row, { s: d, e: d + DEFAULT_DAYS[zoom] - 1, milestone: false });
      },
    });
  };

  // ---------- 依存関係 ----------
  const depsOf = (id: string) => (depProp ? asIds((rowMap.get(id) ?? db.compute.rowById.get(id))?.properties[depProp.id]) : []);
  const addDependency = (aId: string, bId: string) => {
    if (!depProp) return;
    const cur = depsOf(aId);
    if (cur.includes(bId)) return toast(t("すでに前提タスクに設定されています"));
    if (dependsOn(bId, aId, depsOf)) return toast(t("循環する依存関係は作れません"), "error");
    void db.actions.setValue(aId, depProp.id, [...cur, bId]);
  };
  const removeDependency = (aId: string, bId: string) => {
    if (!depProp) return;
    const next = depsOf(aId).filter((x) => x !== bId);
    void db.actions.setValue(aId, depProp.id, next.length ? next : null);
  };

  const spanFor = (id: string): Span | undefined => (drag && "span" in drag && drag.rowId === id ? drag.span : spans.get(id));
  const startX = (sp: Span) => (sp.milestone ? (sp.s - range.start + 0.5) * px - DIAMOND / 2 : (sp.s - range.start) * px);
  const endX = (sp: Span) => (sp.milestone ? (sp.s - range.start + 0.5) * px + DIAMOND / 2 : (sp.e + 1 - range.start) * px);

  const conflicts = useMemo(() => {
    const out: { a: string; b: string }[] = [];
    if (!depProp) return out;
    for (const r of dated) {
      const a = spans.get(r.id)!;
      for (const bid of asIds(r.properties[depProp.id])) {
        const b = spans.get(bid);
        if (b && isConflict(a, b)) out.push({ a: r.id, b: bid });
      }
    }
    return out;
  }, [dated, spans, depProp]);

  // ---------- 表示範囲 ----------
  const [from, to] = visibleWindow(vp.top, vp.h || 600, LINE_H, lines.length, 10);
  const visFrom = range.start + Math.floor(vp.left / px) - 2;
  const visTo = range.start + Math.ceil((vp.left + 240 + (vp.w || 1600)) / px) + 2;
  const lower = visibleTicks(ticks.lower, visFrom, visTo);
  const upper = visibleTicks(ticks.upper, visFrom, visTo);
  const todayX = (today - range.start + 0.5) * px;

  const arrows = useMemo(() => {
    if (!depProp) return [];
    const out: { key: string; a: string; b: string; d: string; conflict: boolean }[] = [];
    for (const [aId, ia] of lineOf) {
      const deps = asIds(rowMap.get(aId)?.properties[depProp.id]);
      if (!deps.length) continue;
      const a = spanFor(aId);
      if (!a) continue;
      for (const bId of deps) {
        const ib = lineOf.get(bId);
        const b = spanFor(bId);
        if (ib == null || !b) continue;
        if (Math.max(ia, ib) < from || Math.min(ia, ib) >= to) continue;
        const y1 = ib * LINE_H + LINE_H / 2;
        const y2 = ia * LINE_H + LINE_H / 2;
        out.push({ key: `${bId}>${aId}`, a: aId, b: bId, d: depPath(endX(b), y1, startX(a) - 1, y2, LINE_H), conflict: isConflict(a, b) });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depProp, lineOf, rowMap, spans, drag, from, to, range.start, px]);

  const [arrowMenu, setArrowMenu] = useState<{ a: string; b: string; conflict: boolean; x: number; y: number } | null>(null);
  const arrowAnchor = useMemo(() => (arrowMenu ? { x: arrowMenu.x, y: arrowMenu.y + 6 } : null), [arrowMenu]);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(null);
  const [hoverNew, setHoverNew] = useState<{ group: string; day: number } | null>(null);

  // 新しく作った行: 見える位置へ（左ペインを閉じていたら開いてタイトルを入力できるように）
  useEffect(() => {
    const id = ui.editTitleOf;
    const el = scrollRef.current;
    if (!id || !el) return;
    const i = lineOf.get(id);
    if (i == null) return;
    if (!paneOpen && canEdit) setPaneOpen(true);
    const y = i * LINE_H;
    const viewH = el.clientHeight - HEADER_H;
    if (y < el.scrollTop || y + LINE_H > el.scrollTop + viewH) el.scrollTop = Math.max(0, y - viewH / 2);
    const sp = spans.get(id);
    if (sp) {
      const x = (sp.s - range.start) * px;
      const visW = el.clientWidth - leftW;
      if (x < el.scrollLeft || x > el.scrollLeft + visW - 60) el.scrollLeft = Math.max(0, x - visW * 0.3);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.editTitleOf, lineOf]);

  const toggleGroup = (k: string) => {
    const n = new Set(collapsed);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setCollapsed(n);
    writeLocal(colKey, n.size ? JSON.stringify([...n]) : null);
  };

  // ---------- 表示部品 ----------
  const colorOf = (row: DbRow): string | null => (colorProp ? (optionById(colorProp, row.properties[colorProp.id])?.color ?? null) : null);
  const isDone = (row: DbRow) => !!statusProp && optionById(statusProp, row.properties[statusProp.id])?.group === "done";

  const avatars = (row: DbRow, max = 3) => {
    if (!personProp) return null;
    const ids = asIds(row.properties[personProp.id]);
    if (!ids.length) return null;
    return (
      <span className="flex items-center shrink-0 pl-1">
        {ids.slice(0, max).map((id, i) => (
          <span key={id} className={clsx("rounded-full ring-2 ring-[var(--bg)] dark:ring-[#262626]", i > 0 && "-ml-1.5")}>
            <Avatar user={liteToUser(db.compute.users(id))} size={18} />
          </span>
        ))}
        {ids.length > max && <span className="ml-1 text-[11px] opacity-70">+{ids.length - max}</span>}
      </span>
    );
  };

  const renderBar = (row: DbRow, lineIdx: number) => {
    const sp = spanFor(row.id)!;
    const dragging = !!drag && "span" in drag && drag.rowId === row.id;
    const linkTarget = drag?.kind === "link" && drag.over === row.id;
    const color = colorOf(row);
    const done = isDone(row);
    const title = row.title || t("無題");
    const tip = `${title}\n${formatSpan(sp)}`;
    const y = lineIdx * LINE_H + LINE_H / 2;
    const dateLabel = dragging && (
      <span className="absolute -top-[22px] left-0 z-10 whitespace-nowrap rounded bg-[var(--fg)] text-[var(--bg)] px-1.5 py-[1px] text-[11px] tabular-nums pointer-events-none shadow">
        {formatSpan(sp)}
      </span>
    );
    const linkDot = (x: number) =>
      canEdit && depProp ? (
        <span
          title={t("ドラッグして別のバーにつなぐ（前提タスク）")}
          onPointerDown={(e) => startLink(e, row, x, y)}
          className={clsx(
            "absolute top-1/2 -translate-y-1/2 h-[11px] w-[11px] rounded-full border-2 border-[var(--accent)] bg-[var(--bg)] cursor-crosshair touch-none",
            "opacity-0 group-hover/bar:opacity-100 transition-opacity",
            drag?.kind === "link" && drag.fromId === row.id && "opacity-100",
          )}
          style={{ left: x - (sp.milestone ? (sp.s - range.start + 0.5) * px - DIAMOND / 2 : (sp.s - range.start) * px) + 5 }}
        />
      ) : null;

    if (sp.milestone) {
      const cx = (sp.s - range.start + 0.5) * px;
      const accent = ACCENT[color ?? "default"] ?? ACCENT.default;
      return (
        <div
          key="bar"
          data-bar={row.id}
          role="button"
          tabIndex={0}
          title={tip}
          onPointerDown={(e) => startBar(e, row, sp, "move")}
          onKeyDown={(e) => e.key === "Enter" && db.openRow(row.id)}
          className={clsx("group/bar absolute z-[2] flex items-center select-none touch-pan-y outline-none", canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-pointer")}
          style={{ left: cx - DIAMOND / 2, top: (LINE_H - DIAMOND) / 2, height: DIAMOND }}
        >
          {dateLabel}
          <span
            className={clsx("block shrink-0 rotate-45 rounded-[2px] shadow-sm", linkTarget && "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg)]")}
            style={{ width: DIAMOND - 4, height: DIAMOND - 4, margin: 2, background: accent }}
          />
          {canEdit && (
            <span
              title={t("ドラッグして期間にする")}
              onPointerDown={(e) => startBar(e, row, sp, "end")}
              className="absolute right-0 top-0 bottom-0 w-[6px] cursor-ew-resize touch-none"
            />
          )}
          {linkDot(cx + DIAMOND / 2)}
          <span className={clsx("ml-5 whitespace-nowrap text-[12.5px] leading-none flex items-center gap-1", done && "text-soft line-through decoration-[var(--fg-faint)]")}>
            {title}
            {avatars(row, 2)}
          </span>
        </div>
      );
    }

    const x0 = (sp.s - range.start) * px;
    const w = Math.max((sp.e + 1 - sp.s) * px, 6);
    const c = color ? (TAG_COLORS[color] ?? TAG_COLORS.default) : null;
    const style: CSSProperties = { left: x0, width: w, top: (LINE_H - BAR_H) / 2, height: BAR_H };
    if (c) Object.assign(style, { "--tb": c.bg, "--tf": c.fg, "--tbd": c.darkBg, "--tfd": c.darkFg });
    const inside = w >= 72;
    return (
      <div
        key="bar"
        data-bar={row.id}
        role="button"
        tabIndex={0}
        title={tip}
        onPointerDown={(e) => startBar(e, row, sp, "move")}
        onKeyDown={(e) => e.key === "Enter" && db.openRow(row.id)}
        className={clsx(
          "group/bar absolute z-[2] flex items-center rounded-[5px] select-none touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
          c ? "bg-[var(--tb)] text-[var(--tf)] dark:bg-[var(--tbd)] dark:text-[var(--tfd)] shadow-[0_1px_2px_rgba(15,15,15,0.1)]" : "bg-[var(--bg)] dark:bg-[#2c2c2c] border border-c shadow-[0_1px_2px_rgba(15,15,15,0.08)]",
          canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
          dragging && "shadow-lg ring-1 ring-[var(--accent)]",
          linkTarget && "ring-2 ring-[var(--accent)]",
          done && "opacity-70",
        )}
        style={style}
      >
        {dateLabel}
        {canEdit && (
          <span title={t("開始日を変更")} onPointerDown={(e) => startBar(e, row, sp, "start")} className="absolute left-0 top-0 bottom-0 w-[7px] cursor-ew-resize rounded-l-[5px] touch-none hover:bg-black/10 dark:hover:bg-white/15" />
        )}
        {inside && (
          <span className="flex items-center gap-1 min-w-0 flex-1 pl-2 pr-1.5 text-[12.5px] font-medium leading-none">
            {done && <CircleCheck size={13} className="shrink-0 opacity-70" />}
            <span className={clsx("truncate", !row.title && "opacity-60 font-normal")}>{title}</span>
            <span className="flex-1" />
            {w >= 120 && avatars(row)}
          </span>
        )}
        {canEdit && (
          <span title={t("終了日を変更")} onPointerDown={(e) => startBar(e, row, sp, "end")} className="absolute right-0 top-0 bottom-0 w-[7px] cursor-ew-resize rounded-r-[5px] touch-none hover:bg-black/10 dark:hover:bg-white/15" />
        )}
        {linkDot(x0 + w)}
        {!inside && (
          <span className={clsx("absolute left-full whitespace-nowrap text-[12.5px] leading-none flex items-center gap-1 pointer-events-none text-[var(--fg)]", canEdit && depProp ? "ml-5" : "ml-1.5", done && "text-soft line-through")}>
            {title}
            {avatars(row, 2)}
          </span>
        )}
      </div>
    );
  };

  const groupLabel = (g: TlGroup): ReactNode => {
    switch (g.kind) {
      case "option":
        return <OptionTag option={g.option} dot={gp?.type === "status"} />;
      case "person":
        return <UserChip user={db.compute.users(g.key)} size={18} />;
      case "relation":
        return (
          <span className="inline-flex items-center gap-1 min-w-0">
            <FileText size={13} className="shrink-0 text-faint" />
            <span className="truncate font-medium">{g.label}</span>
          </span>
        );
      case "checkbox":
        return (
          <span className="inline-flex items-center gap-1.5">
            <CheckBox checked={g.key === "true"} size={14} /> {g.label}
          </span>
        );
      default:
        return <span className="text-soft truncate">{g.label}</span>;
    }
  };

  const groupHeader = (g: TlGroup, isCollapsed: boolean) => (
    <div className="flex items-center gap-1 min-w-0 w-full h-full text-[13px]">
      <button
        type="button"
        className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded text-faint hover-bg"
        aria-label={isCollapsed ? t("展開") : t("折りたたむ")}
        onClick={() => toggleGroup(g.key)}
      >
        {isCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
      </button>
      <span className="min-w-0 flex">{groupLabel(g)}</span>
      <span className="text-faint text-[12px] shrink-0">{g.rowIds.length}</span>
      <span className="flex-1" />
      {canEdit && (
        <button type="button" className="h-6 w-6 shrink-0 inline-flex items-center justify-center rounded text-faint hover-bg" title={t("新規")} onClick={() => void createIn(g.key)}>
          <Plus size={14} />
        </button>
      )}
    </div>
  );

  const renderLine = (ln: Line, i: number) => {
    const top = i * LINE_H;
    const base = "absolute left-0 flex";
    const lineStyle: CSSProperties = { top, height: LINE_H, width: totalW };
    if (ln.kind === "group") {
      const g = groupByKey.get(ln.key);
      if (!g) return null;
      return (
        <div key={`g:${ln.key}`} className={base} style={lineStyle}>
          <div className="sticky left-0 z-[3] shrink-0 pl-1 pr-1 bg-[var(--bg)] border-r border-b border-c" style={{ width: leftW }}>
            {leftW > 0 && groupHeader(g, ln.collapsed)}
          </div>
          <div className="relative shrink-0 border-b border-c bg-[var(--bg-soft)] dark:bg-white/[0.025]" style={{ width: chartW }}>
            {leftW === 0 && <div className="sticky left-0 inline-flex h-full max-w-[280px] px-1">{groupHeader(g, ln.collapsed)}</div>}
          </div>
        </div>
      );
    }
    if (ln.kind === "new") {
      const ghost =
        drag?.kind === "create" && drag.group === ln.group
          ? { s: Math.min(drag.a, drag.b), e: Math.max(drag.a, drag.b) }
          : !drag && hoverNew?.group === ln.group
            ? { s: hoverNew.day, e: hoverNew.day + DEFAULT_DAYS[zoom] - 1 }
            : null;
      return (
        <div key={`n:${ln.group}`} className={base} style={lineStyle}>
          <div className="sticky left-0 z-[3] shrink-0 bg-[var(--bg)] border-r border-b border-c" style={{ width: leftW }}>
            {leftW > 0 && (
              <button
                type="button"
                className="flex items-center gap-1.5 h-full w-full px-2 text-[13px] text-faint hover-bg text-left"
                onClick={() => (gp ? void createIn(ln.group) : onNewRow())}
              >
                <Plus size={14} /> {t("新規")}
              </button>
            )}
          </div>
          <div
            className="relative shrink-0 cursor-cell"
            style={{ width: chartW }}
            onPointerDown={(e) => startCreate(e, ln.group)}
            onPointerMove={(e) => {
              if (e.pointerType !== "mouse" || drag) return;
              const d = dayAt(e.clientX);
              if (d != null && (hoverNew?.group !== ln.group || hoverNew.day !== d)) setHoverNew({ group: ln.group, day: d });
            }}
            onPointerLeave={() => setHoverNew(null)}
          >
            {ghost && (
              <div
                className="absolute rounded-[5px] border border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] text-[var(--accent)] flex items-center gap-1 px-1.5 text-[12px] pointer-events-none overflow-hidden whitespace-nowrap"
                style={{ left: (ghost.s - range.start) * px, width: Math.max((ghost.e + 1 - ghost.s) * px, 18), top: (LINE_H - BAR_H) / 2, height: BAR_H }}
              >
                <Plus size={12} className="shrink-0" />
                {drag?.kind === "create" && (ghost.e + 1 - ghost.s) * px > 90 && <span className="tabular-nums">{formatSpan({ s: ghost.s, e: ghost.e, milestone: ghost.s === ghost.e })}</span>}
              </div>
            )}
          </div>
        </div>
      );
    }
    const row = rowMap.get(ln.rowId);
    if (!row) return null;
    const editing = ui.editTitleOf === row.id && canEdit;
    return (
      <div key={`r:${ln.group}:${row.id}`} className={clsx(base, "group/row")} style={lineStyle}>
        <div
          className="sticky left-0 z-[3] shrink-0 flex items-stretch bg-[var(--bg)] border-r border-b border-c group-hover/row:bg-[var(--bg-soft)] dark:group-hover/row:bg-[#222]"
          style={{ width: leftW }}
        >
          {leftW > 0 && (
            <>
              <div
                className={clsx("flex items-center gap-1.5 min-w-0 px-2", db.canOpenRows && !editing && "cursor-pointer")}
                style={{ width: titleW }}
                onClick={() => !editing && db.canOpenRows && db.openRow(row.id)}
                title={row.title || t("無題")}
              >
                {row.icon ? <span className="shrink-0 text-[14px] leading-none">{row.icon}</span> : <FileText size={14} className="shrink-0 text-faint" />}
                {editing ? (
                  <span className="flex-1 min-w-0 text-[13.5px]">
                    <InlineTitle row={row} />
                  </span>
                ) : (
                  <span className={clsx("truncate text-[13.5px]", !row.title && "text-faint")}>{row.title || t("無題")}</span>
                )}
              </div>
              {!narrow &&
                columns.map((p) => (
                  <div key={p.id} className="flex items-center min-w-0 overflow-hidden px-2 border-l border-c text-[13px]" style={{ width: COL_W }}>
                    <PropertyValue row={row} prop={p} variant="cell" />
                  </div>
                ))}
            </>
          )}
        </div>
        <div className="relative shrink-0 group-hover/row:bg-[var(--bg-hover)]" style={{ width: chartW }}>
          {renderBar(row, i)}
        </div>
      </div>
    );
  };

  const placing = drag?.kind === "place" ? drag : null;
  const placingRow = placing ? rowMap.get(placing.rowId) : undefined;
  const titleProp = db.compute.titleProp;

  return (
    <div className="pt-2 min-w-0">
      {/* ツールバー */}
      <div className="flex items-center gap-1.5 flex-wrap mb-2">
        <button type="button" className="btn h-7 py-0 px-2.5 text-[13px]" onClick={() => scrollToDay(today + 0.5)}>
          {t("今日へ")}
        </button>
        <ZoomSwitch zoom={zoom} onZoom={changeZoom} />
        <div className="flex-1" />
        {conflicts.length > 0 && (
          <button
            type="button"
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[12.5px] text-red-600 dark:text-red-400 hover-bg"
            title={t("前提タスクが終わる前に始まるタスクがあります")}
            onClick={() => {
              const c = conflicts[0];
              const i = lineOf.get(c.a);
              const sp = spans.get(c.a);
              const el = scrollRef.current;
              if (el && i != null) el.scrollTo({ top: Math.max(0, i * LINE_H - (el.clientHeight - HEADER_H) / 2) });
              if (sp) scrollToDay(sp.s, 0.4);
            }}
          >
            <TriangleAlert size={14} /> {t("日程の衝突 {0}", conflicts.length)}
          </button>
        )}
        <button
          type="button"
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-soft hover-bg"
          title={paneOpen ? t("左の一覧を隠す") : t("左の一覧を表示")}
          aria-label={paneOpen ? t("左の一覧を隠す") : t("左の一覧を表示")}
          onClick={() => {
            setPaneOpen(!paneOpen);
            writeLocal(paneKey, paneOpen ? "0" : null);
          }}
        >
          {paneOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
        </button>
        <button
          type="button"
          className="h-7 w-7 inline-flex items-center justify-center rounded-md text-soft hover-bg"
          title={t("タイムラインの設定")}
          aria-label={t("タイムラインの設定")}
          onClick={(e) => setSettingsAnchor(settingsAnchor ? null : e.currentTarget)}
        >
          <Settings2 size={15} />
        </button>
      </div>

      {/* 日付なし */}
      {undated.length > 0 && (
        <div className="mb-2 rounded-md border border-c">
          <button
            type="button"
            className="flex items-center gap-1 w-full h-8 px-2 text-[13px] text-soft hover-bg rounded-md text-left"
            onClick={() => {
              setTrayOpen(!trayOpen);
              writeLocal(trayKey, trayOpen ? "0" : null);
            }}
          >
            {trayOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {t("日付なし")} <span className="text-faint">{undated.length}</span>
            {trayOpen && canEdit && <span className="ml-2 text-[12px] text-faint truncate hidden sm:inline">{t("タイムラインへドラッグすると日付を設定できます")}</span>}
          </button>
          {trayOpen && (
            <div className="flex flex-wrap gap-1.5 max-h-[108px] overflow-auto scrollbar-thin px-2 pb-2">
              {undated.map((r) => (
                <div
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  title={canEdit ? t("ドラッグして日付を設定・クリックで開く") : r.title || t("無題")}
                  onPointerDown={(e) => startPlace(e, r)}
                  onKeyDown={(e) => e.key === "Enter" && db.openRow(r.id)}
                  className={clsx(
                    "inline-flex items-center gap-1 max-w-[240px] h-7 px-2 rounded-md border border-c bg-[var(--bg)] dark:bg-[#262626] text-[12.5px] shadow-[0_1px_1px_rgba(0,0,0,0.04)] hover:bg-[var(--bg-soft)] touch-none",
                    canEdit ? "cursor-grab" : "cursor-pointer",
                    placing?.rowId === r.id && "opacity-40",
                  )}
                >
                  {r.icon ? <span className="shrink-0">{r.icon}</span> : <FileText size={12} className="shrink-0 text-faint" />}
                  <span className={clsx("truncate", !r.title && "text-faint")}>{r.title || t("無題")}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* チャート */}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="relative overflow-auto scrollbar-thin rounded-md border border-c bg-[var(--bg)] overscroll-x-contain"
        style={{ height }}
      >
        <div className="relative" style={{ width: totalW, height: contentH }}>
          {/* 目盛り */}
          <div className="sticky top-0 z-[4] flex" style={{ width: totalW, height: HEADER_H }}>
            <div className="sticky left-0 z-[5] shrink-0 flex items-end bg-[var(--bg)] border-r border-b border-c" style={{ width: leftW }}>
              {leftW > 0 && (
                <div className="flex items-center w-full text-[12px] text-faint" style={{ height: LOWER_H }}>
                  <div className="px-2 truncate" style={{ width: titleW }}>
                    {titleProp?.name ?? t("名前")}
                  </div>
                  {!narrow &&
                    columns.map((p) => (
                      <div key={p.id} className="px-2 truncate border-l border-c h-full flex items-center" style={{ width: COL_W }}>
                        {p.name}
                      </div>
                    ))}
                </div>
              )}
            </div>
            <div className="relative shrink-0 bg-[var(--bg)] border-b border-c" style={{ width: chartW }}>
              {upper.map((t) => (
                <div
                  key={`u${t.n}`}
                  className="absolute top-0 border-l border-c overflow-clip"
                  style={{ left: (t.n - range.start) * px, width: t.days * px, height: UPPER_H }}
                >
                  <span className="sticky inline-block px-1.5 text-[12px] leading-[22px] font-medium whitespace-nowrap" style={{ left: leftW }}>
                    {t.label}
                  </span>
                </div>
              ))}
              {lower.map((t) => (
                <div
                  key={`l${t.n}`}
                  className={clsx(
                    "absolute border-l border-t border-c flex items-center overflow-hidden whitespace-nowrap text-[11px]",
                    zoom === "day" ? "justify-center flex-col leading-[13px]" : "px-1.5 gap-1",
                    t.weekend === 0 ? "text-red-500/80" : t.weekend === 6 ? "text-blue-500/80" : "text-soft",
                  )}
                  style={{ left: (t.n - range.start) * px, width: t.days * px, top: UPPER_H, height: LOWER_H }}
                >
                  {zoom === "day" ? (
                    <>
                      <span className={clsx("tabular-nums", t.today && "rounded-full bg-red-500 text-white font-semibold px-1")}>{t.label}</span>
                      <span className="text-[10px] opacity-80">{t.sub}</span>
                    </>
                  ) : (
                    <>
                      <span className={clsx("tabular-nums", t.today && "text-red-500 font-semibold")}>{t.label}</span>
                      {t.sub && t.days * px > 70 && <span className="text-faint">{t.sub}</span>}
                    </>
                  )}
                </div>
              ))}
              <div className="absolute bottom-0 h-[6px] w-[6px] -translate-x-1/2 rounded-full bg-red-500" style={{ left: todayX }} />
            </div>
          </div>

          {/* 本体 */}
          <div ref={bodyRef} className="relative" style={{ width: totalW, height: bodyH }}>
            <div className="absolute top-0 bottom-0 pointer-events-none" style={{ left: leftW, width: chartW }}>
              {zoom === "day" &&
                lower
                  .filter((t) => t.weekend != null)
                  .map((t) => <div key={`w${t.n}`} className="absolute top-0 bottom-0 bg-[var(--bg-soft)] dark:bg-white/[0.025]" style={{ left: (t.n - range.start) * px, width: px }} />)}
              {zoom === "week" &&
                lower.map((t) =>
                  [5, 6].map((k) => (
                    <div key={`w${t.n}-${k}`} className="absolute top-0 bottom-0 bg-[var(--bg-soft)] dark:bg-white/[0.02]" style={{ left: (t.n + k - range.start) * px, width: px }} />
                  )),
                )}
              {lower.map((t) => (
                <div
                  key={`g${t.n}`}
                  className={clsx("absolute top-0 bottom-0 border-l border-c", zoom === "day" && weekday(t.n) !== 1 && "opacity-50")}
                  style={{ left: (t.n - range.start) * px }}
                />
              ))}
              {placing?.day != null && (
                <div
                  className="absolute top-0 bottom-0 bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] border-x border-[var(--accent)]/40"
                  style={{ left: (placing.day - range.start) * px, width: DEFAULT_DAYS[zoom] * px }}
                />
              )}
              <div className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-red-500/70" style={{ left: todayX }} />
            </div>

            {lines.slice(from, to).map((ln, k) => renderLine(ln, from + k))}

            {(arrows.length > 0 || drag?.kind === "link") && (
              <svg className="absolute top-0 z-[1] pointer-events-none overflow-visible" style={{ left: leftW }} width={chartW} height={bodyH}>
                <defs>
                  <marker id={`tl-arrow-${view.id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L8,4 L0,8 z" style={{ fill: "var(--fg-soft)" }} />
                  </marker>
                  <marker id={`tl-arrow-bad-${view.id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L8,4 L0,8 z" style={{ fill: "#e03e3e" }} />
                  </marker>
                </defs>
                {arrows.map((a) => (
                  <g key={a.key}>
                    <path
                      d={a.d}
                      fill="none"
                      strokeWidth={a.conflict ? 1.75 : 1.4}
                      style={{ stroke: a.conflict ? "#e03e3e" : "var(--fg-faint)" }}
                      markerEnd={`url(#${a.conflict ? "tl-arrow-bad-" : "tl-arrow-"}${view.id})`}
                    />
                    {canEdit && (
                      <path
                        d={a.d}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={10}
                        className="cursor-pointer"
                        style={{ pointerEvents: "stroke" }}
                        onClick={(e) => setArrowMenu({ a: a.a, b: a.b, conflict: a.conflict, x: e.clientX, y: e.clientY })}
                      />
                    )}
                  </g>
                ))}
                {drag?.kind === "link" && (
                  <path d={`M${drag.x1},${drag.y1} L${drag.x},${drag.y}`} fill="none" strokeWidth={1.5} strokeDasharray="4 3" style={{ stroke: "var(--accent)" }} />
                )}
              </svg>
            )}

            {lines.length === 0 && (
              <div className="absolute left-0 right-0 top-6 text-center text-[13px] text-faint pointer-events-none" style={{ paddingLeft: leftW }}>
                {rows.length ? t("日付のある項目がありません") : t("項目がありません")}
              </div>
            )}
          </div>
        </div>
      </div>

      {placing && placingRow && (
        <div
          className="fixed z-[1500] pointer-events-none inline-flex items-center gap-1 max-w-[240px] h-7 px-2 rounded-md border border-c bg-[var(--bg)] dark:bg-[#2c2c2c] text-[12.5px] shadow-lg"
          style={{ left: placing.cx + 10, top: placing.cy + 10 }}
        >
          {placingRow.icon ? <span>{placingRow.icon}</span> : <FileText size={12} className="text-faint" />}
          <span className="truncate">{placingRow.title || t("無題")}</span>
          {placing.day != null && <span className="text-faint tabular-nums ml-1">{formatSpan({ s: placing.day, e: placing.day + DEFAULT_DAYS[zoom] - 1, milestone: false })}</span>}
        </div>
      )}

      <Popover anchor={settingsAnchor} open={!!settingsAnchor} onClose={() => setSettingsAnchor(null)} placement="bottom-end">
        <TimelineSettings view={view} dateProp={dp} zoom={zoom} onZoom={changeZoom} />
      </Popover>

      {arrowMenu && (
        <Popover anchor={arrowAnchor} open onClose={() => setArrowMenu(null)}>
          <div className="p-1 w-[260px] text-sm">
            <div className="px-2 pt-1 pb-1.5 text-[12px] text-soft leading-5">
              {t("「{0}」は「{1}」の完了後に開始", rowMap.get(arrowMenu.a)?.title || t("無題"), rowMap.get(arrowMenu.b)?.title || t("無題"))}
            </div>
            {arrowMenu.conflict && (
              <div className="px-2 pb-1.5 text-[12px] text-red-600 dark:text-red-400 flex items-center gap-1">
                <TriangleAlert size={13} /> {t("前提タスクが終わる前に始まっています")}
              </div>
            )}
            <button
              type="button"
              className="menu-item text-red-600 dark:text-red-400"
              onClick={() => {
                removeDependency(arrowMenu.a, arrowMenu.b);
                setArrowMenu(null);
              }}
            >
              <Link2Off size={14} /> {t("依存関係を削除")}
            </button>
          </div>
        </Popover>
      )}
    </div>
  );
}
