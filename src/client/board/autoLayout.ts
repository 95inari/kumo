import { newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawArrowElement, ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { computeEdgeBends, layoutGraph, type LayoutDirection, type Point, type Rect } from "./layout";
import { ARROW_GAP, FRAME_PADDING, arrowMidpoint, arrowRoute, boxOf, commit, grownFrame, isNode, outlinePoint, selectedElements, sizeOfPoints, type Box, type Shape } from "./nodes/actions";

type El = ExcalidrawElement;

export interface AutoLayoutResult {
  nodes: number;
  edges: number;
  scope: "selection" | "frame" | "connected" | "page";
}

/** 矢印の両端がバインドされている図形 */
function ends(a: ExcalidrawArrowElement) {
  return { from: a.startBinding?.elementId ?? null, to: a.endBinding?.elementId ?? null };
}

/** カギ線（直角に曲がる矢印）か。Excalidraw の「カギ線」と、テンプレートの縦横だけの折れ線 */
function isElbow(a: ExcalidrawArrowElement) {
  if (a.elbowed) return true;
  const p = a.points;
  if (p.length < 3 || a.roundness) return false;
  for (let i = 1; i < p.length; i++) if (Math.abs(p[i][0] - p[i - 1][0]) >= 1 && Math.abs(p[i][1] - p[i - 1][1]) >= 1) return false;
  return true;
}

/**
 * カギ線の経路（端は図形の辺の中央）。整列の向きに重なっていればその向きで、だめなら直角の向きで結ぶ。
 * fixedStart / fixedEnd は Excalidraw のカギ線のバインド位置（図形の左上 0〜右下 1）
 */
function elbowRoute(a: Shape, b: Shape, dir: LayoutDirection) {
  const horizontal = () => {
    const ay = a.y + a.height / 2;
    const by = b.y + b.height / 2;
    if (b.x >= a.x + a.width) return { start: { x: a.x + a.width, y: ay }, end: { x: b.x, y: by }, fixedStart: [1, 0.5], fixedEnd: [0, 0.5], axis: "x" as const };
    if (a.x >= b.x + b.width) return { start: { x: a.x, y: ay }, end: { x: b.x + b.width, y: by }, fixedStart: [0, 0.5], fixedEnd: [1, 0.5], axis: "x" as const };
    return null;
  };
  const vertical = () => {
    const ax = a.x + a.width / 2;
    const bx = b.x + b.width / 2;
    if (b.y >= a.y + a.height) return { start: { x: ax, y: a.y + a.height }, end: { x: bx, y: b.y }, fixedStart: [0.5, 1], fixedEnd: [0.5, 0], axis: "y" as const };
    if (a.y >= b.y + b.height) return { start: { x: ax, y: a.y }, end: { x: bx, y: b.y + b.height }, fixedStart: [0.5, 0], fixedEnd: [0.5, 1], axis: "y" as const };
    return null;
  };
  const r = dir === "LR" ? (horizontal() ?? vertical()) : (vertical() ?? horizontal());
  if (!r) return null;
  const dx = r.end.x - r.start.x;
  const dy = r.end.y - r.start.y;
  const straight = r.axis === "x" ? Math.abs(dy) < 1 : Math.abs(dx) < 1;
  const points: [number, number][] = straight
    ? [
        [0, 0],
        [dx, dy],
      ]
    : r.axis === "x"
      ? [
          [0, 0],
          [dx / 2, 0],
          [dx / 2, dy],
          [dx, dy],
        ]
      : [
          [0, 0],
          [0, dy / 2],
          [dx, dy / 2],
          [dx, dy],
        ];
  return { start: r.start, points, fixedStart: r.fixedStart, fixedEnd: r.fixedEnd };
}

/** 選択から整列の対象を決める（複数ノード → そのノード / 1ノード → つながった図全体 / フレーム → 中身 / なし → 全体） */
function collectScope(api: ExcalidrawImperativeAPI, all: readonly El[], arrows: ExcalidrawArrowElement[]): { nodes: El[]; scope: AutoLayoutResult["scope"]; frame: El | null } {
  const sel = selectedElements(api);
  const selNodes = sel.filter(isNode);
  if (sel.length === 1 && sel[0].type === "frame") {
    return { nodes: all.filter((e) => isNode(e) && e.frameId === sel[0].id), scope: "frame", frame: sel[0] };
  }
  if (selNodes.length >= 2) return { nodes: selNodes, scope: "selection", frame: null };
  if (selNodes.length === 1) {
    const seen = new Set([selNodes[0].id]);
    const queue = [selNodes[0].id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const a of arrows) {
        const { from, to } = ends(a);
        const other = from === id ? to : to === id ? from : null;
        if (other && !seen.has(other)) {
          seen.add(other);
          queue.push(other);
        }
      }
    }
    return { nodes: all.filter((e) => seen.has(e.id) && isNode(e)), scope: "connected", frame: null };
  }
  return { nodes: all.filter((e) => isNode(e) && !e.frameId), scope: "page", frame: null };
}

/** つながりに沿ってノードを自動で並べ、矢印を引き直す */
export function runAutoLayout(api: ExcalidrawImperativeAPI, direction: LayoutDirection): AutoLayoutResult {
  const all = api.getSceneElements();
  const byId = new Map(all.map((e) => [e.id, e]));
  const arrows = all.filter((e) => e.type === "arrow") as unknown as ExcalidrawArrowElement[];
  const { nodes, scope, frame } = collectScope(api, all, arrows);
  if (nodes.length < 2) return { nodes: nodes.length, edges: 0, scope };
  const ids = new Set(nodes.map((n) => n.id));
  const edges = arrows.filter((a) => {
    const { from, to } = ends(a);
    return from && to && ids.has(from) && ids.has(to) && from !== to;
  });
  const labelOf = (a: ExcalidrawArrowElement) => {
    const ref = a.boundElements?.find((b) => b.type === "text");
    return ref ? (byId.get(ref.id) as ExcalidrawTextElement | undefined) : undefined;
  };
  const result = layoutGraph(
    nodes.map((n) => ({ id: n.id, w: n.width, h: n.height, x: n.x, y: n.y })),
    edges.map((a) => {
      const label = labelOf(a);
      return { from: ends(a).from!, to: ends(a).to!, labelWidth: label ? label.width + 24 : 0 };
    }),
    { direction },
  );

  // 置く位置：フレームならフレームの内側、それ以外は今のまとまりの左上
  const origin = frame
    ? { x: frame.x + FRAME_PADDING, y: frame.y + FRAME_PADDING }
    : { x: Math.min(...nodes.map((n) => n.x)), y: Math.min(...nodes.map((n) => n.y)) };
  /** 動かしたあとのノード */
  const moved = new Map<string, El>();
  const updated: El[] = [];
  const byContainer = new Map<string, El[]>();
  for (const e of all) {
    const cid = (e as ExcalidrawTextElement).containerId;
    if (e.type === "text" && cid) byContainer.set(cid, [...(byContainer.get(cid) ?? []), e]);
  }
  for (const n of nodes) {
    const p = result.positions.get(n.id);
    if (!p) continue;
    const x = origin.x + p.x;
    const y = origin.y + p.y;
    const dx = x - n.x;
    const dy = y - n.y;
    const next = newElementWith(n, { x, y } as never);
    moved.set(n.id, next);
    updated.push(next);
    for (const t of byContainer.get(n.id) ?? []) updated.push(newElementWith(t, { x: t.x + dx, y: t.y + dy } as never));
  }
  const shapeOf = (id: string | null): El | null => (id ? (moved.get(id) ?? byId.get(id) ?? null) : null);

  // ---- 矢印を引き直す ----
  // カギ線はカギ線のまま。それ以外は輪郭から輪郭へ結び、ほかのノードを貫通する・往復で重なるときは弧にする
  const touched = arrows.filter((a) => {
    const { from, to } = ends(a);
    return (!!from && moved.has(from)) || (!!to && moved.has(to));
  });
  const bothEnds = touched.filter((a) => {
    const { from, to } = ends(a);
    return from !== to && !!shapeOf(from) && !!shapeOf(to);
  });
  const curvable = bothEnds.filter((a) => !isElbow(a));
  const rects = new Map<string, Rect>();
  for (const a of curvable) {
    for (const id of [ends(a).from!, ends(a).to!]) {
      const s = shapeOf(id)!;
      rects.set(id, { x: s.x, y: s.y, w: s.width, h: s.height });
    }
  }
  for (const s of moved.values()) rects.set(s.id, { x: s.x, y: s.y, w: s.width, h: s.height });
  const bends = computeEdgeBends(
    rects,
    curvable.map((a) => ({ from: ends(a).from!, to: ends(a).to! })),
    { labeled: curvable.map((a) => !!labelOf(a)) },
  );
  const bendOf = new Map(curvable.map((a, i) => [a.id, bends[i]]));

  const place = (a: ExcalidrawArrowElement, start: Point, points: [number, number][], extra: Record<string, unknown>) => {
    const next = newElementWith(a, { x: start.x, y: start.y, ...sizeOfPoints(points), points, ...extra } as never) as ExcalidrawArrowElement;
    updated.push(next);
    const label = labelOf(a);
    if (label) {
      const mid = arrowMidpoint(next);
      updated.push(newElementWith(label, { x: mid.x - label.width / 2, y: mid.y - label.height / 2 } as never));
    }
  };
  for (const a of touched) {
    const { from, to } = ends(a);
    const fs = shapeOf(from);
    const ts = shapeOf(to);
    if (fs && ts && from !== to) {
      if (isElbow(a)) {
        const r = elbowRoute(fs, ts, direction);
        if (r) {
          place(a, r.start, r.points, {
            startBinding: a.startBinding && { ...a.startBinding, focus: 0, ...(a.elbowed ? { fixedPoint: r.fixedStart } : {}) },
            endBinding: a.endBinding && { ...a.endBinding, focus: 0, ...(a.elbowed ? { fixedPoint: r.fixedEnd } : {}) },
          });
          continue;
        }
        if (a.elbowed) continue; // 図形が重なっていて結べない（Excalidraw に任せる）
      }
      const r = arrowRoute(fs, ts, bendOf.get(a.id) ?? 0);
      // バインドの focus / gap も引き直した位置に合わせる（あとで図形を動かしたときに矢印が跳ねない）
      place(a, r.start, r.points, {
        roundness: r.curved ? { type: 2 } : a.roundness,
        startBinding: { ...a.startBinding!, focus: 0, gap: ARROW_GAP },
        endBinding: { ...a.endBinding!, focus: 0, gap: ARROW_GAP },
      });
      continue;
    }
    // 同じノードに出入りする矢印: ノードと一緒に平行移動する
    if (from && from === to && fs) {
      const before = byId.get(from)!;
      place(a, { x: a.x + fs.x - before.x, y: a.y + fs.y - before.y }, a.points.map((p) => [p[0], p[1]] as [number, number]), {});
      continue;
    }
    // 片方だけバインドされた矢印: 動いた側の端だけ、もう片方の端に向けて輪郭へ付け直す
    if (a.points.length !== 2 || a.elbowed) continue;
    const p0 = { x: a.x + a.points[0][0], y: a.y + a.points[0][1] };
    const p1 = { x: a.x + a.points[1][0], y: a.y + a.points[1][1] };
    if (from && fs && moved.has(from) && !to) {
      const s = outlinePoint(fs, p1, a.startBinding?.gap ?? ARROW_GAP);
      place(a, s, [[0, 0], [p1.x - s.x, p1.y - s.y]], { startBinding: { ...a.startBinding!, focus: 0 } });
    } else if (to && ts && moved.has(to) && !from) {
      const e = outlinePoint(ts, p0, a.endBinding?.gap ?? ARROW_GAP);
      place(a, p0, [[0, 0], [e.x - p0.x, e.y - p0.y]], { endBinding: { ...a.endBinding!, focus: 0 } });
    }
  }

  // フレームの中のノードを動かしたら、はみ出した分だけフレームを広げる（フレームの外は切り取られて見えなくなるため）
  const framed = new Map<string, Box[]>();
  for (const n of moved.values()) {
    if (!n.frameId) continue;
    framed.set(n.frameId, [...(framed.get(n.frameId) ?? []), boxOf(n)]);
  }
  for (const [fid, boxes] of framed) {
    const f = byId.get(fid);
    const grown = f ? grownFrame(f, boxes) : null;
    if (grown) updated.push(grown);
  }
  commit(api, updated);
  const targets = api.getSceneElements().filter((e) => moved.has(e.id));
  api.scrollToContent(targets, { fitToContent: true, animate: true, duration: 300 });
  return { nodes: nodes.length, edges: edges.length, scope };
}
