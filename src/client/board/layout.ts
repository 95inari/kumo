/**
 * ボードの自動整列（純粋関数・依存なし）。
 *
 * - layoutGraph: 有向グラフを左→右（LR）／上→下（TB）の階層レイアウトに並べる
 *   1. DFS で閉路を切る（逆辺を反転）
 *   2. 最長パスで層を決める（入次数0のノードは後続の直前の層まで寄せる）
 *   3. 長い辺にダミーノードを入れて重心法で交差を減らす
 *   4. 層内の位置は「隣接ノードの平均」へ寄せつつ、順序と間隔を保って配置（PAV）
 *   5. 連結成分ごとに積み、つながっていないノードは下に横一列（折り返しあり）
 * - computeEdgeBends: 矢印がほかのノードを貫通しないよう tldraw の bend 値を計算する
 *
 * tldraw / DOM に依存しないので Node 単体でテストできる。
 */

export type LayoutDirection = "LR" | "TB";

export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  /** 現在の左上座標（並び順のヒントにだけ使う） */
  x?: number;
  y?: number;
}

export interface LayoutEdge {
  from: string;
  to: string;
  /**
   * 矢印ラベルの幅（px）。左→右では隣り合う層の間隔をこれ＋余白まで広げる
   * （tldraw は横向き矢印のラベル幅を「矢印の長さ − 64px」に制限して折り返すため）
   */
  labelWidth?: number;
}

export interface LayoutOptions {
  direction?: LayoutDirection;
  /** 層と層の間隔（主軸方向） */
  rankGap?: number;
  /** 同じ層のノード間隔（交差軸方向） */
  nodeGap?: number;
  /** 連結成分どうしの間隔 */
  componentGap?: number;
  /** つながっていないノードどうしの間隔 */
  isolatedGap?: number;
  /** つながっていないノードの行をこの幅で折り返す（既定: max(グラフ幅, 900)） */
  maxRowWidth?: number;
  /** 交差削減のスイープ回数 */
  iterations?: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutResult {
  /** 左上座標。結果全体のバウンディングボックスは (0,0) から始まる */
  positions: Map<string, Point>;
  width: number;
  height: number;
  /** 接続ノードの層番号 */
  layers: Map<string, number>;
  /** 閉路を切るために反転した辺の index（入力 edges の index） */
  reversedEdges: Set<number>;
  /** どの辺にも属さないノード（下段に並べたもの） */
  isolated: string[];
}

interface Item {
  id: string;
  main: number; // 主軸方向のサイズ
  cross: number; // 交差軸方向のサイズ
  hintMain: number;
  hintCross: number;
  dummy: boolean;
}

const byHint = (a: Item, b: Item) => a.hintMain - b.hintMain || a.hintCross - b.hintCross || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byCrossHint = (a: Item, b: Item) => a.hintCross - b.hintCross || a.hintMain - b.hintMain || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 有向グラフを階層レイアウトする */
export function layoutGraph(nodes: LayoutNode[], edges: LayoutEdge[], options: LayoutOptions = {}): LayoutResult {
  const dir = options.direction ?? "LR";
  const rankGap = options.rankGap ?? (dir === "LR" ? 110 : 90);
  const nodeGap = options.nodeGap ?? (dir === "LR" ? 50 : 60);
  const componentGap = options.componentGap ?? 90;
  const isolatedGap = options.isolatedGap ?? 40;
  const iterations = Math.max(1, options.iterations ?? 8);

  // ---- 入力の正規化 ----
  const items = new Map<string, Item>();
  const original = new Map<string, LayoutNode>();
  for (const n of nodes) {
    if (items.has(n.id)) continue;
    const w = finite(n.w, 1);
    const h = finite(n.h, 1);
    const x = finite(n.x, 0);
    const y = finite(n.y, 0);
    original.set(n.id, n);
    items.set(n.id, {
      id: n.id,
      main: dir === "LR" ? w : h,
      cross: dir === "LR" ? h : w,
      hintMain: dir === "LR" ? x + w / 2 : y + h / 2,
      hintCross: dir === "LR" ? y + h / 2 : x + w / 2,
      dummy: false,
    });
  }
  const validEdges: ValidEdge[] = [];
  edges.forEach((e, i) => {
    if (e.from === e.to) return;
    if (!items.has(e.from) || !items.has(e.to)) return;
    validEdges.push({ i, from: e.from, to: e.to, labelWidth: dir === "LR" ? finite(e.labelWidth, 0) : 0 });
  });

  // ---- 連結成分（無向） ----
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = a;
    while (parent.get(c) !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  for (const e of validEdges) {
    if (!parent.has(e.from)) parent.set(e.from, e.from);
    if (!parent.has(e.to)) parent.set(e.to, e.to);
    const a = find(e.from);
    const b = find(e.to);
    if (a !== b) parent.set(a, b);
  }
  const compMap = new Map<string, Item[]>();
  for (const id of parent.keys()) {
    const r = find(id);
    if (!compMap.has(r)) compMap.set(r, []);
    compMap.get(r)!.push(items.get(id)!);
  }
  const components = [...compMap.values()];
  // 元の位置で成分の順番を決める（上→下／左→右を保つ）
  components.sort((a, b) => {
    const ca = Math.min(...a.map((n) => n.hintCross));
    const cb = Math.min(...b.map((n) => n.hintCross));
    return ca - cb || Math.min(...a.map((n) => n.hintMain)) - Math.min(...b.map((n) => n.hintMain));
  });

  const reversedEdges = new Set<number>();
  const layersOut = new Map<string, number>();
  // 主軸座標（左上）と交差軸座標（左上）
  const mainPos = new Map<string, number>();
  const crossPos = new Map<string, number>();

  let crossCursor = 0;
  let graphMainSize = 0;
  for (const comp of components) {
    const compIds = new Set(comp.map((n) => n.id));
    const compEdges = validEdges.filter((e) => compIds.has(e.from));
    const res = layoutComponent(comp, compEdges, { rankGap, nodeGap, iterations });
    for (const i of res.reversed) reversedEdges.add(i);
    for (const [id, l] of res.layer) layersOut.set(id, l);
    for (const n of comp) {
      mainPos.set(n.id, res.main.get(n.id)!);
      crossPos.set(n.id, res.cross.get(n.id)! - res.crossMin + crossCursor);
    }
    crossCursor += res.crossMax - res.crossMin + componentGap;
    graphMainSize = Math.max(graphMainSize, res.mainSize);
  }
  const graphCrossSize = components.length ? crossCursor - componentGap : 0;

  // ---- 座標 (x, y) に変換 ----
  const positions = new Map<string, Point>();
  for (const id of mainPos.keys()) {
    const m = mainPos.get(id)!;
    const c = crossPos.get(id)!;
    positions.set(id, dir === "LR" ? { x: m, y: c } : { x: c, y: m });
  }
  let graphW = dir === "LR" ? graphMainSize : graphCrossSize;
  let graphH = dir === "LR" ? graphCrossSize : graphMainSize;

  // ---- つながっていないノード: 下に横一列（折り返し） ----
  const isolatedItems = [...items.values()].filter((n) => !parent.has(n.id));
  isolatedItems.sort((a, b) => {
    const oa = original.get(a.id)!;
    const ob = original.get(b.id)!;
    return finite(oa.y, 0) - finite(ob.y, 0) || finite(oa.x, 0) - finite(ob.x, 0) || (a.id < b.id ? -1 : 1);
  });
  const isolated = isolatedItems.map((n) => n.id);
  if (isolatedItems.length) {
    const maxRowWidth = options.maxRowWidth ?? Math.max(graphW, 900);
    let x = 0;
    let y = positions.size ? graphH + componentGap : 0;
    let rowH = 0;
    let maxX = 0;
    for (const it of isolatedItems) {
      const n = original.get(it.id)!;
      const w = finite(n.w, 1);
      const h = finite(n.h, 1);
      if (x > 0 && x + w > maxRowWidth) {
        x = 0;
        y += rowH + isolatedGap;
        rowH = 0;
      }
      positions.set(it.id, { x, y });
      maxX = Math.max(maxX, x + w);
      x += w + isolatedGap;
      rowH = Math.max(rowH, h);
    }
    graphW = Math.max(graphW, maxX);
    graphH = y + rowH;
  }

  // ---- 全体を (0,0) 起点に正規化 ----
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [id, p] of positions) {
    const n = original.get(id)!;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + finite(n.w, 1));
    maxY = Math.max(maxY, p.y + finite(n.h, 1));
  }
  if (!positions.size) {
    minX = minY = maxX = maxY = 0;
  }
  for (const p of positions.values()) {
    p.x = round(p.x - minX);
    p.y = round(p.y - minY);
  }
  return {
    positions,
    width: round(maxX - minX),
    height: round(maxY - minY),
    layers: layersOut,
    reversedEdges,
    isolated,
  };
}

interface ValidEdge {
  i: number;
  from: string;
  to: string;
  labelWidth: number;
}

/** ラベル付きの矢印の両側に必要な余白（tldraw の 64px ＋ 矢じりのぶん） */
const LABEL_GAP_MARGIN = 84;

interface ComponentResult {
  main: Map<string, number>;
  cross: Map<string, number>;
  layer: Map<string, number>;
  reversed: number[];
  crossMin: number;
  crossMax: number;
  mainSize: number;
}

function layoutComponent(comp: Item[], compEdges: ValidEdge[], opts: { rankGap: number; nodeGap: number; iterations: number }): ComponentResult {
  const ids = comp.map((n) => n.id);
  const item = new Map(comp.map((n) => [n.id, n]));

  // ---- 1. 閉路を切る（DFS の逆辺を反転） ----
  const out = new Map<string, { to: string; i: number }[]>();
  const indeg = new Map<string, number>();
  for (const id of ids) {
    out.set(id, []);
    indeg.set(id, 0);
  }
  for (const e of compEdges) {
    out.get(e.from)!.push({ to: e.to, i: e.i });
    indeg.set(e.to, indeg.get(e.to)! + 1);
  }
  for (const list of out.values()) list.sort((a, b) => byCrossHint(item.get(a.to)!, item.get(b.to)!));
  const starts = [...comp].sort((a, b) => {
    const da = indeg.get(a.id) === 0 ? 0 : 1;
    const db = indeg.get(b.id) === 0 ? 0 : 1;
    return da - db || byHint(a, b);
  });
  const state = new Map<string, number>(); // 0: 未訪問, 1: スタック上, 2: 完了
  const reversed = new Set<number>();
  for (const s of starts) {
    if (state.get(s.id)) continue;
    // 反復 DFS
    const stack: { id: string; k: number }[] = [{ id: s.id, k: 0 }];
    state.set(s.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const list = out.get(top.id)!;
      if (top.k >= list.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const { to, i } = list[top.k++];
      const st = state.get(to) ?? 0;
      if (st === 1) reversed.add(i);
      else if (st === 0) {
        state.set(to, 1);
        stack.push({ id: to, k: 0 });
      }
    }
  }
  const dag: { from: string; to: string }[] = compEdges.map((e) => (reversed.has(e.i) ? { from: e.to, to: e.from } : { from: e.from, to: e.to }));

  // ---- 2. 最長パスで層を決める ----
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of ids) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const e of dag) {
    succs.get(e.from)!.push(e.to);
    preds.get(e.to)!.push(e.from);
  }
  const remaining = new Map(ids.map((id) => [id, preds.get(id)!.length]));
  const queue = [...comp].filter((n) => remaining.get(n.id) === 0).sort(byHint).map((n) => n.id);
  const topo: string[] = [];
  const layer = new Map<string, number>();
  for (let qi = 0; qi < queue.length; qi++) {
    const id = queue[qi];
    topo.push(id);
    const l = layer.get(id) ?? 0;
    layer.set(id, l);
    for (const s of succs.get(id)!) {
      layer.set(s, Math.max(layer.get(s) ?? 0, l + 1));
      remaining.set(s, remaining.get(s)! - 1);
      if (remaining.get(s) === 0) queue.push(s);
    }
  }
  // 念のため（DAG なので通常は起きない）
  for (const id of ids) if (!layer.has(id)) layer.set(id, 0);
  // 入次数0のノードは後続の直前の層へ寄せる
  for (const id of ids) {
    if (preds.get(id)!.length || !succs.get(id)!.length) continue;
    const minSucc = Math.min(...succs.get(id)!.map((s) => layer.get(s)!));
    layer.set(id, Math.max(layer.get(id)!, minSucc - 1));
  }
  const minLayer = Math.min(...ids.map((id) => layer.get(id)!));
  for (const id of ids) layer.set(id, layer.get(id)! - minLayer);
  const maxLayer = Math.max(...ids.map((id) => layer.get(id)!));

  // ---- 3. 交差削減（ダミーノード入りの重心法） ----
  const all = new Map<string, Item>(item);
  const oLayer = new Map(layer);
  const oPreds = new Map<string, string[]>();
  const oSuccs = new Map<string, string[]>();
  for (const id of ids) {
    oPreds.set(id, []);
    oSuccs.set(id, []);
  }
  let dummyCount = 0;
  for (const e of dag) {
    const lf = layer.get(e.from)!;
    const lt = layer.get(e.to)!;
    if (lt - lf <= 1) {
      oSuccs.get(e.from)!.push(e.to);
      oPreds.get(e.to)!.push(e.from);
      continue;
    }
    const a = item.get(e.from)!;
    const b = item.get(e.to)!;
    let prev = e.from;
    for (let l = lf + 1; l < lt; l++) {
      const t = (l - lf) / (lt - lf);
      const id = `\u0000dummy${dummyCount++}`;
      all.set(id, {
        id,
        main: 0,
        cross: 0,
        hintMain: a.hintMain + (b.hintMain - a.hintMain) * t,
        hintCross: a.hintCross + (b.hintCross - a.hintCross) * t,
        dummy: true,
      });
      oLayer.set(id, l);
      oPreds.set(id, [prev]);
      oSuccs.set(id, []);
      oSuccs.get(prev)!.push(id);
      prev = id;
    }
    oSuccs.get(prev)!.push(e.to);
    oPreds.get(e.to)!.push(prev);
  }
  let order: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const [id, l] of oLayer) order[l].push(id);
  for (const row of order) row.sort((a, b) => byCrossHint(all.get(a)!, all.get(b)!));

  const posOf = (ord: string[][]) => {
    const pos = new Map<string, number>();
    for (const row of ord) row.forEach((id, k) => pos.set(id, (k + 0.5) / row.length));
    return pos;
  };
  const crossings = (ord: string[][]) => {
    const idx = new Map<string, number>();
    for (const row of ord) row.forEach((id, k) => idx.set(id, k));
    let count = 0;
    for (let l = 0; l < ord.length - 1; l++) {
      const pairs: [number, number][] = [];
      for (const id of ord[l]) for (const s of oSuccs.get(id)!) pairs.push([idx.get(id)!, idx.get(s)!]);
      for (let a = 0; a < pairs.length; a++)
        for (let b = a + 1; b < pairs.length; b++) {
          const [a1, a2] = pairs[a];
          const [b1, b2] = pairs[b];
          if ((a1 - b1) * (a2 - b2) < 0) count++;
        }
    }
    return count;
  };
  let best = order.map((r) => [...r]);
  let bestCross = crossings(order);
  for (let it = 0; it < opts.iterations && bestCross > 0; it++) {
    const down = it % 2 === 0;
    const range = down ? rangeInclusive(1, maxLayer) : rangeInclusive(maxLayer - 1, 0);
    for (const l of range) {
      const pos = posOf(order);
      const key = new Map<string, number>();
      for (const id of order[l]) {
        const nb = down ? oPreds.get(id)! : oSuccs.get(id)!;
        key.set(id, nb.length ? nb.reduce((s, n) => s + pos.get(n)!, 0) / nb.length : pos.get(id)!);
      }
      order[l] = [...order[l]].sort((a, b) => key.get(a)! - key.get(b)! || pos.get(a)! - pos.get(b)!);
    }
    const c = crossings(order);
    if (c < bestCross) {
      bestCross = c;
      best = order.map((r) => [...r]);
    }
  }
  order = best;
  const rows: string[][] = order.map((row) => row.filter((id) => !all.get(id)!.dummy));

  // ---- 4. 座標 ----
  // 主軸: 層ごとに最大サイズの列を作り、ノードは列の中央にそろえる
  const layerSize = rows.map((row) => Math.max(0, ...row.map((id) => item.get(id)!.main)));
  // 隣り合う層の間隔: 既定は rankGap、ラベル付きの矢印があればラベルが折り返さない幅まで広げる
  const gapAfter: number[] = rows.map(() => opts.rankGap);
  for (const e of compEdges) {
    if (!e.labelWidth) continue;
    const a = layer.get(e.from)!;
    const b = layer.get(e.to)!;
    if (Math.abs(a - b) !== 1) continue;
    const lo = Math.min(a, b);
    gapAfter[lo] = Math.max(gapAfter[lo], e.labelWidth + LABEL_GAP_MARGIN);
  }
  const layerStart: number[] = [];
  let acc = 0;
  for (let l = 0; l < rows.length; l++) {
    layerStart.push(acc);
    acc += layerSize[l] + (l < rows.length - 1 ? gapAfter[l] : 0);
  }
  const main = new Map<string, number>();
  for (let l = 0; l < rows.length; l++)
    for (const id of rows[l]) main.set(id, layerStart[l] + (layerSize[l] - item.get(id)!.main) / 2);

  // 交差軸: 中心座標。隣接ノードの平均へ寄せる → 順序と間隔を保って配置
  const center = new Map<string, number>();
  for (const row of rows) {
    const sizes = row.map((id) => item.get(id)!.cross);
    const placed = placeRow(sizes.map(() => 0), sizes, opts.nodeGap);
    row.forEach((id, k) => center.set(id, placed[k]));
  }
  const realPreds = new Map<string, string[]>();
  const realSuccs = new Map<string, string[]>();
  for (const id of ids) {
    realPreds.set(id, preds.get(id)!);
    realSuccs.set(id, succs.get(id)!);
  }
  const rounds = 6;
  for (let r = 0; r < rounds; r++) {
    for (const down of [true, false]) {
      const range = down ? rangeInclusive(1, rows.length - 1) : rangeInclusive(rows.length - 2, 0);
      for (const l of range) {
        const row = rows[l];
        if (!row.length) continue;
        const desired = row.map((id) => {
          const nb = down ? realPreds.get(id)! : realSuccs.get(id)!;
          return nb.length ? nb.reduce((s, n) => s + center.get(n)!, 0) / nb.length : center.get(id)!;
        });
        const placed = placeRow(
          desired,
          row.map((id) => item.get(id)!.cross),
          opts.nodeGap,
        );
        row.forEach((id, k) => center.set(id, placed[k]));
      }
    }
  }
  const cross = new Map<string, number>();
  let crossMin = Infinity;
  let crossMax = -Infinity;
  for (const id of ids) {
    const top = center.get(id)! - item.get(id)!.cross / 2;
    cross.set(id, top);
    crossMin = Math.min(crossMin, top);
    crossMax = Math.max(crossMax, top + item.get(id)!.cross);
  }
  return { main, cross, layer, reversed: [...reversed], crossMin, crossMax, mainSize: acc };
}

/**
 * 1行ぶんのノード中心を決める。
 * 順序を保ち、隣どうしは (size/2 + gap + size/2) 以上離し、
 * desired との二乗誤差が最小になる位置（Pool Adjacent Violators による等調回帰）。
 */
export function placeRow(desired: number[], sizes: number[], gap: number): number[] {
  const n = desired.length;
  if (!n) return [];
  const offs: number[] = [0];
  for (let j = 1; j < n; j++) offs.push(offs[j - 1] + (sizes[j - 1] + sizes[j]) / 2 + gap);
  const blocks: { sum: number; count: number; start: number }[] = [];
  for (let j = 0; j < n; j++) {
    blocks.push({ sum: desired[j] - offs[j], count: 1, start: j });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.count <= b.sum / b.count) break;
      a.sum += b.sum;
      a.count += b.count;
      blocks.pop();
    }
  }
  const out: number[] = new Array(n);
  for (const b of blocks) {
    const m = b.sum / b.count;
    for (let j = b.start; j < b.start + b.count; j++) out[j] = m + offs[j];
  }
  return out;
}

// ---------------------------------------------------------------------------
// 矢印の曲げ（tldraw の arrow.props.bend）
// ---------------------------------------------------------------------------

/**
 * tldraw の弧矢印の中間点。
 * tldraw: middle = med + per(u) * (-bend)、per(x, y) = (y, -x) なので
 * middle = med + bend * (-u.y, u.x)（右向きの矢印で bend > 0 なら下に膨らむ）
 */
export function arcMiddle(a: Point, b: Point, bend: number): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: (a.x + b.x) / 2 - (dy / len) * bend, y: (a.y + b.y) / 2 + (dx / len) * bend };
}

/** 弧を折れ線で近似（中間点を通る 2 次ベジェ） */
export function arcPolyline(a: Point, b: Point, bend: number, segments = 24): Point[] {
  if (Math.abs(bend) < 0.5) return [a, b];
  const m = arcMiddle(a, b, bend);
  const cx = 2 * m.x - (a.x + b.x) / 2;
  const cy = 2 * m.y - (a.y + b.y) / 2;
  const pts: Point[] = [];
  for (let k = 0; k <= segments; k++) {
    const t = k / segments;
    const u = 1 - t;
    pts.push({ x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y });
  }
  return pts;
}

export function segmentIntersectsRect(p: Point, q: Point, r: Rect): boolean {
  const minX = r.x;
  const maxX = r.x + r.w;
  const minY = r.y;
  const maxY = r.y + r.h;
  // Liang–Barsky
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const clip = (pp: number, qq: number) => {
    if (pp === 0) return qq >= 0;
    const t = qq / pp;
    if (pp < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, p.x - minX) && clip(dx, maxX - p.x) && clip(-dy, p.y - minY) && clip(dy, maxY - p.y) && t0 <= t1;
}

function polylineHits(pts: Point[], obstacles: Rect[]): number {
  let hits = 0;
  for (const r of obstacles) {
    for (let k = 0; k < pts.length - 1; k++) {
      if (segmentIntersectsRect(pts[k], pts[k + 1], r)) {
        hits++;
        break;
      }
    }
  }
  return hits;
}

function inside(p: Point, r: Rect) {
  return p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
}

/** 両端のノードの内側に隠れる部分を落とす（tldraw も矢印をノードの輪郭で切る） */
function clipEnds(pts: Point[], ra: Rect, rb: Rect): Point[] {
  let s = 0;
  let e = pts.length - 1;
  while (s < e && inside(pts[s + 1], ra)) s++;
  while (e > s && inside(pts[e - 1], rb)) e--;
  return pts.slice(s, e + 1);
}

/**
 * 線分の交点（交わらなければ null）。
 * 半開区間の符号判定なので、折れ線の頂点ちょうどで交わっても1回だけ数える。
 */
function segmentsCross(p1: Point, p2: Point, p3: Point, p4: Point): Point | null {
  const d = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  if (d1 > 0 === d2 > 0 || d3 > 0 === d4 > 0) return null;
  const t = d1 / (d1 - d2 || 1);
  return { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
}

function bboxOf(pts: Point[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function rectsOverlap(a: Rect, b: Rect) {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** 2本の折れ線の交差数。ignore の矩形（両端のノード）の内側での交差は見えないので数えない */
function polylineCrossings(a: Point[], b: Point[], ignore: Rect[]): number {
  if (a.length < 2 || b.length < 2 || !rectsOverlap(bboxOf(a), bboxOf(b))) return 0;
  let n = 0;
  for (let i = 0; i < a.length - 1; i++)
    for (let j = 0; j < b.length - 1; j++) {
      const p = segmentsCross(a[i], a[i + 1], b[j], b[j + 1]);
      if (p && !ignore.some((r) => inside(p, r))) n++;
    }
  return n;
}

export interface BendOptions {
  /** 障害物とみなす余白 */
  margin?: number;
  /** 往復（A→B と B→A）の矢印を離すための曲げ */
  pairBend?: number;
  /** 回避のために試す曲げ量 */
  candidates?: number[];
  /** ラベルのある辺（ラベル付近を避ける）。省略時はすべてラベルありとみなす */
  labeled?: boolean[];
}

const LABEL_BOX = { w: 76, h: 28 };

/**
 * 各辺の bend を返す（index は edges と同じ）。
 * - まっすぐ引いてほかのノードに当たらなければ 0（交差だけなら曲げない）
 * - 往復の矢印は pairBend で左右に分ける
 * - ノードに当たる場合は ±candidates を試し、
 *   「ノードに当たる数 ≫ ほかの矢印との交差 > ほかのラベルへの接近 > 曲げの大きさ」の順で一番よいものを選ぶ
 */
export function computeEdgeBends(rects: Map<string, Rect>, edges: LayoutEdge[], options: BendOptions = {}): number[] {
  const margin = options.margin ?? 14;
  const pairBend = options.pairBend ?? 30;
  const candidates = options.candidates ?? [40, 70, 100, 140, 190, 250, 320, 400];
  const key = (a: string, b: string) => `${a}\u0000${b}`;
  const present = new Set(edges.map((e) => key(e.from, e.to)));
  const inflated = new Map<string, Rect>();
  for (const [id, r] of rects) inflated.set(id, { x: r.x - margin, y: r.y - margin, w: r.w + margin * 2, h: r.h + margin * 2 });
  const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

  const valid = edges.map((e) => {
    const ra = rects.get(e.from);
    const rb = rects.get(e.to);
    if (!ra || !rb || e.from === e.to) return false;
    const a = center(ra);
    const b = center(rb);
    return Math.hypot(b.x - a.x, b.y - a.y) >= 1;
  });
  const bends = edges.map((e, i) => (valid[i] && present.has(key(e.to, e.from)) ? pairBend : 0));
  const pathFor = (i: number, bend: number) => {
    const ra = rects.get(edges[i].from)!;
    const rb = rects.get(edges[i].to)!;
    return clipEnds(arcPolyline(center(ra), center(rb), bend, 16), ra, rb);
  };
  const labelBoxFor = (i: number, bend: number): Rect => {
    const m = arcMiddle(center(rects.get(edges[i].from)!), center(rects.get(edges[i].to)!), bend);
    return { x: m.x - LABEL_BOX.w / 2, y: m.y - LABEL_BOX.h / 2, w: LABEL_BOX.w, h: LABEL_BOX.h };
  };
  const paths = edges.map((_, i) => (valid[i] ? pathFor(i, bends[i]) : []));

  for (let i = 0; i < edges.length; i++) {
    if (!valid[i]) continue;
    const e = edges[i];
    const a = center(rects.get(e.from)!);
    const b = center(rects.get(e.to)!);
    const obstacles: Rect[] = [];
    for (const [id, r] of inflated) if (id !== e.from && id !== e.to) obstacles.push(r);
    const base = bends[i];
    if (polylineHits(arcPolyline(a, b, base), obstacles) === 0) continue;

    let best = { cost: Infinity, bend: base };
    // 往復の片割れは base と同じ側へだけ曲げる（もう片方の矢印と重ならない）
    const signs = base ? [Math.sign(base)] : [1, -1];
    for (const k of candidates) {
      for (const sign of signs) {
        const bend = sign * (k + Math.abs(base));
        const full = arcPolyline(a, b, bend, 16);
        const hits = polylineHits(full, obstacles);
        const clipped = pathFor(i, bend);
        const own = (options.labeled?.[i] ?? true) ? labelBoxFor(i, bend) : null;
        let crossings = 0;
        let labelConflicts = 0;
        for (let j = 0; j < edges.length; j++) {
          if (j === i || !valid[j]) continue;
          const ends = [rects.get(e.from)!, rects.get(e.to)!, rects.get(edges[j].from)!, rects.get(edges[j].to)!];
          crossings += polylineCrossings(clipped, paths[j], ends);
          const other = (options.labeled?.[j] ?? true) ? labelBoxFor(j, bends[j]) : null;
          // この矢印がほかのラベルを横切る／自分のラベルがほかの矢印やラベルに重なる
          if (other && polylineHits(clipped, [other])) labelConflicts++;
          if (own && polylineHits(paths[j], [own])) labelConflicts++;
          if (own && other && rectsOverlap(own, other)) labelConflicts++;
        }
        const cost = hits * 1000 + crossings * 40 + labelConflicts * 25 + Math.abs(bend) * 0.25;
        if (cost < best.cost) best = { cost, bend };
      }
    }
    bends[i] = best.bend;
    paths[i] = pathFor(i, best.bend);
  }
  return bends;
}

function rangeInclusive(from: number, to: number): number[] {
  const out: number[] = [];
  if (from <= to) for (let i = from; i <= to; i++) out.push(i);
  else for (let i = from; i >= to; i--) out.push(i);
  return out;
}

function finite(v: number | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function round(v: number) {
  return Math.round(v * 100) / 100;
}
