import type { ReactNode } from "react";
import type { NodeKind } from "../nodes/kinds";

/** パレット・凡例用の小さな図形アイコン（ボード上の形・色と同じ） */
export function NodeIcon({ kind, size = 26 }: { kind: NodeKind; size?: number }) {
  const w = size;
  const h = Math.round(size * 0.66);
  const sw = 1.6;
  const p = sw;
  const common = { fill: kind.bg, stroke: kind.stroke, strokeWidth: sw, strokeLinejoin: "round" as const, strokeDasharray: kind.strokeStyle === "dashed" ? "3 2" : undefined };
  let el: ReactNode;
  if (kind.type === "ellipse") el = <ellipse cx={w / 2} cy={h / 2} rx={w / 2 - p - 2} ry={h / 2 - p} {...common} />;
  else if (kind.type === "diamond") el = <polygon points={`${w / 2},${p} ${w - p},${h / 2} ${w / 2},${h - p} ${p},${h / 2}`} {...common} />;
  else el = <rect x={p} y={p} width={w - p * 2} height={h - p * 2} rx={kind.rounded ? 4 : 1} {...common} />;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" style={{ display: "block", flex: "none" }}>
      {el}
    </svg>
  );
}
