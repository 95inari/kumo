import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import clsx from "clsx";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, GitFork, Maximize, Minus, Plus, Settings2, Trash2 } from "lucide-react";
import type { DbProperty, DbRow, DbView } from "../../shared/types";
import { api } from "../lib/api";
import { Popover } from "../components/ui";
import { asIds } from "./compute";
import { defaultsFromFilters } from "./filters";
import { readLocal, useDebouncedCallback, writeLocal } from "./hooks";
import { useAppSafe, useDb, useDbUi } from "./useDatabase";
import { FlowNode, NODE_WIDTH, estimateNodeHeight } from "./flow/FlowNode";
import { FlowSettings, nextSceneName, useCreateEdgeRelation } from "./flow/FlowSettings";
import { boundsOf, edgeGeometry, fitTransform, layoutFlow, zoomAt, type Point } from "./flow/layout";
import { t } from "../lib/i18n";

/**
 * フロー（分岐図）ビュー
 * - ノード = 行、矢印 = flowEdgeProperty（自分自身へのリレーション）の値 + 本文の選択肢・ページリンク（点線）
 * - 自動レイアウト（左→右）。ドラッグした位置は view.config.nodePositions に保存
 * - 背景ドラッグ / ホイールでパン、Ctrl(⌘)+ホイール / ピンチ / ボタンで拡大縮小、「全体を表示」
 * - 編集: ● をドラッグして別の行へつなぐ・矢印をクリックして削除・背景をダブルクリックで新しい行
 */

type Transform = { x: number; y: number; k: number };
interface FlowEdge {
  id: string;
  source: string;
  target: string;
  kind: "relation" | "link";
}
type Gesture =
  | { kind: "pan"; sx: number; sy: number; orig: Transform }
  | { kind: "node"; id: string; sx: number; sy: number; orig: Point; moved: boolean; last: Point | null }
  | { kind: "connect"; from: string }
  | { kind: "pinch"; dist: number; mid: Point; orig: Transform };

const MIN_K = 0.15;
const MAX_K = 2;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));
/** ビューごとの表示位置（セッション中だけ覚えておく） */
const transforms = new Map<string, Transform>();
const linksKey = (dbId: string) => ["scenario-links", dbId] as const;

export function FlowView(props: { view: DbView; rows: DbRow[]; onNewRow: () => void }) {
  // ビューを切り替えたら表示位置・ドラッグ中の状態を持ち越さない
  return <FlowCanvas key={props.view.id} {...props} />;
}

function FlowCanvas({ view, rows, onNewRow }: { view: DbView; rows: DbRow[]; onNewRow: () => void }) {
  const db = useDb();
  const ui = useDbUi();
  const app = useAppSafe();
  const dark = app?.theme.isDark ?? document.documentElement.classList.contains("dark");
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const createRelation = useCreateEdgeRelation(view);

  // ---------- 設定 ----------
  const selfRelations = useMemo(
    () => db.data.properties.filter((p) => p.type === "relation" && p.config.relationDatabaseId === db.databaseId),
    [db.data.properties, db.databaseId],
  );
  const edgeProp = selfRelations.find((p) => p.id === view.config.flowEdgeProperty) ?? selfRelations[0];
  const cardProps = useMemo(() => {
    const ids = view.config.flowCardProperties;
    if (ids) return ids.map((id) => db.compute.propById.get(id)).filter((p): p is DbProperty => !!p && p.type !== "title");
    return [...db.data.properties.filter((p) => p.type === "status").slice(0, 1), ...db.data.properties.filter((p) => p.type === "char_count").slice(0, 1)];
  }, [view.config.flowCardProperties, db.data.properties, db.compute]);
  const statusProp = cardProps.find((p) => p.type === "status" || p.type === "select") ?? db.data.properties.find((p) => p.type === "status");
  const linkPref = `kumo-flow-links:${view.id}`;
  const [showLinks, setShowLinksState] = useState(() => readLocal(linkPref) !== "0");
  const setShowLinks = (v: boolean) => {
    setShowLinksState(v);
    writeLocal(linkPref, v ? null : "0");
  };

  // ---------- 矢印 ----------
  const links = useQuery({
    queryKey: linksKey(db.databaseId),
    queryFn: () => api<{ source: string; target: string }[]>(`/api/scenario/databases/${encodeURIComponent(db.databaseId)}/links`),
    enabled: !db.publicMode && showLinks,
    staleTime: 15_000,
    // 本文の保存（選択肢の追加など）はハブで通知されないので、表示中はときどき取り直す
    refetchInterval: 30_000,
    retry: false,
  });
  const idKey = rows.map((r) => r.id).join(",");
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const edges = useMemo<FlowEdge[]>(() => {
    const out: FlowEdge[] = [];
    const seen = new Set<string>();
    const add = (source: string, target: string, kind: FlowEdge["kind"]) => {
      if (source === target || !rowById.has(source) || !rowById.has(target)) return;
      const k = `${source}>${target}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ id: `${kind}:${k}`, source, target, kind });
    };
    if (edgeProp) for (const r of rows) for (const t of asIds(r.properties[edgeProp.id])) add(r.id, t, "relation");
    if (showLinks) for (const l of links.data ?? []) add(l.source, l.target, "link");
    return out;
  }, [rows, rowById, edgeProp, showLinks, links.data]);
  const edgeKey = edges.map((e) => `${e.source}>${e.target}`).join(",");

  // ---------- 配置 ----------
  const slotH = estimateNodeHeight(cardProps.length);
  const auto = useMemo(
    () => layoutFlow(idKey ? idKey.split(",") : [], edges, { nodeWidth: NODE_WIDTH, nodeHeight: slotH, gapX: 96, gapY: 28, componentGap: 72 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [idKey, edgeKey, slotH],
  );
  const saved = view.config.nodePositions;
  const [local, setLocal] = useState<Record<string, Point>>({});
  const pending = useRef<Record<string, Point>>({});
  const posOf = useCallback((id: string): Point => local[id] ?? saved?.[id] ?? auto[id] ?? { x: 0, y: 0 }, [local, saved, auto]);
  const hasManual = Object.keys(saved ?? {}).length > 0;

  // 保存済みの位置に追いついたローカルの位置は捨てる
  useEffect(() => {
    setLocal((prev) => {
      let next = prev;
      for (const [id, p] of Object.entries(prev)) {
        const s = saved?.[id];
        if (s && s.x === p.x && s.y === p.y && !pending.current[id]) {
          if (next === prev) next = { ...prev };
          delete next[id];
        }
      }
      return next;
    });
  }, [saved]);

  const viewRef = useRef(view);
  viewRef.current = view;
  const knownRef = useRef(db.compute.rowById);
  knownRef.current = db.compute.rowById;
  const saveNow = useCallback(() => {
    const add = pending.current;
    pending.current = {};
    if (!Object.keys(add).length) return;
    const merged: Record<string, Point> = { ...(viewRef.current.config.nodePositions ?? {}), ...add };
    // 削除された行の位置は持ち越さない
    for (const id of Object.keys(merged)) if (!(id in add) && !knownRef.current.has(id)) delete merged[id];
    void db.actions.updateView(viewRef.current.id, { config: { nodePositions: merged } });
  }, [db.actions]);
  const saveSoon = useDebouncedCallback(saveNow, 600);
  const place = useCallback(
    (id: string, p: Point, immediate = false) => {
      const q = { x: Math.round(p.x), y: Math.round(p.y) };
      pending.current[id] = q;
      setLocal((prev) => ({ ...prev, [id]: q }));
      if (immediate) saveNow();
      else saveSoon();
    },
    [saveNow, saveSoon],
  );
  const resetLayout = () => {
    pending.current = {};
    setLocal({});
    void db.actions.updateView(view.id, { config: { nodePositions: null } });
    fitted.current = false;
  };

  // ---------- ノードの高さ（矢印の付け根に使う） ----------
  const [heights, setHeights] = useState<Record<string, number>>({});
  const roRef = useRef<ResizeObserver | null>(null);
  const nodeEls = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    const ro = new ResizeObserver((entries) => {
      setHeights((prev) => {
        let next = prev;
        for (const en of entries) {
          const id = (en.target as HTMLElement).dataset.flowNode;
          if (!id) continue;
          const h = Math.round((en.target as HTMLElement).offsetHeight);
          if (prev[id] !== h) {
            if (next === prev) next = { ...prev };
            next[id] = h;
          }
        }
        return next;
      });
    });
    roRef.current = ro;
    for (const el of nodeEls.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const register = useCallback((id: string, el: HTMLElement | null) => {
    const prev = nodeEls.current.get(id);
    if (prev === el) return;
    if (prev) roRef.current?.unobserve(prev);
    if (el) {
      nodeEls.current.set(id, el);
      roRef.current?.observe(el);
    } else nodeEls.current.delete(id);
  }, []);
  const hOf = (id: string) => heights[id] ?? slotH;

  // ---------- 表示（パン・ズーム） ----------
  const viewportRef = useRef<HTMLDivElement>(null);
  const [tf, setT] = useState<Transform>(() => transforms.get(view.id) ?? { x: 48, y: 48, k: 1 });
  const tRef = useRef(tf);
  tRef.current = tf;
  useEffect(() => {
    transforms.set(view.id, tf);
  }, [view.id, tf]);
  const fitted = useRef(transforms.has(view.id));

  const fit = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ids = idKey ? idKey.split(",") : [];
    const b = boundsOf(ids.map((id) => ({ ...posOf(id), w: NODE_WIDTH, h: heights[id] ?? slotH })));
    if (!b) return setT({ x: 48, y: 48, k: 1 });
    setT(fitTransform(b, el.clientWidth, el.clientHeight, 48, MIN_K, 1));
  }, [idKey, posOf, heights, slotH]);
  useLayoutEffect(() => {
    if (fitted.current || !idKey) return;
    fitted.current = true;
    fit();
  }, [idKey, fit]);

  const zoomBy = (f: number) => {
    const el = viewportRef.current;
    if (!el) return;
    setT((cur) => zoomAt(cur, el.clientWidth / 2, el.clientHeight / 2, clampK(cur.k * f)));
  };

  const embeddedRef = useRef(ui.embedded);
  embeddedRef.current = ui.embedded;
  // ドキュメントに埋め込まれているときは、キャンバス上の mousedown をエディタ（ProseMirror）に渡さない
  // （渡すとブロック選択やテキスト選択が動いてしまう）
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !ui.embedded) return;
    const stop = (e: MouseEvent) => e.stopPropagation();
    el.addEventListener("mousedown", stop);
    return () => el.removeEventListener("mousedown", stop);
  }, [ui.embedded]);
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest?.("[data-flow-ui]")) return;
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        // トラックパッドのピンチも ctrlKey 付きのホイールとして届く
        e.preventDefault();
        const d = Math.max(-30, Math.min(30, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
        const cur = tRef.current;
        setT(zoomAt(cur, e.clientX - rect.left, e.clientY - rect.top, clampK(cur.k * Math.exp(-d * 0.008))));
      } else if (!embeddedRef.current) {
        // 埋め込み表示ではページのスクロールを優先する
        e.preventDefault();
        const f = e.deltaMode === 1 ? 16 : 1;
        setT((cur) => ({ ...cur, x: cur.x - e.deltaX * f, y: cur.y - e.deltaY * f }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // 作成直後の行（タイトル入力中）が見えるようにする
  useEffect(() => {
    const id = ui.editTitleOf;
    const el = viewportRef.current;
    if (!id || !el || !rowById.has(id)) return;
    const p = posOf(id);
    const cur = tRef.current;
    const sx = cur.x + p.x * cur.k;
    const sy = cur.y + p.y * cur.k;
    if (sx < 0 || sy < 0 || sx + NODE_WIDTH * cur.k > el.clientWidth || sy + slotH * cur.k > el.clientHeight)
      setT({ ...cur, x: el.clientWidth / 2 - (p.x + NODE_WIDTH / 2) * cur.k, y: el.clientHeight / 2 - (p.y + slotH / 2) * cur.k });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.editTitleOf, idKey]);

  // ---------- 編集 ----------
  const addEdge = useCallback(
    (from: string, to: string) => {
      if (!edgeProp || from === to) return;
      const cur = asIds(rowById.get(from)?.properties[edgeProp.id]);
      if (cur.includes(to)) return;
      void db.actions.setValue(from, edgeProp.id, [...cur, to]);
    },
    [edgeProp, rowById, db.actions],
  );
  const removeEdge = (e: FlowEdge) => {
    if (e.kind !== "relation" || !edgeProp || !db.canEdit) return;
    const next = asIds(rowById.get(e.source)?.properties[edgeProp.id]).filter((id) => id !== e.target);
    void db.actions.setValue(e.source, edgeProp.id, next.length ? next : null);
    setSelected(null);
  };

  const [creating, setCreating] = useState<{ x: number; y: number; from: string | null } | null>(null);
  const createAt = async (title: string, at: Point, from: string | null) => {
    setCreating(null);
    const init = defaultsFromFilters(view, db.compute, db.meId);
    const row = await db.actions.createRow({ title: title.trim() || init.title, properties: init.properties });
    if (!row) return;
    place(row.id, at, true);
    if (from) addEdge(from, row.id);
  };

  // ---------- ポインター操作 ----------
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const [connect, setConnect] = useState<{ from: string; x: number; y: number; over: string | null } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(null);

  const toWorld = (clientX: number, clientY: number): Point => {
    const rect = viewportRef.current!.getBoundingClientRect();
    const cur = tRef.current;
    return { x: (clientX - rect.left - cur.x) / cur.k, y: (clientY - rect.top - cur.y) / cur.k };
  };
  const nodeAt = (clientX: number, clientY: number): string | null =>
    (document.elementFromPoint(clientX, clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-flow-node]")?.dataset.flowNode ?? null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-flow-ui]") || target.closest("textarea, input, a, [role=link]")) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: "pinch", dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, orig: tRef.current };
      setConnect(null);
      return;
    }
    const handle = target.closest<HTMLElement>("[data-flow-handle]");
    if (handle && db.canEdit && edgeProp) {
      e.preventDefault();
      const from = handle.dataset.flowHandle!;
      const w = toWorld(e.clientX, e.clientY);
      gesture.current = { kind: "connect", from };
      setConnect({ from, x: w.x, y: w.y, over: null });
      return;
    }
    const node = target.closest<HTMLElement>("[data-flow-node]");
    if (node) {
      const id = node.dataset.flowNode!;
      gesture.current = { kind: "node", id, sx: e.clientX, sy: e.clientY, orig: posOf(id), moved: false, last: null };
      return;
    }
    setSelected(null);
    setSettingsAnchor(null);
    setPanning(true);
    gesture.current = { kind: "pan", sx: e.clientX, sy: e.clientY, orig: tRef.current };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      if (pointers.current.size < 2) return;
      const [a, b] = [...pointers.current.values()];
      const rect = e.currentTarget.getBoundingClientRect();
      const k = clampK((g.orig.k * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist);
      const z = zoomAt(g.orig, g.mid.x - rect.left, g.mid.y - rect.top, k);
      setT({ k, x: z.x + (a.x + b.x) / 2 - g.mid.x, y: z.y + (a.y + b.y) / 2 - g.mid.y });
    } else if (g.kind === "pan") {
      setT({ ...g.orig, x: g.orig.x + e.clientX - g.sx, y: g.orig.y + e.clientY - g.sy });
    } else if (g.kind === "node") {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
      if (!db.canEdit || ui.editTitleOf === g.id) {
        // 閲覧のみ: ノードの上からでもパンできる
        gesture.current = { kind: "pan", sx: g.sx, sy: g.sy, orig: tRef.current };
        setPanning(true);
        return;
      }
      g.moved = true;
      const k = tRef.current.k;
      const p = { x: Math.round(g.orig.x + (e.clientX - g.sx) / k), y: Math.round(g.orig.y + (e.clientY - g.sy) / k) };
      g.last = p;
      setLocal((prev) => ({ ...prev, [g.id]: p }));
    } else if (g.kind === "connect") {
      const w = toWorld(e.clientX, e.clientY);
      const over = nodeAt(e.clientX, e.clientY);
      setConnect({ from: g.from, x: w.x, y: w.y, over: over && over !== g.from ? over : null });
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    pointers.current.delete(e.pointerId);
    setPanning(false);
    const g = gesture.current;
    if (g?.kind === "pinch") {
      if (pointers.current.size < 2) gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g) return;
    if (g.kind === "node") {
      if (g.moved && g.last) place(g.id, g.last);
      else if (!cancelled && ui.editTitleOf !== g.id && db.canOpenRows) db.openRow(g.id);
    } else if (g.kind === "connect") {
      setConnect(null);
      if (cancelled) return;
      const over = nodeAt(e.clientX, e.clientY);
      if (over && over !== g.from) addEdge(g.from, over);
      else if (!over) {
        // 何もないところで離した → そこに新しい行を作ってつなぐ
        const w = toWorld(e.clientX, e.clientY);
        setCreating({ x: w.x, y: w.y - 20, from: g.from });
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!db.canEdit) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-flow-node], [data-flow-ui], textarea, input")) return;
    const w = toWorld(e.clientX, e.clientY);
    setCreating({ x: w.x - NODE_WIDTH / 2, y: w.y - 20, from: null });
  };

  // ---------- キーボード ----------
  const onCanvasKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
    const step = e.shiftKey ? 160 : 48;
    const pan = (dx: number, dy: number) => setT((cur) => ({ ...cur, x: cur.x + dx, y: cur.y + dy }));
    switch (e.key) {
      case "ArrowLeft":
        pan(step, 0);
        break;
      case "ArrowRight":
        pan(-step, 0);
        break;
      case "ArrowUp":
        pan(0, step);
        break;
      case "ArrowDown":
        pan(0, -step);
        break;
      case "+":
      case "=":
        zoomBy(1.2);
        break;
      case "-":
      case "_":
        zoomBy(1 / 1.2);
        break;
      case "0":
        setT((cur) => ({ ...cur, k: 1 }));
        break;
      case "f":
      case "F":
        fit();
        break;
      case "Escape":
        setSelected(null);
        setConnect(null);
        break;
      case "Delete":
      case "Backspace": {
        const ed = edges.find((x) => x.id === selected);
        if (ed) removeEdge(ed);
        break;
      }
      default:
        return;
    }
    e.preventDefault();
  };
  // ノードに渡す関数は変えない（ドラッグ中に全ノードを描き直さないように）
  const latest = useRef({ db, posOf });
  latest.current = { db, posOf };
  const onNodeKey = useCallback(
    (e: KeyboardEvent<HTMLDivElement>, id: string) => {
      if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
      const { db: m, posOf: pos } = latest.current;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (m.canOpenRows) m.openRow(id);
        return;
      }
      const d = e.shiftKey ? 48 : 12;
      const delta = e.key === "ArrowLeft" ? [-d, 0] : e.key === "ArrowRight" ? [d, 0] : e.key === "ArrowUp" ? [0, -d] : e.key === "ArrowDown" ? [0, d] : null;
      if (!delta || !m.canEdit) return;
      e.preventDefault();
      e.stopPropagation();
      const p = pos(id);
      place(id, { x: p.x + delta[0], y: p.y + delta[1] });
    },
    [place],
  );

  // ---------- 描画 ----------
  const ids = idKey ? idKey.split(",") : [];
  const rects = ids.map((id) => ({ ...posOf(id), w: NODE_WIDTH, h: hOf(id) }));
  const b = boundsOf(rects) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const box = { x: b.minX - 320, y: b.minY - 360, w: b.maxX - b.minX + 640, h: b.maxY - b.minY + 680 };
  const anchors = (e: FlowEdge) => {
    const s = posOf(e.source);
    const tt = posOf(e.target);
    return edgeGeometry(s.x + NODE_WIDTH, s.y + hOf(e.source) / 2, tt.x - 3, tt.y + hOf(e.target) / 2);
  };
  const selectedEdge = selected ? edges.find((x) => x.id === selected) : undefined;
  const relationCount = edges.filter((e) => e.kind === "relation").length;
  const linkCount = edges.length - relationCount;
  const showNoRelation = !edgeProp;
  const canConnect = !!edgeProp;
  const grid = 24 * tf.k;

  return (
    <div className="pt-1 pb-2">
      <div
        ref={viewportRef}
        tabIndex={0}
        role="application"
        aria-label={t("分岐フロー（{0}件）。矢印キーで移動、+/- で拡大縮小、F で全体を表示", rows.length)}
        className={clsx(
          "relative overflow-hidden rounded-lg border border-c outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] select-none",
          ui.embedded ? "h-[480px]" : "h-[calc(100vh-230px)] min-h-[440px]",
          connect ? "cursor-crosshair" : panning ? "cursor-grabbing" : "cursor-default",
        )}
        style={{
          touchAction: "none",
          background: dark ? "#1c1c1c" : "var(--bg-soft)",
          backgroundImage: `radial-gradient(${dark ? "rgba(255,255,255,0.09)" : "rgba(55,53,47,0.13)"} ${Math.max(0.6, tf.k)}px, transparent 0)`,
          backgroundSize: `${grid}px ${grid}px`,
          backgroundPosition: `${tf.x}px ${tf.y}px`,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e, false)}
        onPointerCancel={(e) => endPointer(e, true)}
        onDoubleClick={onDoubleClick}
        onKeyDown={onCanvasKey}
      >
        <div className="absolute left-0 top-0" style={{ transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})`, transformOrigin: "0 0" }}>
          <svg className="absolute overflow-visible" style={{ left: box.x, top: box.y, width: box.w, height: box.h, pointerEvents: "none" }} aria-hidden>
            <defs>
              {(["relation", "link", "sel"] as const).map((m) => (
                <marker key={m} id={`${uid}-${m}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path
                    d="M 0 0 L 10 5 L 0 10 z"
                    style={{
                      fill: m === "sel" ? "var(--accent)" : m === "link" ? "color-mix(in srgb, var(--accent) 70%, var(--fg-faint))" : "var(--fg-soft)",
                    }}
                  />
                </marker>
              ))}
            </defs>
            <g transform={`translate(${-box.x} ${-box.y})`}>
              {edges.map((e) => {
                const g = anchors(e);
                const isSel = e.id === selected;
                return (
                  <g key={e.id}>
                    <path
                      d={g.d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14 / Math.max(0.5, tf.k)}
                      style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        setSelected(e.id);
                        viewportRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <title>{e.kind === "relation" ? t("{0}（クリックして選択・Delete で削除）", edgeProp?.name ?? t("リレーション")) : t("本文の選択肢・ページリンク")}</title>
                    </path>
                    <path
                      d={g.d}
                      fill="none"
                      strokeWidth={isSel ? 2.6 : 1.6}
                      strokeDasharray={e.kind === "link" ? "6 5" : undefined}
                      markerEnd={`url(#${uid}-${isSel ? "sel" : e.kind})`}
                      style={{
                        stroke: isSel ? "var(--accent)" : e.kind === "link" ? "color-mix(in srgb, var(--accent) 70%, var(--fg-faint))" : "var(--fg-soft)",
                        opacity: isSel ? 1 : 0.85,
                      }}
                    />
                  </g>
                );
              })}
              {connect &&
                (() => {
                  const s = posOf(connect.from);
                  const over = connect.over ? posOf(connect.over) : null;
                  const g = over
                    ? edgeGeometry(s.x + NODE_WIDTH, s.y + hOf(connect.from) / 2, over.x - 3, over.y + hOf(connect.over!) / 2)
                    : edgeGeometry(s.x + NODE_WIDTH, s.y + hOf(connect.from) / 2, connect.x, connect.y);
                  return <path d={g.d} fill="none" strokeWidth={2} strokeDasharray="4 4" markerEnd={`url(#${uid}-sel)`} style={{ stroke: "var(--accent)" }} />;
                })()}
            </g>
          </svg>
          {rows.map((r) => {
            const p = posOf(r.id);
            return (
              <FlowNode
                key={r.id}
                row={r}
                x={p.x}
                y={p.y}
                props={cardProps}
                statusProp={statusProp}
                canEdit={db.canEdit}
                canConnect={canConnect}
                dark={dark}
                editingTitle={ui.editTitleOf === r.id && db.canEdit}
                highlight={connect?.over === r.id}
                register={register}
                onKeyDown={onNodeKey}
              />
            );
          })}
          {creating && (
            <NewNodeInput
              at={creating}
              onCancel={() => setCreating(null)}
              onSubmit={(title) => void createAt(title, { x: creating.x, y: creating.y }, creating.from)}
            />
          )}
        </div>

        {/* 選択中の矢印 */}
        {selectedEdge &&
          (() => {
            const g = anchors(selectedEdge);
            const sx = tf.x + g.mid.x * tf.k;
            const sy = tf.y + g.mid.y * tf.k;
            const from = rowById.get(selectedEdge.source);
            return (
              <div
                data-flow-ui
                className="popover absolute z-10 flex items-center gap-1 px-1.5 py-1 text-[12px] whitespace-nowrap"
                style={{ left: sx, top: sy, transform: "translate(-50%, calc(-100% - 10px))" }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                {selectedEdge.kind === "relation" ? (
                  <>
                    <span className="text-faint px-1">{edgeProp?.name}</span>
                    {db.canEdit && (
                      <button type="button" className="btn btn-ghost text-[12px] py-0.5 px-1.5 text-red-600 dark:text-red-400" onClick={() => removeEdge(selectedEdge)}>
                        <Trash2 size={13} /> {t("矢印を削除")}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <span className="text-faint px-1">{t("本文の選択肢・リンク")}</span>
                    {db.canOpenRows && from && (
                      <button type="button" className="btn btn-ghost text-[12px] py-0.5 px-1.5" onClick={() => db.openRow(from.id)}>
                        <ExternalLink size={13} /> {t("元のシーンを開く")}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })()}

        {/* ツールバー */}
        <div data-flow-ui className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-md border border-c bg-[var(--bg)] p-0.5 shadow-sm" onPointerDown={(e) => e.stopPropagation()}>
          <ToolButton label={t("縮小（-）")} onClick={() => zoomBy(1 / 1.2)}>
            <Minus size={14} />
          </ToolButton>
          <button type="button" className="h-7 min-w-[46px] rounded px-1 text-[12px] tabular-nums text-soft hover-bg" title={t("100% に戻す（0）")} onClick={() => setT((cur) => ({ ...cur, k: 1 }))}>
            {Math.round(tf.k * 100)}%
          </button>
          <ToolButton label={t("拡大（+）")} onClick={() => zoomBy(1.2)}>
            <Plus size={14} />
          </ToolButton>
          <ToolButton label={t("全体を表示（F）")} onClick={fit}>
            <Maximize size={14} />
            <span className="hidden sm:inline text-[12px]">{t("全体を表示")}</span>
          </ToolButton>
          <ToolButton label={t("フローの設定")} onClick={(e) => setSettingsAnchor(settingsAnchor ? null : e.currentTarget)} active={!!settingsAnchor}>
            <Settings2 size={14} />
          </ToolButton>
        </div>
        <Popover anchor={settingsAnchor} open={!!settingsAnchor} onClose={() => setSettingsAnchor(null)} placement="bottom-end">
          <FlowSettings
            view={view}
            edgeProp={edgeProp}
            selfRelations={selfRelations}
            cardProps={cardProps}
            showLinks={showLinks}
            onShowLinks={setShowLinks}
            hasManual={hasManual}
            onResetLayout={() => {
              setSettingsAnchor(null);
              resetLayout();
            }}
          />
        </Popover>

        {/* 凡例・ヒント */}
        <div data-flow-ui className="absolute left-2 bottom-2 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-[var(--bg)]/90 px-2 py-1 text-[11px] text-soft border border-c">
          {edgeProp && (
            <span className="inline-flex items-center gap-1.5">
              <svg width="22" height="6" aria-hidden>
                <line x1="0" y1="3" x2="22" y2="3" style={{ stroke: "var(--fg-soft)" }} strokeWidth="1.6" />
              </svg>
              {t("{0}（{1}）", edgeProp.name, relationCount)}
            </span>
          )}
          {showLinks && !db.publicMode && (
            <span className="inline-flex items-center gap-1.5">
              <svg width="22" height="6" aria-hidden>
                <line x1="0" y1="3" x2="22" y2="3" strokeWidth="1.6" strokeDasharray="5 4" style={{ stroke: "color-mix(in srgb, var(--accent) 70%, var(--fg-faint))" }} />
              </svg>
              {t("本文の選択肢・リンク（{0}）", linkCount)}
            </span>
          )}
          {db.canEdit && <span className="hidden md:inline text-faint">{t("ダブルクリックで新規 ・ ● をドラッグでつなぐ ・ 矢印をクリックで削除")}</span>}
        </div>

        {/* 空の状態 */}
        {rows.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <div data-flow-ui className="pointer-events-auto text-center text-sm text-soft space-y-2">
              <GitFork size={28} strokeWidth={1.4} className="mx-auto text-faint" />
              <div>{t("表示するシーン（行）がありません")}</div>
              {db.canEdit && (
                <button type="button" className="btn text-[13px]" onClick={onNewRow}>
                  <Plus size={14} /> {t("新規")}
                </button>
              )}
              {db.canEdit && <div className="text-[12px] text-faint">{t("背景をダブルクリックしても作成できます")}</div>}
            </div>
          </div>
        )}
        {showNoRelation && rows.length > 0 && (
          <div data-flow-ui className="absolute left-1/2 top-3 z-10 w-[min(460px,calc(100%-24px))] -translate-x-1/2 rounded-lg border border-c bg-[var(--bg)] p-3 text-sm shadow-md" onPointerDown={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-2">
              <GitFork size={18} className="mt-0.5 shrink-0 text-[var(--accent)]" />
              <div className="space-y-1.5 min-w-0">
                <div className="font-medium">{t("矢印に使うリレーションがありません")}</div>
                <div className="text-[13px] text-soft leading-5">
                  {t("このデータベース自身へのリレーション（例:「次のシーン」）を追加すると、シーンどうしを矢印でつなげます。")}
                  {" "}
                  {linkCount > 0 ? t("点線は本文の選択肢・ページリンクです。") : t("本文の「選択肢」ブロックで分岐先を選ぶと、点線でも表示されます。")}
                </div>
                {db.canEdit ? (
                  <button type="button" className="btn btn-primary text-[13px]" onClick={() => void createRelation()}>
                    <Plus size={14} /> {t("「{0}」リレーションを作成", nextSceneName(db.data.properties))}
                  </button>
                ) : (
                  <div className="text-[12px] text-faint">{t("編集できる人が、プロパティの追加 →「リレーション」→ このデータベース を選ぶと作れます。")}</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ToolButton({ label, onClick, children, active }: { label: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={clsx("inline-flex h-7 items-center gap-1 rounded px-1.5 hover-bg", active ? "text-[var(--accent)]" : "text-soft")}
    >
      {children}
    </button>
  );
}

/** 背景のダブルクリック・つなぐ操作の終点で、新しい行のタイトルを入れる */
function NewNodeInput({ at, onSubmit, onCancel }: { at: Point; onSubmit: (title: string) => void; onCancel: () => void }) {
  const [v, setV] = useState("");
  const done = useRef(false);
  const finish = (ok: boolean) => {
    if (done.current) return;
    done.current = true;
    if (ok && v.trim()) onSubmit(v);
    else onCancel();
  };
  return (
    <div data-flow-ui className="absolute rounded-lg border-2 border-[var(--accent)] bg-[var(--bg)] p-1.5 shadow-md" style={{ left: at.x, top: at.y, width: NODE_WIDTH }} onPointerDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        className="w-full bg-transparent outline-none text-sm font-medium px-1 py-0.5"
        placeholder={t("新しいシーンのタイトル")}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
          }
        }}
      />
      <div className="px-1 text-[11px] text-faint">{t("Enter で作成 ・ Esc でキャンセル")}</div>
    </div>
  );
}
