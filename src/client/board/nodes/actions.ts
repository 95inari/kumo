import { CaptureUpdateAction, convertToExcalidrawElements, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawArrowElement, ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { arcMiddle } from "../layout";
import { NODE_KIND_BY_ID, isNodeKindId, type NodeKind } from "./kinds";
import { t } from "../../lib/i18n";

/**
 * ノード（図形＋ラベル）と矢印を Excalidraw の要素として作る・つなぐ。
 * 要素の変更は必ず newElementWith（version を上げる）で行い、updateScene で反映する（同期は sync.ts が拾う）。
 */

export type Direction = "right" | "left" | "up" | "down";
type El = ExcalidrawElement;

export interface Point {
  x: number;
  y: number;
}

/** 新規ノードを置くときの間隔 */
export const NODE_GAP = { x: 130, y: 80 };
/** 矢印の端と図形のすき間。バインドの gap と同じ値にして、Excalidraw が引き直したときと位置をそろえる */
export const ARROW_GAP = 6;
/** 往復の矢印（A→B と B→A）を重ねないための曲げ */
export const PAIR_BEND = 30;
/** フレームを広げるときの内側の余白 */
export const FRAME_PADDING = 48;
const NODE_TYPES = new Set(["rectangle", "diamond", "ellipse"]);
const NUNITO = 6;
const LABEL_SIZE = 18;

export function isNode(el: El | null | undefined): boolean {
  return !!el && !el.isDeleted && NODE_TYPES.has(el.type) && !el.locked;
}

export const isFrame = (el: El | null | undefined) => !!el && !el.isDeleted && (el.type === "frame" || el.type === "magicframe");

export function getNodeKind(el: El | null | undefined): NodeKind | null {
  const k = (el?.customData as Record<string, unknown> | undefined)?.kumoKind;
  return isNodeKindId(k) ? NODE_KIND_BY_ID[k] : null;
}

/** ＋ハンドル・Tab で次に作るノードの種別（種別のない図形なら null = 同じ見た目の図形を複製） */
export function nextKindOf(src: El, kindOverride?: NodeKind | null): NodeKind | null {
  if (kindOverride) return kindOverride;
  const k = getNodeKind(src);
  return k ? NODE_KIND_BY_ID[k.next ?? k.id] : null;
}

/** 次に作るノードの大きさ */
export function nextSizeOf(src: El, kind: NodeKind | null) {
  return kind ? { w: kind.w, h: kind.h } : { w: src.width, h: src.height };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const boxOf = (el: El): Box => ({ x: el.x, y: el.y, w: el.width, h: el.height });
export const centerOf = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const overlaps = (a: Box, b: Box, pad = 16) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

/** 形のわかる図形（要素そのもの、または位置だけ差し替えたもの） */
export interface Shape {
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
}

const shapeCenter = (s: Shape): Point => ({ x: s.x + s.width / 2, y: s.y + s.height / 2 });

/**
 * 図形の輪郭から gap だけ外側の線と、中心から toward へ向かう半直線の交点。
 * 四角・ひし形・楕円を形どおりに扱う（外接矩形で近似すると、ひし形・楕円で矢印の先が図形から浮いてしまう）。
 */
export function outlinePoint(s: Shape, toward: Point, gap = ARROW_GAP): Point {
  const c = shapeCenter(s);
  const angle = s.angle ?? 0;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // 図形の回転を打ち消した向きで計算する
  const tx = toward.x - c.x;
  const ty = toward.y - c.y;
  const dx = tx * cos + ty * sin;
  const dy = -tx * sin + ty * cos;
  if (!dx && !dy) return c;
  const a = Math.max(s.width / 2, 0.5);
  const b = Math.max(s.height / 2, 0.5);
  let t: number;
  if (s.type === "ellipse") {
    t = 1 / Math.hypot(dx / (a + gap), dy / (b + gap));
  } else if (s.type === "diamond") {
    // 4辺を gap だけ外へ平行移動したひし形
    const k = 1 + gap * Math.hypot(1 / a, 1 / b);
    t = 1 / (Math.abs(dx) / (a * k) + Math.abs(dy) / (b * k));
  } else {
    t = Math.min(dx ? (a + gap) / Math.abs(dx) : Infinity, dy ? (b + gap) / Math.abs(dy) : Infinity);
  }
  const lx = dx * t;
  const ly = dy * t;
  return { x: c.x + lx * cos - ly * sin, y: c.y + lx * sin + ly * cos };
}

/**
 * from → to の矢印の経路（始点・矢印の points）。
 * bend は layout.ts と同じ向き（右向きの矢印で正なら下に膨らむ）。曲げるときは弧の頂点に向かって図形から出入りする
 */
export function arrowRoute(from: Shape, to: Shape, bend = 0, gap = ARROW_GAP) {
  const a = shapeCenter(from);
  const b = shapeCenter(to);
  const mid = Math.abs(bend) >= 1 ? arcMiddle(a, b, bend) : null;
  const start = outlinePoint(from, mid ?? b, gap);
  const end = outlinePoint(to, mid ?? a, gap);
  const points: [number, number][] = mid
    ? [
        [0, 0],
        [mid.x - start.x, mid.y - start.y],
        [end.x - start.x, end.y - start.y],
      ]
    : [
        [0, 0],
        [end.x - start.x, end.y - start.y],
      ];
  return { start, end, curved: !!mid, points };
}

/** points の外接矩形の大きさ（矢印の width / height） */
export function sizeOfPoints(points: readonly (readonly number[])[]) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** 矢印のラベルを置く位置（Excalidraw と同じく、点が奇数なら真ん中の点、偶数なら真ん中の区間の中点） */
export function arrowMidpoint(arrow: { x: number; y: number; points: readonly (readonly number[])[] }): Point {
  const pts = arrow.points;
  if (!pts.length) return { x: arrow.x, y: arrow.y };
  if (pts.length % 2 === 1) {
    const p = pts[(pts.length - 1) / 2];
    return { x: arrow.x + p[0], y: arrow.y + p[1] };
  }
  const p = pts[pts.length / 2 - 1];
  const q = pts[pts.length / 2];
  return { x: arrow.x + (p[0] + q[0]) / 2, y: arrow.y + (p[1] + q[1]) / 2 };
}

/** 新しく作った要素（まだ画面にないもの）をまとめてフレームに入れる。図形だけでなく中のラベルも同じフレームに入れる */
function inFrame(els: El[], frameId: string | null): El[] {
  return els.map((e) => ((e.frameId ?? null) === frameId ? e : ({ ...e, frameId } as El)));
}

/** 種別からノード（図形＋ラベル）を作る。x, y は左上 */
export function createNode(kind: NodeKind, x: number, y: number, opts: { label?: string; frameId?: string | null; w?: number; h?: number } = {}): El[] {
  const els = convertToExcalidrawElements([
    {
      type: kind.type,
      x,
      y,
      width: opts.w ?? kind.w,
      height: opts.h ?? kind.h,
      strokeColor: kind.stroke,
      backgroundColor: kind.bg,
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: kind.strokeStyle,
      roughness: 0,
      roundness: kind.type === "rectangle" ? (kind.rounded ? { type: 3 } : null) : { type: 2 },
      customData: { kumoKind: kind.id },
      label: {
        text: opts.label ?? t(kind.short),
        fontSize: LABEL_SIZE,
        fontFamily: NUNITO as never,
        strokeColor: kind.text,
        textAlign: kind.align ?? "center",
        verticalAlign: kind.valign ?? "middle",
      },
    },
  ] as never);
  return inFrame(els, opts.frameId ?? null);
}

/** 種別のない図形を「同じ見た目のノード」として複製する（ラベルは空） */
function cloneShape(src: El, x: number, y: number, frameId: string | null): El[] {
  const els = convertToExcalidrawElements([
    {
      type: src.type as "rectangle",
      x,
      y,
      width: src.width,
      height: src.height,
      strokeColor: src.strokeColor,
      backgroundColor: src.backgroundColor,
      fillStyle: src.fillStyle,
      strokeWidth: src.strokeWidth,
      strokeStyle: src.strokeStyle,
      roughness: src.roughness,
      roundness: src.roundness,
      label: { text: " ", fontSize: LABEL_SIZE, fontFamily: NUNITO as never, textAlign: "center", verticalAlign: "middle" },
    },
  ] as never);
  return inFrame(els, frameId);
}

/** 文字を測った text 要素を作る（ラベル・注記用） */
export function makeText(text: string, x: number, y: number, opts: { size?: number; color?: string; align?: "left" | "center"; containerId?: string | null; frameId?: string | null } = {}): ExcalidrawTextElement {
  const [t] = convertToExcalidrawElements([
    {
      type: "text",
      text,
      x,
      y,
      fontSize: opts.size ?? 16,
      fontFamily: NUNITO as never,
      strokeColor: opts.color ?? "#1e1e1e",
      textAlign: opts.align ?? "left",
      verticalAlign: "middle",
      frameId: opts.frameId ?? null,
    },
  ] as never) as ExcalidrawTextElement[];
  return opts.containerId ? (newElementWith(t, { containerId: opts.containerId, textAlign: "center", verticalAlign: "middle" } as never) as ExcalidrawTextElement) : t;
}

/**
 * 2つの図形を矢印でつなぐ（両端をバインド）。
 * 矢印の端は図形の輪郭（＋gap）に置く。bend を付けると弧にする（往復の矢印を分けるときなど）。
 * 戻り値: 追加する要素（矢印・ラベル）と、boundElements を更新した両端の図形
 */
export function connect(from: El, to: El, opts: { label?: string; dashed?: boolean; bend?: number } = {}): { added: El[]; updated: El[] } {
  const route = arrowRoute(from, to, opts.bend ?? 0);
  // 両端が同じフレームのときだけフレームに入れる（片方が外だと、矢印のフレームの外側が切り取られて見えなくなる）
  const frameId = from.frameId && from.frameId === to.frameId ? from.frameId : null;
  const [arrow0] = convertToExcalidrawElements([
    {
      type: "arrow",
      x: route.start.x,
      y: route.start.y,
      ...sizeOfPoints(route.points),
      points: route.points,
      strokeColor: "#495057",
      strokeWidth: 2,
      strokeStyle: opts.dashed ? "dashed" : "solid",
      roughness: 0,
      roundness: route.curved ? { type: 2 } : null,
      endArrowhead: "arrow",
      startArrowhead: null,
      frameId,
    },
  ] as never) as ExcalidrawArrowElement[];
  const added: El[] = [];
  const label = opts.label?.trim();
  let text: ExcalidrawTextElement | null = null;
  if (label) {
    const mid = arrowMidpoint(arrow0);
    text = makeText(label, mid.x, mid.y, { size: 14, containerId: arrow0.id, frameId });
    text = newElementWith(text, { x: mid.x - text.width / 2, y: mid.y - text.height / 2 } as never) as ExcalidrawTextElement;
  }
  const arrow = newElementWith(arrow0, {
    startBinding: { elementId: from.id, focus: 0, gap: ARROW_GAP },
    endBinding: { elementId: to.id, focus: 0, gap: ARROW_GAP },
    boundElements: text ? [{ id: text.id, type: "text" }] : null,
  } as never);
  added.push(arrow);
  if (text) added.push(text);
  const bind = (el: El) => newElementWith(el, { boundElements: [...(el.boundElements ?? []), { id: arrow.id, type: "arrow" }] } as never);
  return { added, updated: [bind(from), bind(to)] };
}

/** from → to の矢印（両端がバインドされたもの）があれば返す */
export function findArrow(api: ExcalidrawImperativeAPI, fromId: string, toId: string): ExcalidrawArrowElement | null {
  for (const e of api.getSceneElements()) {
    if (e.type !== "arrow") continue;
    const a = e as ExcalidrawArrowElement;
    if (a.startBinding?.elementId === fromId && a.endBinding?.elementId === toId) return a;
  }
  return null;
}

/**
 * 画面上の2つのノードを矢印でつなぐ（＋をドラッグして別のノードの上で離したとき）。
 * - 同じ向きの矢印がもうあれば作らず、その矢印を選択して "exists" を返す
 * - 逆向きの矢印があれば、重ならないように弧にする
 */
export function connectNodes(api: ExcalidrawImperativeAPI, fromId: string, toId: string): "connected" | "exists" | null {
  const els = api.getSceneElements();
  const from = els.find((e) => e.id === fromId);
  const to = els.find((e) => e.id === toId);
  if (!from || !to || from.id === to.id || !isNode(from) || !isNode(to)) return null;
  const existing = findArrow(api, from.id, to.id);
  if (existing) {
    api.updateScene({ appState: { selectedElementIds: { [existing.id]: true } } as never });
    return "exists";
  }
  const reverse = findArrow(api, to.id, from.id);
  const { added, updated } = connect(from, to, { bend: reverse ? PAIR_BEND : 0 });
  commit(api, updated, added);
  return "connected";
}

/** 要素の差し替え・追加をまとめて反映（元に戻せる操作として記録） */
export function commit(api: ExcalidrawImperativeAPI, updated: El[], added: El[] = [], select?: string[]) {
  const map = new Map(updated.map((e) => [e.id, e]));
  const elements = api.getSceneElementsIncludingDeleted().map((e) => map.get(e.id) ?? e);
  api.updateScene({
    elements: [...elements, ...added],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    ...(select ? { appState: { selectedElementIds: Object.fromEntries(select.map((id) => [id, true])) } as never } : {}),
  });
}

/** box がすっぽり入る一番手前のフレーム */
export function frameContaining(api: ExcalidrawImperativeAPI, box: Box): El | null {
  const els = api.getSceneElements();
  for (let i = els.length - 1; i >= 0; i--) {
    const f = els[i];
    if (isFrame(f) && box.x >= f.x && box.y >= f.y && box.x + box.w <= f.x + f.width && box.y + box.h <= f.y + f.height) return f;
  }
  return null;
}

/** boxes がはみ出していれば、フレームを（余白つきで）入る大きさまで広げる。広げる必要がなければ null */
export function grownFrame(frame: El, boxes: Box[], pad = FRAME_PADDING): El | null {
  const outside = boxes.filter((b) => b.x < frame.x || b.y < frame.y || b.x + b.w > frame.x + frame.width || b.y + b.h > frame.y + frame.height);
  if (!outside.length) return null;
  const x1 = Math.min(frame.x, ...outside.map((b) => b.x - pad));
  const y1 = Math.min(frame.y, ...outside.map((b) => b.y - pad));
  const x2 = Math.max(frame.x + frame.width, ...outside.map((b) => b.x + b.w + pad));
  const y2 = Math.max(frame.y + frame.height, ...outside.map((b) => b.y + b.h + pad));
  return newElementWith(frame, { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } as never);
}

/** 置ける場所を探す（希望位置から、進む向きと直角の方向へ少しずつずらす） */
function freeSpot(want: Box, dir: Direction, obstacles: Box[]): Box {
  const step = dir === "left" || dir === "right" ? want.h + NODE_GAP.y / 2 : want.w + NODE_GAP.x / 3;
  for (let i = 0; i < 12; i++) {
    const off = i === 0 ? 0 : Math.ceil(i / 2) * step * (i % 2 ? 1 : -1);
    const b = dir === "left" || dir === "right" ? { ...want, y: want.y + off } : { ...want, x: want.x + off };
    if (!obstacles.some((o) => overlaps(o, b))) return b;
  }
  return want;
}

export function boxInDirection(src: Box, size: { w: number; h: number }, dir: Direction): Box {
  const c = centerOf(src);
  switch (dir) {
    case "right":
      return { x: src.x + src.w + NODE_GAP.x, y: c.y - size.h / 2, ...size };
    case "left":
      return { x: src.x - NODE_GAP.x - size.w, y: c.y - size.h / 2, ...size };
    case "down":
      return { x: c.x - size.w / 2, y: src.y + src.h + NODE_GAP.y, ...size };
    case "up":
      return { x: c.x - size.w / 2, y: src.y - NODE_GAP.y - size.h, ...size };
  }
}

/** src から矢印でつないだ新しいノードを box の位置に作り、選択する。frame を渡すとそのフレームに入れる（はみ出すならフレームを広げる） */
function placeConnectedNode(api: ExcalidrawImperativeAPI, src: El, box: Box, kind: NodeKind | null, frame: El | null): string {
  const frameId = frame?.id ?? null;
  const nodeEls = kind ? createNode(kind, box.x, box.y, { frameId }) : cloneShape(src, box.x, box.y, frameId);
  const node = nodeEls[0];
  const { added, updated } = connect(src, node);
  const changed = [updated[0]];
  const grown = frame ? grownFrame(frame, [box]) : null;
  if (grown) changed.push(grown);
  commit(api, changed, [updated[1], ...nodeEls.slice(1), ...added], [node.id]);
  ensureVisible(api, node);
  return node.id;
}

/** 選択中のノードの隣に、矢印でつないだ次のノードを追加する */
export function addConnectedNode(api: ExcalidrawImperativeAPI, src: El, dir: Direction, kindOverride?: NodeKind | null): string | null {
  const kind = nextKindOf(src, kindOverride);
  const size = nextSizeOf(src, kind);
  const obstacles = api
    .getSceneElements()
    .filter((e) => e.id !== src.id && (isNode(e) || (e.type === "text" && !(e as ExcalidrawTextElement).containerId)))
    .map(boxOf);
  const spot = freeSpot(boxInDirection(boxOf(src), size, dir), dir, obstacles);
  // フレームの中のノードから伸ばしたときは、新しいノードも同じフレームに入れる（はみ出す分はフレームを広げる）
  const frame = src.frameId ? (api.getSceneElements().find((e) => e.id === src.frameId && isFrame(e)) ?? null) : null;
  return placeConnectedNode(api, src, spot, kind, frame);
}

/** src から矢印でつないだ次のノードを、at（シーン座標）を中心に追加する（＋をドラッグして何もない所で離したとき） */
export function addConnectedNodeAt(api: ExcalidrawImperativeAPI, src: El, at: Point): string | null {
  const kind = nextKindOf(src);
  const size = nextSizeOf(src, kind);
  const box = { x: at.x - size.w / 2, y: at.y - size.h / 2, ...size };
  // 元のノードに重なる位置では作らない（すぐ近くで離したときは取り消し扱い）
  if (overlaps(box, boxOf(src), 0)) return null;
  return placeConnectedNode(api, src, box, kind, frameContaining(api, box));
}

/** 要素が画面の端（パレットの下など）に隠れていたら、見える位置までスクロールする */
export function ensureVisible(api: ExcalidrawImperativeAPI, el: El) {
  const s = api.getAppState();
  const z = s.zoom.value;
  const margin = 200 / z;
  const left = -s.scrollX + margin;
  const top = -s.scrollY + 80 / z;
  const right = -s.scrollX + s.width / z - margin;
  const bottom = -s.scrollY + s.height / z - 80 / z;
  if (el.x >= left && el.y >= top && el.x + el.width <= right && el.y + el.height <= bottom) return;
  const fresh = api.getSceneElements().filter((e) => e.id === el.id);
  if (fresh.length) api.scrollToContent(fresh, { animate: true, duration: 250 });
}

/** パレットからノードを追加（選択中のノードがあれば右につなぐ、なければ画面の中央）。フレームの中に置いたらそのフレームに入れる */
export function addNodeFromPalette(api: ExcalidrawImperativeAPI, kind: NodeKind, at?: { x: number; y: number }): string | null {
  const selected = selectedElements(api);
  if (!at && selected.length === 1 && isNode(selected[0])) return addConnectedNode(api, selected[0], "right", kind);
  const pos = at ?? viewportCenter(api);
  const obstacles = api.getSceneElements().filter(isNode).map(boxOf);
  const spot = freeSpot({ x: pos.x - kind.w / 2, y: pos.y - kind.h / 2, w: kind.w, h: kind.h }, "right", obstacles);
  const els = createNode(kind, spot.x, spot.y, { frameId: frameContaining(api, spot)?.id ?? null });
  commit(api, [], els, [els[0].id]);
  ensureVisible(api, els[0]);
  return els[0].id;
}

export function selectedElements(api: ExcalidrawImperativeAPI): El[] {
  const ids = api.getAppState().selectedElementIds;
  return api.getSceneElements().filter((e) => ids[e.id]);
}

/** 画面中央のシーン座標 */
export function viewportCenter(api: ExcalidrawImperativeAPI) {
  const s = api.getAppState();
  return { x: -s.scrollX + s.width / 2 / s.zoom.value, y: -s.scrollY + s.height / 2 / s.zoom.value };
}

/** 矢印のラベルを付け替える（空文字で外す） */
export function setArrowLabel(api: ExcalidrawImperativeAPI, arrow: ExcalidrawArrowElement, text: string) {
  const all = api.getSceneElementsIncludingDeleted();
  const ref = arrow.boundElements?.find((b) => b.type === "text");
  const old = ref ? (all.find((e) => e.id === ref.id) as ExcalidrawTextElement | undefined) : undefined;
  const updated: El[] = [];
  const added: El[] = [];
  let bound = (arrow.boundElements ?? []).filter((b) => b.type !== "text");
  if (old) updated.push(newElementWith(old, { isDeleted: true } as never));
  if (text.trim()) {
    const mid = arrowMidpoint(arrow);
    let t = makeText(text.trim(), mid.x, mid.y, { size: 14, containerId: arrow.id, frameId: arrow.frameId });
    t = newElementWith(t, { x: mid.x - t.width / 2, y: mid.y - t.height / 2 } as never) as ExcalidrawTextElement;
    added.push(t);
    bound = [...bound, { id: t.id, type: "text" }];
  }
  updated.push(newElementWith(arrow, { boundElements: bound.length ? bound : null } as never));
  commit(api, updated, added);
}

/** 矢印のラベル（今の文字） */
export function arrowLabel(api: ExcalidrawImperativeAPI, arrow: ExcalidrawArrowElement): string {
  const ref = arrow.boundElements?.find((b) => b.type === "text");
  if (!ref) return "";
  const t = api.getSceneElements().find((e) => e.id === ref.id) as ExcalidrawTextElement | undefined;
  return t?.originalText ?? t?.text ?? "";
}
