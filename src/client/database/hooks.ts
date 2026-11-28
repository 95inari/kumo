import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 最後の呼び出しから delay ms 後に実行（アンマウント時は即実行） */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, delay = 400) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<A | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (pending.current) fnRef.current(...pending.current);
    },
    [],
  );
  return useCallback(
    (...args: A) => {
      pending.current = args;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        const a = pending.current;
        pending.current = null;
        if (a) fnRef.current(...a);
      }, delay);
    },
    [delay],
  );
}

export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeLocal(key: string, value: string | null) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** textarea の高さを内容に合わせる */
export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

/** 縦にスクロールする一番近い親（ページ本文やサイドパネルのスクロール枠） */
function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) {
    const oy = getComputedStyle(e).overflowY;
    if (oy === "auto" || oy === "scroll") return e;
  }
  return null;
}

const EMBED_MIN_H = 520;

/**
 * ページに埋め込んだビュー（内側でスクロールする枠）の高さの上限。画面の高さに合わせて広げる（最低 520px）。
 * ページの上のほうにあるときは最初の画面の下端まで、下のほうにあるときはスクロールして見たときに画面いっぱいになる高さ。
 */
export function useEmbedMaxHeight(ref: RefObject<HTMLElement | null>, enabled: boolean): number | undefined {
  const [h, setH] = useState(EMBED_MIN_H);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const scroller = scrollParentOf(el);
    const measure = () => {
      const viewH = scroller ? scroller.clientHeight : window.innerHeight;
      const top = el.getBoundingClientRect().top - (scroller ? scroller.getBoundingClientRect().top - scroller.scrollTop : -window.scrollY);
      const fit = viewH - top - 16;
      setH(Math.round(fit >= EMBED_MIN_H ? fit : Math.max(EMBED_MIN_H, viewH - 120)));
    };
    measure();
    // 上の内容（表紙・本文）の高さや画面の大きさが変わったら測り直す
    const ro = new ResizeObserver(measure);
    if (scroller) {
      ro.observe(scroller);
      if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    }
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, enabled]);
  return enabled ? h : undefined;
}

/** 画面幅が狭いか */
export function useIsNarrow(px = 640) {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < px);
  useEffect(() => {
    const fn = () => setNarrow(window.innerWidth < px);
    window.addEventListener("resize", fn);
    return () => window.removeEventListener("resize", fn);
  }, [px]);
  return narrow;
}
