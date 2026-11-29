import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { NODE_KIND_BY_ID } from "../nodes/kinds";
import { arrowRoute, boxOf, commit, isNode, overlaps, viewportCenter, type Box } from "../nodes/actions";
import { computeEdgeBends, layoutGraph, type Rect } from "../layout";
import type { BoardTemplate } from "./templates";

const PAD = 56;
const NUNITO = 6;

/** 1行の文字の幅（文字の大きさを 1 とした目安。漢字・かななどの全角は 1、英数字などは 0.6） */
const textEms = (line: string) => [...line].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 1 : 0.6), 0);

/** テンプレートの各ノードの矩形（テンプレート内のローカル座標） */
export function templateRects(tpl: BoardTemplate): { nodes: Map<string, Rect>; texts: Rect[] } {
  const nodes = new Map<string, Rect>();
  const size = (key: string) => {
    const n = tpl.nodes.find((x) => x.key === key)!;
    const k = NODE_KIND_BY_ID[n.kind];
    const s = n.scale ?? 1;
    return { w: (n.w ?? k.w) * s, h: (n.h ?? k.h) * s };
  };
  const layout = tpl.layout;
  if (layout.type === "grid") {
    for (const n of tpl.nodes) {
      const s = size(n.key);
      const [c, r] = n.at ?? [0, 0];
      nodes.set(n.key, { x: c * layout.dx - s.w / 2, y: r * layout.dy - s.h / 2, w: s.w, h: s.h });
    }
  } else {
    const res = layoutGraph(
      // 定義順を並び順のヒントにする（サイズの違いで順番が入れ替わらないよう十分に離す）
      tpl.nodes.map((n, i) => ({ id: n.key, ...size(n.key), x: 0, y: i * 10000 })),
      tpl.edges.map((e) => ({ from: e.from, to: e.to, labelWidth: e.label ? Math.ceil(Math.max(...e.label.split("\n").map(textEms)) * 16) + 8 : 0 })),
      { direction: layout.type === "auto-tb" ? "TB" : "LR", rankGap: layout.rankGap, nodeGap: layout.nodeGap },
    );
    for (const n of tpl.nodes) {
      const p = res.positions.get(n.key) ?? { x: 0, y: 0 };
      nodes.set(n.key, { x: p.x, y: p.y, ...size(n.key) });
    }
  }
  const texts: Rect[] = (tpl.texts ?? []).map((t) => {
    const lines = t.text.split("\n");
    const fs = t.size === "s" ? 16 : 20;
    const w = Math.ceil(Math.max(...lines.map(textEms)) * fs) + 16;
    const h = lines.length * Math.round(fs * 1.35) + 8;
    const cx = layout.type === "grid" ? t.at[0] * layout.dx : t.at[0];
    const cy = layout.type === "grid" ? t.at[1] * layout.dy : t.at[1];
    return { x: t.align === "start" ? cx : cx - w / 2, y: cy - h / 2, w, h };
  });
  return { nodes, texts };
}

const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** 閉路の外側へ膨らむ量（中間点 = 中点 + bend × (-u.y, u.x)） */
function outwardBend(a: Rect, b: Rect, centroid: { x: number; y: number }) {
  const ac = center(a);
  const bc = center(b);
  const len = Math.hypot(bc.x - ac.x, bc.y - ac.y) || 1;
  const ux = (bc.x - ac.x) / len;
  const uy = (bc.y - ac.y) / len;
  const mx = (ac.x + bc.x) / 2 - centroid.x;
  const my = (ac.y + bc.y) / 2 - centroid.y;
  const side = -uy * mx + ux * my >= 0 ? 1 : -1;
  return side * Math.round(len * 0.2);
}

/**
 * テンプレートを画面中央（空いている場所）にフレームごと挿入する。
 * 矢印は両端のノードにバインドするので、あとから自由に動かせる。
 */
export function insertTemplate(api: ExcalidrawImperativeAPI, tpl: BoardTemplate): string | null {
  const { nodes: rects, texts } = templateRects(tpl);
  const all = [...rects.values(), ...texts];
  if (!all.length) return null;
  const minX = Math.min(...all.map((r) => r.x));
  const minY = Math.min(...all.map((r) => r.y));
  const maxX = Math.max(...all.map((r) => r.x + r.w));
  const maxY = Math.max(...all.map((r) => r.y + r.h));
  const frameW = Math.round(maxX - minX + PAD * 2);
  const frameH = Math.round(maxY - minY + PAD * 2);

  // 置き場所：画面中央 → 重なるなら右へずらす
  const vc = viewportCenter(api);
  const obstacles: Box[] = api.getSceneElements().filter((e) => isNode(e) || e.type === "frame").map(boxOf);
  let fbox: Box = { x: vc.x - frameW / 2, y: vc.y - frameH / 2, w: frameW, h: frameH };
  for (let i = 0; i < 30 && obstacles.some((o) => overlaps(o, fbox, 32)); i++) fbox = { ...fbox, x: fbox.x + frameW / 3 };
  const at = (r: Rect): Rect => ({ x: fbox.x + r.x - minX + PAD, y: fbox.y + r.y - minY + PAD, w: r.w, h: r.h });
  const local = new Map([...rects].map(([k, r]) => [k, at(r)]));
  const typeOf = new Map(tpl.nodes.map((n) => [n.key, NODE_KIND_BY_ID[n.kind].type]));
  const shapeOf = (key: string, r: Rect) => ({ type: typeOf.get(key) ?? "rectangle", x: r.x, y: r.y, width: r.w, height: r.h });

  const prefix = Math.random().toString(36).slice(2, 8);
  const idOf = (key: string) => `${prefix}-${key}`;
  const frameId = `${prefix}-frame`;
  const skeletons: Record<string, unknown>[] = [];
  const children: string[] = [];

  for (const n of tpl.nodes) {
    const k = NODE_KIND_BY_ID[n.kind];
    const r = local.get(n.key)!;
    children.push(idOf(n.key));
    skeletons.push({
      type: k.type,
      id: idOf(n.key),
      x: r.x,
      y: r.y,
      width: r.w,
      height: r.h,
      strokeColor: k.stroke,
      backgroundColor: k.bg,
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: k.strokeStyle,
      roughness: 0,
      roundness: k.type === "rectangle" ? (k.rounded ? { type: 3 } : null) : { type: 2 },
      customData: { kumoKind: k.id },
      label: { text: n.label, fontSize: 18, fontFamily: NUNITO, strokeColor: k.text, textAlign: k.align ?? "center", verticalAlign: k.valign ?? "middle" },
    });
  }
  (tpl.texts ?? []).forEach((t, i) => {
    const r = at(texts[i]);
    const id = `${prefix}-text-${i}`;
    children.push(id);
    skeletons.push({
      type: "text",
      id,
      x: r.x,
      y: r.y,
      text: t.text,
      fontSize: t.size === "s" ? 16 : 20,
      fontFamily: NUNITO,
      strokeColor: t.size === "s" ? "#1e1e1e" : "#868e96",
      textAlign: t.align === "start" ? "left" : "center",
    });
  });

  const bends = computeEdgeBends(local, tpl.edges.map((e) => ({ from: e.from, to: e.to })), { labeled: tpl.edges.map((e) => !!e.label) });
  const loopKeys = new Set(tpl.edges.filter((e) => e.curve === "out").flatMap((e) => [e.from, e.to]));
  const loopRects = [...loopKeys].map((k) => local.get(k)!).filter(Boolean);
  const centroid = {
    x: loopRects.reduce((s, r) => s + r.x + r.w / 2, 0) / (loopRects.length || 1),
    y: loopRects.reduce((s, r) => s + r.y + r.h / 2, 0) / (loopRects.length || 1),
  };
  tpl.edges.forEach((e, i) => {
    const a = local.get(e.from);
    const b = local.get(e.to);
    if (!a || !b) return;
    const elbow = tpl.arrowKind === "elbow";
    const tb = tpl.layout.type === "auto-tb";
    let start: { x: number; y: number };
    let points: number[][];
    if (elbow) {
      // カギ線：親の下（右）中央 → 子の上（左）中央
      start = tb ? { x: a.x + a.w / 2, y: a.y + a.h } : { x: a.x + a.w, y: a.y + a.h / 2 };
      const end = tb ? { x: b.x + b.w / 2, y: b.y } : { x: b.x, y: b.y + b.h / 2 };
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      points = tb ? [[0, 0], [0, dy / 2], [dx, dy / 2], [dx, dy]] : [[0, 0], [dx / 2, 0], [dx / 2, dy], [dx, dy]];
    } else {
      // 端は図形の輪郭（ひし形・楕円は形どおり）に置く。弧のときは弧の頂点に向かって出入りする
      const bend = typeof e.curve === "number" ? e.curve : e.curve === "out" ? outwardBend(a, b, centroid) : bends[i];
      const route = arrowRoute(shapeOf(e.from, a), shapeOf(e.to, b), bend);
      start = route.start;
      points = route.points;
    }
    const id = `${prefix}-edge-${i}`;
    children.push(id);
    skeletons.push({
      type: "arrow",
      id,
      x: start.x,
      y: start.y,
      points,
      strokeColor: "#495057",
      strokeWidth: 2,
      strokeStyle: e.dashed ? "dashed" : "solid",
      roughness: 0,
      roundness: points.length === 3 ? { type: 2 } : null,
      endArrowhead: "arrow",
      startArrowhead: null,
      start: { id: idOf(e.from) },
      end: { id: idOf(e.to) },
      ...(e.label ? { label: { text: e.label, fontSize: 14, fontFamily: NUNITO } } : {}),
    });
  });
  skeletons.unshift({ type: "frame", id: frameId, x: fbox.x, y: fbox.y, width: fbox.w, height: fbox.h, name: tpl.name, children });

  const elements = convertToExcalidrawElements(skeletons as never, { regenerateIds: false });
  commit(api, [], elements, [frameId]);
  const frame = api.getSceneElements().filter((e) => e.id === frameId);
  api.scrollToContent(frame, { fitToContent: true, animate: true, duration: 300 });
  return frameId;
}
