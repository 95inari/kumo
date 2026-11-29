import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Plus } from "lucide-react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { toast } from "../../components/ui";
import { addConnectedNode, addConnectedNodeAt, boxOf, centerOf, connectNodes, isNode, nextKindOf, nextSizeOf, outlinePoint, overlaps, type Direction } from "../nodes/actions";
import { toScene, toView, type BoardSnap } from "./context";
import { t } from "../../lib/i18n";

const DIR_LABEL: Record<Direction, string> = { right: t("右"), down: t("下"), left: t("左"), up: t("上") };
const DRAG_THRESHOLD = 6;

interface DragState {
  /** 線の始点・終点（ボードの左上からの座標） */
  from: { left: number; top: number };
  to: { left: number; top: number };
  /** 離すとつながるノード */
  target: ExcalidrawElement | null;
  /** 何もない所で離すと置かれるノードのプレビュー */
  ghost: { width: number; height: number; label: string; round: boolean; stroke: string; fill: string } | null;
}

/**
 * ノードを1つ選んでいるときに上下左右に出る「＋」。
 * クリック: その向きに次のノード / ドラッグ: 別のノードの上で離すとつなぐ・何もない所で離すとそこに次のノード / Esc: 取り消し
 */
export function QuickConnect({ api, snap }: { api: ExcalidrawImperativeAPI; snap: BoardSnap }) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // ドラッグ中にスクロール・ズームしても最新の表示状態で座標を変換する
  const snapRef = useRef(snap);
  useLayoutEffect(() => {
    snapRef.current = snap;
  });
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const node = snap.selected.length === 1 && isNode(snap.selected[0]) ? snap.selected[0] : null;
  if (!node || (snap.busy && !drag)) return <div ref={rootRef} />;

  const c = centerOf(boxOf(node));
  const off = 20 / snap.zoom;
  const handles: Record<Direction, { left: number; top: number }> = {
    right: toView(snap, node.x + node.width + off, c.y),
    down: toView(snap, c.x, node.y + node.height + off),
    left: toView(snap, node.x - off, c.y),
    up: toView(snap, c.x, node.y - off),
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, dir: Direction) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const overlay = rootRef.current?.parentElement;
    const board = overlay?.parentElement;
    if (!overlay || !board) return;
    const pid = e.pointerId;
    const btn = e.currentTarget;
    // ＋ボタンがポインタを捕まえておく（タッチでもドラッグが途切れず、Excalidraw 側にも操作が流れない）
    try {
      btn.setPointerCapture(pid);
    } catch {
      /* 捕まえられなくても window のイベントで拾える */
    }
    const srcId = node.id;
    const sx = e.clientX;
    const sy = e.clientY;
    let dragging = false;

    const source = () => {
      const el = api.getSceneElements().find((x) => x.id === srcId);
      return el && isNode(el) ? el : null;
    };
    /** ツールバー・パレットなどの上ではなく、ボードの描画面の上か */
    const onCanvas = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y);
      return el instanceof HTMLCanvasElement && board.contains(el);
    };
    const hit = (p: { x: number; y: number }) => {
      const els = api.getSceneElements();
      for (let i = els.length - 1; i >= 0; i--) {
        const el = els[i];
        if (el.id !== srcId && isNode(el) && p.x >= el.x && p.x <= el.x + el.width && p.y >= el.y && p.y <= el.y + el.height) return el;
      }
      return null;
    };
    const locate = (ev: PointerEvent) => {
      const s = snapRef.current;
      const rect = overlay.getBoundingClientRect();
      const p = toScene(s, rect, ev.clientX, ev.clientY);
      const canvas = onCanvas(ev.clientX, ev.clientY);
      return { s, rect, p, canvas, target: canvas ? hit(p) : null };
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD) return;
      dragging = true;
      const src = source();
      if (!src) return finish();
      const { s, rect, p, canvas, target } = locate(ev);
      const kind = nextKindOf(src);
      const size = nextSizeOf(src, kind);
      const free = canvas && !target && !overlaps({ x: p.x - size.w / 2, y: p.y - size.h / 2, ...size }, boxOf(src), 0);
      const start = outlinePoint(src, target ? centerOf(boxOf(target)) : p, 0);
      setDrag({
        from: toView(s, start.x, start.y),
        to: { left: ev.clientX - rect.left, top: ev.clientY - rect.top },
        target,
        ghost: free
          ? {
              width: size.w * s.zoom,
              height: size.h * s.zoom,
              label: kind ? t(kind.short) : "",
              round: (kind?.type ?? src.type) === "ellipse",
              stroke: kind?.stroke ?? src.strokeColor,
              fill: kind?.bg ?? src.backgroundColor,
            }
          : null,
      });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      finish();
      const src = source();
      if (!src) return;
      if (!dragging) {
        addConnectedNode(api, src, dir);
        return;
      }
      const { p, canvas, target } = locate(ev);
      if (target) {
        if (connectNodes(api, src.id, target.id) === "exists") toast(t("この2つのノードはすでに矢印でつながっています"));
        return;
      }
      // 何もない所で離した → そこに次のノードを置いてつなぐ（ツールバーやパレットの上で離したら取り消し）
      if (canvas) addConnectedNodeAt(api, src, p);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish();
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("keydown", onKey, true);
      try {
        if (btn.hasPointerCapture(pid)) btn.releasePointerCapture(pid);
      } catch {
        /* すでに外れている */
      }
      cleanupRef.current = null;
      setDrag(null);
    };
    cleanupRef.current?.();
    cleanupRef.current = finish;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("keydown", onKey, true);
  };

  return (
    <div ref={rootRef}>
      {/* ドラッグ中もボタンは消さない（消すとポインタの捕捉が外れて、タッチ操作のドラッグが途切れる） */}
      {(Object.keys(handles) as Direction[]).map((dir) => (
        <button
          key={dir}
          type="button"
          className="kumo-qc-handle"
          data-hidden={!!drag}
          style={handles[dir]}
          title={t("{0}に次のノードを追加（ドラッグして別のノードの上で離すとつなぐ／何もない所で離すとそこに追加）", DIR_LABEL[dir])}
          aria-label={t("{0}に接続ノードを追加", DIR_LABEL[dir])}
          onPointerDown={(e) => onPointerDown(e, dir)}
          onClick={(e) => {
            // キーボード（Enter / Space）で押したとき
            if (e.detail === 0) addConnectedNode(api, node, dir);
          }}
        >
          <Plus size={13} strokeWidth={2.6} />
        </button>
      ))}
      {drag && (
        <>
          <svg className="kumo-drag-svg">
            <line x1={drag.from.left} y1={drag.from.top} x2={drag.to.left} y2={drag.to.top} stroke="var(--tl-color-selected)" strokeWidth={2} strokeDasharray="6 4" />
          </svg>
          {drag.target && (
            <div
              className="kumo-ghost"
              data-target="true"
              style={{ ...toView(snap, drag.target.x - 6, drag.target.y - 6), width: (drag.target.width + 12) * snap.zoom, height: (drag.target.height + 12) * snap.zoom }}
            />
          )}
          {drag.ghost && (
            <div
              className="kumo-drag-ghost"
              style={{
                left: drag.to.left,
                top: drag.to.top,
                width: drag.ghost.width,
                height: drag.ghost.height,
                borderRadius: drag.ghost.round ? "50%" : 6,
                ["--kumo-ghost-stroke" as string]: drag.ghost.stroke,
                ["--kumo-ghost-fill" as string]: drag.ghost.fill,
              }}
            >
              {drag.ghost.label}
            </div>
          )}
        </>
      )}
    </div>
  );
}
