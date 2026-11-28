/**
 * フロー（分岐図）の自動レイアウト。純粋な計算だけ（Node で単体テストする）。
 *
 * 左→右の階層レイアウト（Sugiyama 風）:
 * 1. 連結成分ごとに分ける（成分は上から下へ積む。つながりのない行は最後にグリッド）
 * 2. 閉路は DFS の後退辺を無視して DAG にする
 * 3. 最長経路で層を決める（根 = 入ってくる矢印のない行）。根は最初の行き先の直前の層へ寄せる
 * 4. 重心法で層内の並びを入れ替えて交差を減らす（一番交差の少ない並びを採用）
 * 5. 縦位置は「つながっている行の平均」へ寄せつつ、順序と間隔を保つ（等調回帰 / PAVA）
 */

export interface Point {
  x: number;
  y: number;
}
export interface FlowEdgeIn {
  source: string;
  target: string;
}
export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
  /** 連結成分どうしの間隔 */
  componentGap?: number;
  /** つながりのない行のグリッドの列数 */
  gridColumns?: number;
}

export const DEFAULT_LAYOUT: LayoutOptions = { nodeWidth: 220, nodeHeight: 72, gapX: 90, gapY: 28, componentGap: 64 };

/** 同じ向きの重複・自己ループ・存在しない行への辺を除く */
export function normalizeEdges(nodeIds: string[], edges: FlowEdgeIn[]): FlowEdgeIn[] {
  const known = new Set(nodeIds);
  const seen = new Set<string>();
  const out: FlowEdgeIn[] = [];
  for (const e of edges) {
    if (e.source === e.target || !known.has(e.source) || !known.has(e.target)) continue;
    const k = `${e.source}\u0000${e.target}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/** 弱連結成分（行の並び順を保つ） */
export function components(nodeIds: string[], edges: FlowEdgeIn[]): string[][] {
  const parent = new Map(nodeIds.map((id) => [id, id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (parent.get(c) !== r) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  for (const e of edges) {
    const a = find(e.source);
    const b = find(e.target);
    if (a !== b) parent.set(b, a);
  }
  const groups = new Map<string, string[]>();
  for (const id of nodeIds) {
    const r = find(id);
    const g = groups.get(r);
    if (g) g.push(id);
    else groups.set(r, [id]);
  }
  return [...groups.values()];
}

/**
 * 層を決める。戻り値: 層番号・DAG にしたときの辺（後退辺を除いたもの）
 * order: 行の並び（根の優先順）
 */
export function assignLayers(nodeIds: string[], edges: FlowEdgeIn[]): { layer: Map<string, number>; forward: FlowEdgeIn[]; back: FlowEdgeIn[] } {
  const out = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const id of nodeIds) {
    out.set(id, []);
    indeg.set(id, 0);
  }
  for (const e of edges) {
    out.get(e.source)!.push(e.target);
    indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  }
  // DFS（根 → 残り の順）で後退辺を見つける
  const state = new Map<string, 0 | 1 | 2>(); // 0=未訪問 1=スタック中 2=完了
  const backKeys = new Set<string>();
  const starts = [...nodeIds.filter((id) => indeg.get(id) === 0), ...nodeIds.filter((id) => indeg.get(id) !== 0)];
  for (const s of starts) {
    if (state.get(s)) continue;
    // 反復版 DFS
    const stack: { id: string; i: number }[] = [{ id: s, i: 0 }];
    state.set(s, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const succ = out.get(top.id)!;
      if (top.i < succ.length) {
        const t = succ[top.i++];
        const st = state.get(t) ?? 0;
        if (st === 1) backKeys.add(`${top.id}\u0000${t}`);
        else if (st === 0) {
          state.set(t, 1);
          stack.push({ id: t, i: 0 });
        }
      } else {
        state.set(top.id, 2);
        stack.pop();
      }
    }
  }
  const forward = edges.filter((e) => !backKeys.has(`${e.source}\u0000${e.target}`));
  const back = edges.filter((e) => backKeys.has(`${e.source}\u0000${e.target}`));

  // 最長経路（Kahn のトポロジカル順）
  const fOut = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  const fIn = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  for (const e of forward) {
    fOut.get(e.source)!.push(e.target);
    fIn.get(e.target)!.push(e.source);
  }
  const deg = new Map(nodeIds.map((id) => [id, fIn.get(id)!.length]));
  const layer = new Map<string, number>();
  const queue = nodeIds.filter((id) => deg.get(id) === 0);
  for (const id of queue) layer.set(id, 0);
  const topo: string[] = [];
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi];
    topo.push(u);
    for (const v of fOut.get(u)!) {
      layer.set(v, Math.max(layer.get(v) ?? 0, (layer.get(u) ?? 0) + 1));
      const d = deg.get(v)! - 1;
      deg.set(v, d);
      if (d === 0) queue.push(v);
    }
  }
  // 根（入ってくる辺がない行）は、行き先の一番手前の層の直前へ寄せる（長い矢印を減らす）
  for (const id of nodeIds) {
    if (fIn.get(id)!.length > 0) continue;
    const succ = fOut.get(id)!;
    if (!succ.length) continue;
    const minNext = Math.min(...succ.map((s) => layer.get(s) ?? 0));
    if (minNext - 1 > (layer.get(id) ?? 0)) layer.set(id, minNext - 1);
  }
  for (const id of nodeIds) if (!layer.has(id)) layer.set(id, 0);
  return { layer, forward, back };
}

/** 隣り合う層の間の辺の交差数 */
export function countCrossings(layers: string[][], edges: FlowEdgeIn[], layerOf: Map<string, number>): number {
  const pos = new Map<string, number>();
  for (const l of layers) l.forEach((id, i) => pos.set(id, i));
  let total = 0;
  for (let li = 0; li < layers.length - 1; li++) {
    const es: [number, number][] = [];
    for (const e of edges) {
      const a = layerOf.get(e.source);
      const b = layerOf.get(e.target);
      if (a === li && b === li + 1) es.push([pos.get(e.source)!, pos.get(e.target)!]);
      else if (b === li && a === li + 1) es.push([pos.get(e.target)!, pos.get(e.source)!]);
    }
    for (let i = 0; i < es.length; i++)
      for (let j = i + 1; j < es.length; j++) {
        const [a1, b1] = es[i];
        const [a2, b2] = es[j];
        if ((a1 - a2) * (b1 - b2) < 0) total++;
      }
  }
  return total;
}

/** 重心法で層内の並びを決める */
export function orderLayers(nodeIds: string[], edges: FlowEdgeIn[], layer: Map<string, number>, iterations = 8): string[][] {
  const maxLayer = Math.max(0, ...nodeIds.map((id) => layer.get(id) ?? 0));
  const preds = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  const succs = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    succs.get(e.source)?.push(e.target);
    preds.get(e.target)?.push(e.source);
  }
  // 初期順: 根から DFS で見つけた順（兄弟が並ぶ）
  const seen = new Set<string>();
  const dfsOrder: string[] = [];
  const visit = (id: string) => {
    const stack = [id];
    while (stack.length) {
      const u = stack.pop()!;
      if (seen.has(u)) continue;
      seen.add(u);
      dfsOrder.push(u);
      const s = succs.get(u)!;
      for (let i = s.length - 1; i >= 0; i--) if (!seen.has(s[i])) stack.push(s[i]);
    }
  };
  for (const id of nodeIds) if ((preds.get(id)?.length ?? 0) === 0) visit(id);
  for (const id of nodeIds) visit(id);
  const rank = new Map(dfsOrder.map((id, i) => [id, i]));

  let layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of nodeIds) layers[layer.get(id) ?? 0].push(id);
  for (const l of layers) l.sort((a, b) => rank.get(a)! - rank.get(b)!);

  const centered = (ls: string[][]) => {
    const m = new Map<string, number>();
    for (const l of ls) l.forEach((id, i) => m.set(id, i - (l.length - 1) / 2));
    return m;
  };
  let best = layers.map((l) => [...l]);
  let bestScore = countCrossings(best, edges, layer);
  for (let it = 0; it < iterations && bestScore > 0; it++) {
    const down = it % 2 === 0;
    const seq = down ? Array.from({ length: maxLayer }, (_, i) => i + 1) : Array.from({ length: maxLayer }, (_, i) => maxLayer - 1 - i);
    for (const li of seq) {
      const pos = centered(layers);
      const keyed = layers[li].map((id, i) => {
        const ns = (down ? preds : succs).get(id)!;
        const key = ns.length ? ns.reduce((s, n) => s + (pos.get(n) ?? 0), 0) / ns.length : pos.get(id)!;
        return { id, key, i };
      });
      keyed.sort((a, b) => a.key - b.key || a.i - b.i);
      layers[li] = keyed.map((k) => k.id);
    }
    const score = countCrossings(layers, edges, layer);
    if (score < bestScore) {
      bestScore = score;
      best = layers.map((l) => [...l]);
    }
  }
  layers = best;
  return layers;
}

/**
 * 順序制約つきで目標位置に一番近い配置（y[i] >= y[i-1] + step）。
 * z = y - i*step と置くと単調増加への等調回帰になるので PAVA で解く。
 */
export function placeInOrder(desired: number[], step: number): number[] {
  const n = desired.length;
  if (!n) return [];
  const target = desired.map((d, i) => d - i * step);
  // ブロック: [合計, 個数]
  const sums: number[] = [];
  const counts: number[] = [];
  for (const t of target) {
    sums.push(t);
    counts.push(1);
    while (sums.length > 1 && sums[sums.length - 2] / counts[counts.length - 2] > sums[sums.length - 1] / counts[counts.length - 1]) {
      const s = sums.pop()!;
      const c = counts.pop()!;
      sums[sums.length - 1] += s;
      counts[counts.length - 1] += c;
    }
  }
  const z: number[] = [];
  for (let b = 0; b < sums.length; b++) for (let k = 0; k < counts[b]; k++) z.push(sums[b] / counts[b]);
  return z.map((v, i) => v + i * step);
}

/** 1つの連結成分を配置（左上が 0,0） */
function layoutComponent(ids: string[], edges: FlowEdgeIn[], o: LayoutOptions): { pos: Map<string, Point>; width: number; height: number } {
  const { layer, forward } = assignLayers(ids, edges);
  const layers = orderLayers(ids, forward, layer);
  const stepY = o.nodeHeight + o.gapY;
  const preds = new Map<string, string[]>(ids.map((id) => [id, []]));
  const succs = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of forward) {
    succs.get(e.source)!.push(e.target);
    preds.get(e.target)!.push(e.source);
  }
  const y = new Map<string, number>();
  for (const l of layers) l.forEach((id, i) => y.set(id, (i - (l.length - 1) / 2) * stepY));
  // 隣の層の平均へ寄せる（下り・上りを交互に）
  for (let pass = 0; pass < 4; pass++) {
    const down = pass % 2 === 0;
    const seq = down ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const li of seq) {
      const l = layers[li];
      const desired = l.map((id) => {
        const ns = (down ? preds : succs).get(id)!;
        const own = y.get(id)!;
        if (!ns.length) return own;
        const avg = ns.reduce((s, n) => s + y.get(n)!, 0) / ns.length;
        return (avg * 2 + own) / 3;
      });
      placeInOrder(desired, stepY).forEach((v, i) => y.set(l[i], v));
    }
  }
  const minY = Math.min(...ids.map((id) => y.get(id)!));
  const maxY = Math.max(...ids.map((id) => y.get(id)!));
  const pos = new Map<string, Point>();
  for (const id of ids) pos.set(id, { x: (layer.get(id) ?? 0) * (o.nodeWidth + o.gapX), y: Math.round(y.get(id)! - minY) });
  return { pos, width: layers.length * (o.nodeWidth + o.gapX) - o.gapX, height: maxY - minY + o.nodeHeight };
}

/** 全体のレイアウト（行ID → 左上座標） */
export function layoutFlow(nodeIds: string[], rawEdges: FlowEdgeIn[], opts: Partial<LayoutOptions> = {}): Record<string, Point> {
  const o: LayoutOptions = { ...DEFAULT_LAYOUT, ...opts };
  const gap = o.componentGap ?? 64;
  const edges = normalizeEdges(nodeIds, rawEdges);
  const comps = components(nodeIds, edges);
  const out: Record<string, Point> = {};
  let top = 0;
  let maxWidth = 0;
  const singles: string[] = [];
  for (const comp of comps) {
    if (comp.length === 1) {
      singles.push(comp[0]);
      continue;
    }
    const set = new Set(comp);
    const r = layoutComponent(
      comp,
      edges.filter((e) => set.has(e.source)),
      o,
    );
    for (const [id, p] of r.pos) out[id] = { x: p.x, y: p.y + top };
    top += r.height + gap;
    maxWidth = Math.max(maxWidth, r.width);
  }
  if (singles.length) {
    const cols = Math.max(1, o.gridColumns ?? Math.max(3, Math.min(6, Math.round((maxWidth + o.gapX) / (o.nodeWidth + o.gapX)) || 4)));
    singles.forEach((id, i) => {
      out[id] = { x: (i % cols) * (o.nodeWidth + o.gapX / 2), y: top + Math.floor(i / cols) * (o.nodeHeight + o.gapY) };
    });
  }
  return out;
}

// ---------- 描画用の小さな計算 ----------
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOf(rects: { x: number; y: number; w: number; h: number }[]): Bounds | null {
  if (!rects.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { minX, minY, maxX, maxY };
}

/** 全体が収まる表示（拡大率は min〜max に収める） */
export function fitTransform(b: Bounds, viewW: number, viewH: number, pad = 40, min = 0.2, max = 1.2): { x: number; y: number; k: number } {
  const w = Math.max(1, b.maxX - b.minX);
  const h = Math.max(1, b.maxY - b.minY);
  const k = Math.min(max, Math.max(min, Math.min((viewW - pad * 2) / w, (viewH - pad * 2) / h)));
  return { k, x: (viewW - w * k) / 2 - b.minX * k, y: (viewH - h * k) / 2 - b.minY * k };
}

/** 画面上の点を中心に拡大縮小したときの新しい平行移動 */
export function zoomAt(t: { x: number; y: number; k: number }, px: number, py: number, nextK: number): { x: number; y: number; k: number } {
  const wx = (px - t.x) / t.k;
  const wy = (py - t.y) / t.k;
  return { k: nextK, x: px - wx * nextK, y: py - wy * nextK };
}

/** 矢印のベジェ曲線（右端 → 左端）。後ろ向きの矢印は上へ弧を描く */
export function edgeGeometry(sx: number, sy: number, tx: number, ty: number): { d: string; mid: Point } {
  let c1: Point;
  let c2: Point;
  if (tx >= sx + 24) {
    const dx = Math.max(36, (tx - sx) * 0.5);
    c1 = { x: sx + dx, y: sy };
    c2 = { x: tx - dx, y: ty };
  } else {
    const dx = 70 + Math.min(120, (sx - tx) * 0.12);
    const lift = 70 + Math.min(160, Math.abs(sx - tx) * 0.12) + Math.abs(sy - ty) * 0.1;
    const up = Math.min(sy, ty) - lift;
    c1 = { x: sx + dx, y: up };
    c2 = { x: tx - dx, y: up };
  }
  const mid = { x: (sx + 3 * c1.x + 3 * c2.x + tx) / 8, y: (sy + 3 * c1.y + 3 * c2.y + ty) / 8 };
  const r = (n: number) => Math.round(n * 10) / 10;
  return { d: `M ${r(sx)} ${r(sy)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(tx)} ${r(ty)}`, mid };
}
