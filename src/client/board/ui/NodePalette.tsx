import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowRight, ChevronLeft, Info, LayoutTemplate, Plus, X } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { toast } from "../../components/ui";
import { NODE_KIND_BY_ID, NODE_KINDS, PALETTE_ORDER, type NodeKind } from "../nodes/kinds";
import { addNodeFromPalette } from "../nodes/actions";
import { runAutoLayout } from "../autoLayout";
import type { LayoutDirection } from "../layout";
import { BOARD_TEMPLATES, LEGEND_TEMPLATE, type BoardTemplate } from "../templates/templates";
import { insertTemplate } from "../templates/insert";
import { NodeIcon } from "./NodeIcon";
import { isMac, toScene, type BoardSnap } from "./context";
import { t } from "../../lib/i18n";

const PREF_KEY = "kumo-board-palette";
const DRAG_THRESHOLD = 6;

type PopoverKind = null | "templates" | "legend";

/** 明示的に閉じたことだけ覚える（開いている状態は画面幅に応じた既定に任せる） */
function readClosedPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) === "closed";
  } catch {
    return false;
  }
}
function writeClosedPref(closed: boolean) {
  try {
    if (closed) localStorage.setItem(PREF_KEY, "closed");
    else localStorage.removeItem(PREF_KEY);
  } catch {
    /* 保存できなくても動作には影響しない */
  }
}

/** 画面左のノードパレット（ノード・整列・テンプレート・凡例） */
export function NodePalette({ api, snap, embedded }: { api: ExcalidrawImperativeAPI; snap: BoardSnap; embedded: boolean }) {
  const vw = snap.width;
  const vh = snap.height;
  const narrow = vw < 560;
  const compact = embedded || vh < 640;
  // ユーザーが開閉するまでは「埋め込み・狭い画面では畳む」を既定にする
  const [userOpen, setUserOpen] = useState<boolean | null>(() => (!embedded && readClosedPref() ? false : null));
  const open = userOpen ?? (!embedded && !narrow);
  const [popover, setPopover] = useState<PopoverKind>(null);
  const [ghost, setGhost] = useState<{ kind: NodeKind; x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const setOpen = (v: boolean) => {
    setUserOpen(v);
    if (!v) setPopover(null);
    if (!embedded) writeClosedPref(!v);
  };

  // ポップオーバーは外側クリック／Esc で閉じる
  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopover(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [popover]);
  useEffect(() => () => cleanupRef.current?.(), []);

  const boardRect = () => wrapRef.current?.closest(".kumo-overlay")?.getBoundingClientRect() ?? null;

  const onTilePointerDown = (e: ReactPointerEvent<HTMLButtonElement>, kind: NodeKind) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const rect = boardRect();
    if (!rect) return;
    const pid = e.pointerId;
    const sx = e.clientX;
    const sy = e.clientY;
    let dragging = false;
    e.currentTarget.setPointerCapture(pid);
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD) return;
      dragging = true;
      setGhost({ kind, x: ev.clientX - rect.left, y: ev.clientY - rect.top });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      cleanup();
      setGhost(null);
      if (!dragging) {
        // クリック: 選択中のノードの右につないで追加／なければ画面中央
        addNodeFromPalette(api, kind);
        return;
      }
      const inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!inside || (el && wrapRef.current?.contains(el))) return;
      addNodeFromPalette(api, kind, toScene(snap, rect, ev.clientX, ev.clientY));
    };
    const onCancel = () => {
      cleanup();
      setGhost(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        onCancel();
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cleanupRef.current = null;
    };
    cleanupRef.current?.();
    cleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  };

  const layout = (dir: LayoutDirection) => {
    setPopover(null);
    const res = runAutoLayout(api, dir);
    if (res.nodes < 2) toast(t("整列するノードがありません。ノードを2つ以上置くか、つながった図のノードを選択してから実行してください。"));
  };

  const insert = (tpl: BoardTemplate) => {
    setPopover(null);
    insertTemplate(api, tpl);
  };

  const stopMenu = {
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    },
    onMouseDown: (e: ReactMouseEvent) => e.preventDefault(),
  };

  const ghostEl = ghost && (
    <div
      className="kumo-drag-ghost"
      style={{
        left: ghost.x,
        top: ghost.y,
        width: Math.max(24, ghost.kind.w * snap.zoom),
        height: Math.max(18, ghost.kind.h * snap.zoom),
        borderRadius: ghost.kind.type === "ellipse" ? "50%" : 6,
        ["--kumo-ghost-stroke" as string]: ghost.kind.stroke,
        ["--kumo-ghost-fill" as string]: ghost.kind.bg,
      }}
    >
      {t(ghost.kind.short)}
    </div>
  );

  if (!open) {
    return (
      <>
        <div className="kumo-palette-wrap" ref={wrapRef}>
          <button
            type="button"
            className="kumo-fab"
            data-compact={compact || narrow}
            title={t("ノードパレットを開く（ノード・整列・テンプレート）")}
            aria-label={t("ノードパレットを開く")}
            onClick={() => setOpen(true)}
            {...stopMenu}
          >
            <Plus size={16} strokeWidth={2.4} />
            {!(compact || narrow) && <span>{t("ノード")}</span>}
          </button>
        </div>
        {ghostEl}
      </>
    );
  }

  const alt = isMac ? "⌥" : "Alt";
  return (
    <>
      <div className="kumo-palette-wrap" ref={wrapRef}>
        <div className="kumo-palette" data-compact={compact} style={{ maxHeight: Math.max(160, vh - 140) }} {...stopMenu}>
          <div className="kumo-palette__head">
            <span>{compact ? t("ノード") : t("ノードパレット")}</span>
            <button type="button" className="kumo-icon-btn" title={t("パレットを閉じる")} aria-label={t("パレットを閉じる")} onClick={() => setOpen(false)}>
              <ChevronLeft size={14} />
            </button>
          </div>
          <div className="kumo-tiles" role="toolbar" aria-label={t("ノード")}>
            {PALETTE_ORDER.map((id) => {
              const kind = NODE_KIND_BY_ID[id];
              return (
                <button
                  key={id}
                  type="button"
                  className="kumo-tile"
                  title={t("{0}：{1}\n例：{2}\nクリックで追加（選択中のノードがあれば右につなぐ）／ドラッグで好きな場所へ", t(kind.label), t(kind.description), t(kind.example))}
                  aria-label={t("{0}を追加", t(kind.label))}
                  onPointerDown={(e) => onTilePointerDown(e, kind)}
                  onClick={(e) => {
                    if (e.detail === 0) addNodeFromPalette(api, kind);
                  }}
                >
                  <NodeIcon kind={kind} size={compact ? 24 : 26} />
                  <span className="kumo-tile__label">{t(kind.short)}</span>
                </button>
              );
            })}
          </div>
          <div className="kumo-sep" />
          <div className="kumo-tool-row">
            <button type="button" className="kumo-tool" title={t("左→右に自動整列（選択中のノード／何も選択していなければ全体）")} onClick={() => layout("LR")}>
              <ArrowRight size={14} />
              <span className="kumo-tool__label">{t("整列")}</span>
            </button>
            <button type="button" className="kumo-tool" title={t("上→下に自動整列（選択中のノード／何も選択していなければ全体）")} onClick={() => layout("TB")}>
              <ArrowDown size={14} />
              <span className="kumo-tool__label">{t("整列")}</span>
            </button>
          </div>
          <button
            type="button"
            className="kumo-tool"
            data-active={popover === "templates"}
            title={t("テンプレートを挿入")}
            aria-expanded={popover === "templates"}
            onClick={() => setPopover((p) => (p === "templates" ? null : "templates"))}
          >
            <LayoutTemplate size={14} />
            <span className="kumo-tool__label">{t("テンプレート")}</span>
          </button>
          <button
            type="button"
            className="kumo-tool"
            data-active={popover === "legend"}
            title={t("凡例と使い方")}
            aria-expanded={popover === "legend"}
            onClick={() => setPopover((p) => (p === "legend" ? null : "legend"))}
          >
            <Info size={14} />
            <span className="kumo-tool__label">{t("凡例・ヒント")}</span>
          </button>
        </div>

        {popover === "templates" && (
          <div className="kumo-popover" style={{ maxHeight: vh - 24 }} role="menu" aria-label={t("テンプレート")} {...stopMenu}>
            <div className="kumo-popover__title">
              <span>{t("テンプレート（画面中央に挿入）")}</span>
              <button type="button" className="kumo-icon-btn" aria-label={t("閉じる")} onClick={() => setPopover(null)}>
                <X size={13} />
              </button>
            </div>
            {[...BOARD_TEMPLATES, LEGEND_TEMPLATE].map((tpl) => (
              <button key={tpl.id} type="button" role="menuitem" className="kumo-menu-item" onClick={() => insert(tpl)}>
                <LayoutTemplate size={15} style={{ marginTop: 2, flex: "none", color: "var(--tl-color-text-3)" }} />
                <span>
                  <div className="kumo-menu-item__name">{tpl.name}</div>
                  <div className="kumo-menu-item__desc">{tpl.description}</div>
                </span>
              </button>
            ))}
          </div>
        )}

        {popover === "legend" && (
          <div className="kumo-popover" style={{ maxHeight: vh - 24, width: 292 }} {...stopMenu}>
            <div className="kumo-popover__title">
              <span>{t("凡例（ノードの種類）")}</span>
              <button type="button" className="kumo-icon-btn" aria-label={t("閉じる")} onClick={() => setPopover(null)}>
                <X size={13} />
              </button>
            </div>
            {NODE_KINDS.map((kind) => (
              <div key={kind.id} className="kumo-legend-row">
                <span className="kumo-legend-row__icon">
                  <NodeIcon kind={kind} size={28} />
                </span>
                <span>
                  <div className="kumo-menu-item__name">{t(kind.label)}</div>
                  <div className="kumo-menu-item__desc">
                    {t("{0}（例：{1}）", t(kind.description), t(kind.example))}
                  </div>
                </span>
              </div>
            ))}
            <button type="button" className="kumo-menu-item" style={{ marginTop: 2 }} onClick={() => insert(LEGEND_TEMPLATE)}>
              <LayoutTemplate size={15} style={{ marginTop: 1, flex: "none", color: "var(--tl-color-text-3)" }} />
              <span className="kumo-menu-item__desc" style={{ color: "var(--tl-color-text-1)" }}>
                {t("この凡例をボードに貼る")}
              </span>
            </button>
            <div className="kumo-tips">
              <div className="kumo-menu-item__name" style={{ marginBottom: 4 }}>
                {t("ヒント")}
              </div>
              <ul>
                <li>{t("パレットの図形はクリックで追加（ノード選択中なら右につないで追加）、ドラッグで好きな位置へ。")}</li>
                <li>{t("ノードを選ぶと上下左右に「＋」。クリックで次のノードを追加、ドラッグして別のノードの上で離すとつながり、何もない所で離すとそこに追加します（Esc で取り消し）。")}</li>
                <li>
                  <span className="kumo-kbd">Tab</span> {t("右に追加")} <span className="kumo-kbd">Shift+Tab</span> {t("下に追加")} <span className="kumo-kbd">{t("{0}+矢印", alt)}</span> {t("その方向に追加（ラベル入力中の Tab も可）")}
                </li>
                <li>
                  {t("ノードを選んで")} <span className="kumo-kbd">Enter</span> {t("でラベルを入力。矢印はダブルクリックでラベル入力、選択すると「はい／いいえ／成功／失敗」をワンクリックで付けられます。")}
                </li>
                <li>{t("整列：複数選択でそのノード、1つ選択でつながった図全体、フレーム選択でフレーム内、何も選ばなければ全体を自動配置。")}</li>
                <li>
                  {t("元に戻す：")}<span className="kumo-kbd">{isMac ? "⌘" : "Ctrl"}+Z</span>
                </li>
              </ul>
            </div>
          </div>
        )}
      </div>
      {ghostEl}
    </>
  );
}
