import { generateNKeysBetween } from "fractional-indexing";
import { NODE_KIND_BY_ID, isNodeKindId, type BoardElement, type BoardFile } from "../../shared/board";

/**
 * 以前の tldraw のボード（Durable Object の SQLite に JSON で保存されたレコード）を Excalidraw の要素に変換する。
 * tldraw のライブラリは使わず、保存されている JSON だけを読む。ブラウザ側で restoreElements を通して最終的に整える。
 */

interface TLRecord {
  id: string;
  typeName: string;
  type?: string;
  x?: number;
  y?: number;
  rotation?: number;
  parentId?: string;
  index?: string;
  name?: string;
  props?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  fromId?: string;
  toId?: string;
}

const COLORS: Record<string, { stroke: string; light: string; solid: string }> = {
  black: { stroke: "#1e1e1e", light: "#e9ecef", solid: "#343a40" },
  grey: { stroke: "#868e96", light: "#f1f3f5", solid: "#ced4da" },
  "light-violet": { stroke: "#9775fa", light: "#f3f0ff", solid: "#e5dbff" },
  violet: { stroke: "#6741d9", light: "#e5dbff", solid: "#d0bfff" },
  blue: { stroke: "#1971c2", light: "#d0ebff", solid: "#a5d8ff" },
  "light-blue": { stroke: "#4dabf7", light: "#e7f5ff", solid: "#d0ebff" },
  yellow: { stroke: "#f08c00", light: "#fff9db", solid: "#ffec99" },
  orange: { stroke: "#e8590c", light: "#fff4e6", solid: "#ffd8a8" },
  green: { stroke: "#2f9e44", light: "#ebfbee", solid: "#b2f2bb" },
  "light-green": { stroke: "#40c057", light: "#ebfbee", solid: "#d3f9d8" },
  "light-red": { stroke: "#ff8787", light: "#fff5f5", solid: "#ffe3e3" },
  red: { stroke: "#e03131", light: "#fff5f5", solid: "#ffc9c9" },
  white: { stroke: "#ffffff", light: "#ffffff", solid: "#ffffff" },
};
const color = (c: unknown) => COLORS[String(c)] ?? COLORS.black;
const FONT_SIZE: Record<string, number> = { s: 16, m: 20, l: 28, xl: 36 };
const STROKE: Record<string, number> = { s: 1, m: 2, l: 3, xl: 4 };
const NUNITO = 6;

const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const rand = () => Math.floor(Math.random() * 2 ** 31);
const cleanId = (id: string) => id.replace(/^(shape|asset|page|binding):/, "");

/** tldraw の richText（TipTap の JSON）を改行区切りの文字列に */
export function richTextToPlain(rt: unknown): string {
  const lines: string[] = [];
  const inline = (n: unknown): string => {
    if (!n || typeof n !== "object") return "";
    const o = n as { type?: string; text?: string; content?: unknown[] };
    if (o.type === "text") return o.text ?? "";
    if (o.type === "hardBreak") return "\n";
    return (o.content ?? []).map(inline).join("");
  };
  const block = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    const o = n as { type?: string; content?: unknown[] };
    if (o.type === "doc" || o.type === "bulletList" || o.type === "orderedList" || o.type === "listItem") (o.content ?? []).forEach(block);
    else lines.push(inline(o));
  };
  if (typeof rt === "string") return rt;
  block(rt);
  return lines.join("\n").replace(/\n+$/, "");
}

/** tldraw 4 以降の手書きの点（先頭は Float32、以降は Float16 の差分、リトルエンディアン） */
function decodePoints(b64: unknown): { x: number; y: number }[] {
  if (typeof b64 !== "string" || b64.length < 16) return [];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const dv = new DataView(bytes.buffer);
  const f16 = (o: number) => {
    const b = dv.getUint16(o, true);
    const s = b >> 15 ? -1 : 1;
    const e = (b >> 10) & 31;
    const f = b & 1023;
    if (e === 0) return s * f * 2 ** -24;
    if (e === 31) return 0;
    return s * (1 + f / 1024) * 2 ** (e - 15);
  };
  let x = dv.getFloat32(0, true);
  let y = dv.getFloat32(4, true);
  const out = [{ x, y }];
  for (let o = 12; o + 6 <= bytes.length; o += 6) {
    x += f16(o);
    y += f16(o + 2);
    out.push({ x, y });
  }
  return out;
}

function base(id: string, type: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): BoardElement {
  return {
    id,
    type,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: null,
    seed: rand(),
    version: 1,
    versionNonce: rand(),
    isDeleted: false,
    boundElements: null,
    updated: Date.now(),
    link: null,
    locked: false,
    ...extra,
  };
}

function textElement(id: string, text: string, x: number, y: number, opts: { size?: number; color?: string; align?: string; valign?: string; containerId?: string | null; w?: number } = {}): BoardElement {
  const size = opts.size ?? 20;
  const lines = text.split("\n");
  // 幅・高さはおおよそ（ブラウザ側で文字の実寸に合わせ直す）
  const longest = Math.max(1, ...lines.map((l) => [...l].reduce((n, ch) => n + (ch.charCodeAt(0) > 0xff ? 1 : 0.6), 0)));
  const w = opts.w ?? Math.max(10, longest * size);
  const h = lines.length * size * 1.25;
  return base(id, "text", x, y, w, h, {
    strokeColor: opts.color ?? "#1e1e1e",
    text,
    originalText: text,
    fontSize: size,
    fontFamily: NUNITO,
    textAlign: opts.align ?? "left",
    verticalAlign: opts.valign ?? "top",
    containerId: opts.containerId ?? null,
    autoResize: true,
    lineHeight: 1.25,
  });
}

export function convertTldrawRecords(records: TLRecord[]): { elements: BoardElement[]; files: BoardFile[] } {
  const byId = new Map(records.map((r) => [r.id, r]));
  const shapes = records.filter((r) => r.typeName === "shape");
  const pages = records.filter((r) => r.typeName === "page").sort((a, b) => String(a.index).localeCompare(String(b.index)));
  if (!shapes.length) return { elements: [], files: [] };

  // 親（ページ／フレーム／グループ）をたどってページ上の絶対座標を出す
  const absCache = new Map<string, { x: number; y: number; page: string }>();
  const abs = (r: TLRecord): { x: number; y: number; page: string } => {
    const hit = absCache.get(r.id);
    if (hit) return hit;
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    let out: { x: number; y: number; page: string };
    if (parent && parent.typeName === "shape") {
      const p = abs(parent);
      out = { x: p.x + num(r.x), y: p.y + num(r.y), page: p.page };
    } else out = { x: num(r.x), y: num(r.y), page: r.parentId ?? "" };
    absCache.set(r.id, out);
    return out;
  };

  // 並び順：ページ順 → 親の中の index 順（深さ優先）
  const childrenOf = new Map<string, TLRecord[]>();
  for (const s of shapes) {
    const k = s.parentId ?? "";
    if (!childrenOf.has(k)) childrenOf.set(k, []);
    childrenOf.get(k)!.push(s);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => String(a.index).localeCompare(String(b.index)));
  const ordered: TLRecord[] = [];
  const visit = (parentId: string) => {
    for (const s of childrenOf.get(parentId) ?? []) {
      ordered.push(s);
      visit(s.id);
    }
  };
  for (const p of pages) visit(p.id);
  for (const s of shapes) if (!ordered.includes(s)) ordered.push(s);

  // 複数ページに図形があるときは横に並べ、ページ名のフレームで囲む
  const pagesWithShapes = pages.filter((p) => ordered.some((s) => abs(s).page === p.id));
  const offset = new Map<string, { dx: number; dy: number }>();
  const pageFrames: BoardElement[] = [];
  if (pagesWithShapes.length > 1) {
    let cursor = 0;
    for (const p of pagesWithShapes) {
      const own = ordered.filter((s) => abs(s).page === p.id);
      const xs = own.map((s) => abs(s).x);
      const ys = own.map((s) => abs(s).y);
      const right = Math.max(...own.map((s) => abs(s).x + num(s.props?.w, 200)));
      const bottom = Math.max(...own.map((s) => abs(s).y + num(s.props?.h, 120)));
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      offset.set(p.id, { dx: cursor - minX + 60, dy: -minY + 60 });
      // i18n-ignore（以前のデータの変換。読み込みの時点では見る人の言語が分からない）
      pageFrames.push(base(`page-${cleanId(p.id)}`, "frame", cursor, 0, right - minX + 120, bottom - minY + 120, { name: p.name ?? "ページ", strokeColor: "#bbb" }));
      cursor += right - minX + 120 + 200;
    }
  }

  const out: BoardElement[] = [...pageFrames];
  const files: BoardFile[] = [];
  const elById = new Map<string, BoardElement>();
  const arrowBend = new Map<string, number>();
  const addBound = (container: BoardElement, ref: { id: string; type: "text" | "arrow" }) => {
    const list = (container.boundElements as { id: string; type: string }[] | null) ?? [];
    container.boundElements = [...list, ref];
  };

  for (const s of ordered) {
    const p = s.props ?? {};
    const a = abs(s);
    const off = offset.get(a.page) ?? { dx: 0, dy: 0 };
    const x = a.x + off.dx;
    const y = a.y + off.dy;
    const id = cleanId(s.id);
    const parent = s.parentId ? byId.get(s.parentId) : undefined;
    const frameId = parent?.type === "frame" ? cleanId(parent.id) : pagesWithShapes.length > 1 ? `page-${cleanId(a.page)}` : null;
    const groupIds = parent?.type === "group" ? [cleanId(parent.id)] : [];
    const angle = num(s.rotation);
    const common = { angle, frameId, groupIds };
    const c = color(p.color);
    const scale = num(p.scale, 1);
    let el: BoardElement | null = null;
    let label = "";
    let labelOpts: Parameters<typeof textElement>[4] = {};

    switch (s.type) {
      case "geo": {
        const kindId = s.meta?.kumoKind;
        const kind = isNodeKindId(kindId) ? NODE_KIND_BY_ID[kindId] : null;
        const geo = String(p.geo ?? "rectangle");
        const type = kind ? kind.type : geo === "ellipse" || geo === "oval" ? "ellipse" : geo === "diamond" ? "diamond" : "rectangle";
        const fill = String(p.fill ?? "none");
        const bg = kind ? kind.bg : fill === "none" ? "transparent" : fill === "semi" ? c.light : c.solid;
        el = base(id, type, x, y, num(p.w, 100) * scale, num(p.h, 100) * scale, {
          ...common,
          strokeColor: kind ? kind.stroke : c.stroke,
          backgroundColor: bg,
          fillStyle: fill === "pattern" ? "hachure" : "solid",
          strokeWidth: STROKE[String(p.size)] ?? 2,
          strokeStyle: kind ? kind.strokeStyle : p.dash === "dashed" ? "dashed" : p.dash === "dotted" ? "dotted" : "solid",
          roundness: type === "rectangle" && (kind ? kind.rounded : true) ? { type: 3 } : type === "rectangle" ? null : { type: 2 },
          customData: kind ? { kumoKind: kind.id } : undefined,
        });
        label = richTextToPlain(p.richText ?? p.text);
        labelOpts = {
          size: FONT_SIZE[String(p.size)] ?? 20,
          color: kind ? kind.text : p.fill === "fill" ? "#ffffff" : color(p.labelColor ?? p.color).stroke,
          align: p.align === "start" ? "left" : p.align === "end" ? "right" : "center",
          valign: p.verticalAlign === "start" ? "top" : p.verticalAlign === "end" ? "bottom" : "middle",
        };
        break;
      }
      case "note": {
        const kind = NODE_KIND_BY_ID.memo;
        const w = 200 * scale;
        const h = (200 + num(p.growY)) * scale;
        el = base(id, "rectangle", x, y, w, h, { ...common, strokeColor: c.stroke, backgroundColor: c.solid, customData: s.meta?.kumoKind ? { kumoKind: kind.id } : undefined });
        label = richTextToPlain(p.richText ?? p.text);
        labelOpts = { size: FONT_SIZE[String(p.size)] ?? 20, color: "#1e1e1e", align: "left", valign: "top" };
        break;
      }
      case "text": {
        const text = richTextToPlain(p.richText ?? p.text);
        if (!text.trim()) break;
        el = textElement(id, text, x, y, { size: (FONT_SIZE[String(p.size)] ?? 20) * scale, color: c.stroke, align: p.textAlign === "middle" ? "center" : p.textAlign === "end" ? "right" : "left" });
        Object.assign(el, common);
        break;
      }
      case "frame": {
        // i18n-ignore（以前のデータの変換。読み込みの時点では見る人の言語が分からない）
        el = base(id, "frame", x, y, num(p.w, 400), num(p.h, 300), { ...common, frameId: null, name: typeof p.name === "string" && p.name ? p.name : "フレーム", strokeColor: "#bbb" });
        break;
      }
      case "arrow":
      case "line": {
        let pts: { x: number; y: number }[];
        if (s.type === "arrow") {
          const st = (p.start as { x?: number; y?: number }) ?? {};
          const en = (p.end as { x?: number; y?: number }) ?? {};
          const sx = num(st.x);
          const sy = num(st.y);
          const ex = num(en.x, 100);
          const ey = num(en.y);
          const bend = num(p.bend);
          arrowBend.set(id, bend);
          pts = [{ x: sx, y: sy }];
          if (Math.abs(bend) > 1) {
            // 弧の矢印：中点を法線方向にずらした3点の曲線にする
            const len = Math.hypot(ex - sx, ey - sy) || 1;
            pts.push({ x: (sx + ex) / 2 + ((ey - sy) / len) * bend, y: (sy + ey) / 2 - ((ex - sx) / len) * bend });
          }
          pts.push({ x: ex, y: ey });
        } else {
          const raw = Object.values((p.points as Record<string, { x: number; y: number; index?: string }>) ?? {}).sort((u, v) => String(u.index).localeCompare(String(v.index)));
          pts = raw.map((q) => ({ x: num(q.x), y: num(q.y) }));
          if (pts.length < 2) break;
        }
        const x0 = x + pts[0].x;
        const y0 = y + pts[0].y;
        const local = pts.map((q) => [q.x - pts[0].x, q.y - pts[0].y]);
        const xs = local.map((q) => q[0]);
        const ys = local.map((q) => q[1]);
        el = base(id, s.type, x0, y0, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), {
          ...common,
          strokeColor: c.stroke,
          strokeWidth: STROKE[String(p.size)] ?? 2,
          strokeStyle: p.dash === "dashed" ? "dashed" : p.dash === "dotted" ? "dotted" : "solid",
          roundness: local.length > 2 ? { type: 2 } : null,
          points: local,
          lastCommittedPoint: null,
          startBinding: null,
          endBinding: null,
          startArrowhead: s.type === "arrow" && p.arrowheadStart && p.arrowheadStart !== "none" ? "arrow" : null,
          endArrowhead: s.type === "arrow" ? (p.arrowheadEnd === "none" ? null : "arrow") : null,
          ...(s.type === "arrow" ? { elbowed: false } : { polygon: false }),
        });
        if (s.type === "arrow") {
          label = richTextToPlain(p.richText ?? p.text);
          labelOpts = { size: FONT_SIZE[String(p.size)] ?? 16, color: "#1e1e1e", align: "center", valign: "middle" };
        }
        break;
      }
      case "draw":
      case "highlight": {
        const segs = (p.segments as { points?: { x: number; y: number }[]; path?: string }[]) ?? [];
        const pts = segs.flatMap((sg) => (Array.isArray(sg.points) ? sg.points : decodePoints(sg.path))).map((q) => ({ x: num(q.x) * scale, y: num(q.y) * scale }));
        if (pts.length < 2) break;
        const local = pts.map((q) => [q.x - pts[0].x, q.y - pts[0].y]);
        const xs = local.map((q) => q[0]);
        const ys = local.map((q) => q[1]);
        el = base(id, "freedraw", x + pts[0].x, y + pts[0].y, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), {
          ...common,
          strokeColor: c.stroke,
          strokeWidth: s.type === "highlight" ? 12 : STROKE[String(p.size)] ?? 2,
          opacity: s.type === "highlight" ? 40 : 100,
          points: local,
          pressures: [],
          simulatePressure: true,
          lastCommittedPoint: null,
        });
        break;
      }
      case "image": {
        const asset = typeof p.assetId === "string" ? byId.get(p.assetId) : undefined;
        const src = asset?.props?.src;
        if (typeof src !== "string" || !src) break;
        const fileId = cleanId(asset!.id);
        files.push({ id: fileId, mimeType: String(asset!.props?.mimeType ?? "image/png"), url: src, created: Date.now() });
        el = base(id, "image", x, y, num(p.w, 200), num(p.h, 200), { ...common, fileId, status: "saved", scale: [1, 1], crop: null });
        break;
      }
      case "embed":
      case "bookmark": {
        const url = typeof p.url === "string" ? p.url : "";
        el = base(id, "rectangle", x, y, num(p.w, 300), num(p.h, 160), { ...common, link: url || null, strokeColor: "#868e96", backgroundColor: "#f8f9fa", roundness: { type: 3 } });
        label = url;
        labelOpts = { size: 16, color: "#1971c2", align: "center", valign: "middle" };
        break;
      }
      default:
        break;
    }
    if (!el) continue;
    out.push(el);
    elById.set(id, el);
    if (label.trim()) {
      const w = num(el.width as number);
      const h = num(el.height as number);
      const t = textElement(`${id}-label`, label, x, y, { ...labelOpts, containerId: id });
      // コンテナの中央付近に置く（位置と大きさはブラウザ側で合わせ直される）
      t.x = (el.x as number) + Math.max(0, (w - (t.width as number)) / 2);
      t.y = (el.y as number) + Math.max(0, (h - (t.height as number)) / 2);
      t.frameId = el.frameId;
      t.groupIds = el.groupIds;
      out.push(t);
      addBound(el, { id: t.id, type: "text" });
    }
  }

  // 矢印の接続（tldraw の binding レコード）
  for (const b of records) {
    if (b.typeName !== "binding" || b.type !== "arrow" || !b.fromId || !b.toId) continue;
    const arrow = elById.get(cleanId(b.fromId));
    const target = elById.get(cleanId(b.toId));
    if (!arrow || !target || arrow.type !== "arrow") continue;
    const binding = { elementId: target.id, focus: 0, gap: 6 };
    if (b.props?.terminal === "start") arrow.startBinding = binding;
    else arrow.endBinding = binding;
    addBound(target, { id: arrow.id, type: "arrow" });
  }

  // 両端がつながった矢印は、保存されていた端点ではなく図形の枠から枠へ引き直す（tldraw の端点は古いことがある）
  const boxOf = (el: BoardElement) => ({ x: el.x as number, y: el.y as number, w: el.width as number, h: el.height as number });
  const centerOf = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const border = (r: { x: number; y: number; w: number; h: number }, to: { x: number; y: number }) => {
    const c = centerOf(r);
    const dx = to.x - c.x;
    const dy = to.y - c.y;
    if (!dx && !dy) return c;
    const s = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
    return { x: c.x + dx * s, y: c.y + dy * s };
  };
  for (const el of out) {
    if (el.type !== "arrow") continue;
    const sb = el.startBinding as { elementId: string } | null;
    const eb = el.endBinding as { elementId: string } | null;
    if (!sb || !eb || sb.elementId === eb.elementId) continue;
    const a = elById.get(sb.elementId);
    const b = elById.get(eb.elementId);
    if (!a || !b) continue;
    const ab = boxOf(a);
    const bb = boxOf(b);
    const start = border(ab, centerOf(bb));
    const end = border(bb, centerOf(ab));
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const bend = arrowBend.get(el.id) ?? 0;
    const len = Math.hypot(dx, dy) || 1;
    const pts = Math.abs(bend) > 1 ? [[0, 0], [dx / 2 + (dy / len) * bend, dy / 2 - (dx / len) * bend], [dx, dy]] : [[0, 0], [dx, dy]];
    el.x = start.x;
    el.y = start.y;
    el.points = pts;
    el.roundness = pts.length > 2 ? { type: 2 } : null;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    el.width = Math.max(...xs) - Math.min(...xs);
    el.height = Math.max(...ys) - Math.min(...ys);
    const mid = pts[Math.floor(pts.length / 2)];
    const midX = pts.length > 2 ? mid[0] : dx / 2;
    const midY = pts.length > 2 ? mid[1] : dy / 2;
    const label = elById.get(`${el.id}-label`) ?? out.find((t) => t.containerId === el.id);
    if (label) {
      label.x = start.x + midX - (label.width as number) / 2;
      label.y = start.y + midY - (label.height as number) / 2;
    }
  }

  const keys = generateNKeysBetween(null, null, out.length);
  out.forEach((el, i) => (el.index = keys[i]));
  return { elements: out, files };
}
