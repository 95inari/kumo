/**
 * タイムラインのドラッグ操作（マウス・ペン・タッチ共通）。
 * - マウス: 3px 動いたらドラッグ開始。動かずに離したら click
 * - タッチ: 長押し（350ms）でドラッグ開始。その前に横に動かしたらスクロールとして扱う（touchPan）
 * - ドラッグ中にスクロール領域の端に近づくと自動で横スクロール。dx はスクロール量も含む
 */
export type PointerEnd = "click" | "drag" | "cancel";

export interface PointerOpts {
  /** ドラッグが始まった（しきい値を超えた・長押しした） */
  onStart?: () => void;
  onMove: (dx: number, ev: PointerEvent) => void;
  onEnd: (end: PointerEnd, ev: PointerEvent | null) => void;
  /** タッチで長押し前に横へ動かしたら、自前で横スクロールする */
  touchPan?: boolean;
  /** 自動スクロールしない左側の幅（固定の左ペイン） */
  leftInset?: number;
}

const LONG_PRESS = 350;

export function beginPointer(e: React.PointerEvent, scrollEl: HTMLElement | null, o: PointerOpts): void {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const touch = e.pointerType === "touch";
  if (!touch) e.preventDefault(); // 文字選択・画像のドラッグを防ぐ
  const id = e.pointerId;
  const sx = e.clientX;
  const sy = e.clientY;
  const sl = scrollEl?.scrollLeft ?? 0;
  const target = e.currentTarget as HTMLElement;
  try {
    target.setPointerCapture(id);
  } catch {
    /* ignore */
  }
  let active = !touch;
  let moved = false;
  let panning = false;
  let panX = sx;
  let last: PointerEvent | null = null;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (touch)
    timer = setTimeout(() => {
      active = true;
      moved = true;
      navigator.vibrate?.(8);
      o.onStart?.();
    }, LONG_PRESS);

  const dxOf = (ev: PointerEvent) => ev.clientX - sx + ((scrollEl?.scrollLeft ?? 0) - sl);

  const autoScroll = () => {
    raf = 0;
    if (!scrollEl || !last || !moved || !active) return;
    const r = scrollEl.getBoundingClientRect();
    if (last.clientY < r.top - 24 || last.clientY > r.bottom + 24) return;
    const edge = 36;
    const left = r.left + (o.leftInset ?? 0);
    let v = 0;
    if (last.clientX < left + edge) v = -(left + edge - last.clientX) / 3;
    else if (last.clientX > r.right - edge) v = (last.clientX - (r.right - edge)) / 3;
    if (!v) return;
    const before = scrollEl.scrollLeft;
    scrollEl.scrollLeft += Math.max(-24, Math.min(24, Math.round(v) || Math.sign(v)));
    if (scrollEl.scrollLeft !== before) o.onMove(dxOf(last), last);
    raf = requestAnimationFrame(autoScroll);
  };

  const cleanup = () => {
    clearTimeout(timer);
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    try {
      target.releasePointerCapture(id);
    } catch {
      /* ignore */
    }
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    last = ev;
    if (!active) {
      // タッチ: 長押し前に動いた → スクロール
      if (!panning && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) {
        clearTimeout(timer);
        if (!o.touchPan) {
          cleanup();
          o.onEnd("cancel", null);
          return;
        }
        panning = true;
      }
      if (panning && scrollEl) {
        scrollEl.scrollLeft -= ev.clientX - panX;
        panX = ev.clientX;
      }
      return;
    }
    if (!moved) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
      moved = true;
      o.onStart?.();
    }
    o.onMove(dxOf(ev), ev);
    if (!raf) raf = requestAnimationFrame(autoScroll);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    cleanup();
    if (panning) o.onEnd("cancel", ev);
    else o.onEnd(moved && active ? "drag" : "click", ev);
  };
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    cleanup();
    o.onEnd("cancel", null);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}
