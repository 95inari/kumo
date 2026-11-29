import { X } from "lucide-react";
import type { ExcalidrawArrowElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { arrowLabel, arrowMidpoint, setArrowLabel } from "../nodes/actions";
import { toView, type BoardSnap } from "./context";
import { t } from "../../lib/i18n";

export const ARROW_LABEL_PRESETS = [t("はい"), t("いいえ"), t("成功"), t("失敗")];

/** 矢印を1本選んでいるときに出る「はい／いいえ／成功／失敗」のワンクリック候補 */
export function ArrowLabelChips({ api, snap }: { api: ExcalidrawImperativeAPI; snap: BoardSnap }) {
  if (snap.busy || snap.selected.length !== 1 || snap.selected[0].type !== "arrow") return null;
  const arrow = snap.selected[0] as ExcalidrawArrowElement;
  const mid = arrowMidpoint(arrow);
  const pos = toView(snap, mid.x, mid.y);
  const current = arrowLabel(api, arrow);
  const top = Math.min(Math.max(8, pos.top + 22), snap.height - 40);
  const left = Math.min(Math.max(8, pos.left - 120), snap.width - 260);
  return (
    <div className="kumo-chips" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()} title={t("矢印をダブルクリックで自由に入力できます")}>
      {ARROW_LABEL_PRESETS.map((p) => (
        <button key={p} type="button" className="kumo-chip" data-current={current === p} title={t("ラベルを「{0}」にする", p)} onClick={() => setArrowLabel(api, arrow, current === p ? "" : p)}>
          {p}
        </button>
      ))}
      {current && (
        <>
          <span className="kumo-chips__sep" />
          <button type="button" className="kumo-chip kumo-chip--icon" title={t("ラベルを外す")} aria-label={t("ラベルを外す")} onClick={() => setArrowLabel(api, arrow, "")}>
            <X size={13} />
          </button>
        </>
      )}
    </div>
  );
}
