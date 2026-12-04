import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { X } from "lucide-react";
import type { User } from "../../shared/types";
import { t } from "../lib/i18n";

/** アンカー要素の近くに出るポップオーバー（外側クリック・Escで閉じる） */
export function Popover({
  anchor,
  open,
  onClose,
  children,
  placement = "bottom-start",
  className,
  style,
}: {
  anchor: HTMLElement | null | { x: number; y: number };
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  placement?: "bottom-start" | "bottom-end" | "right-start" | "top-start";
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const el = ref.current;
      const w = el?.offsetWidth ?? 240;
      const h = el?.offsetHeight ?? 200;
      let top: number;
      let left: number;
      if ("x" in anchor) {
        top = anchor.y;
        left = anchor.x;
      } else {
        const r = anchor.getBoundingClientRect();
        if (placement === "right-start") {
          top = r.top;
          left = r.right + 4;
        } else if (placement === "top-start") {
          top = r.top - h - 4;
          left = r.left;
        } else {
          top = r.bottom + 4;
          left = placement === "bottom-end" ? r.right - w : r.left;
        }
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (left + w > vw - 8) left = Math.max(8, vw - w - 8);
      if (left < 8) left = 8;
      if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
      setPos({ top, left });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, anchor, placement]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (anchor && !("x" in anchor) && anchor.contains(t)) return;
      // 入れ子のポップオーバー内のクリックは無視
      if ((t as HTMLElement).closest?.("[data-popover]")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && onClose();
    const id = setTimeout(() => document.addEventListener("mousedown", onDown), 0);
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(id);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, anchor]);

  if (!open) return null;
  return createPortal(
    <div
      ref={ref}
      data-popover
      className={clsx("popover fixed z-[1000] overflow-auto scrollbar-thin", className)}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, maxHeight: "80vh", ...style }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  hint?: ReactNode;
  divider?: boolean;
  disabled?: boolean;
}

export function Menu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <div className="p-1 min-w-[220px]">
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="my-1 border-t border-c" />
        ) : (
          <button
            key={i}
            disabled={it.disabled}
            className={clsx("menu-item", it.danger && "text-red-600 dark:text-red-400", it.disabled && "opacity-40 pointer-events-none")}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
          >
            <span className="w-4 h-4 flex items-center justify-center text-soft">{it.icon}</span>
            <span className="flex-1">{it.label}</span>
            {it.hint && <span className="text-xs text-faint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/** ボタン + ドロップダウンメニュー */
export function MenuButton({
  button,
  items,
  placement = "bottom-start",
}: {
  button: (props: { onClick: (e: React.MouseEvent<HTMLElement>) => void; open: boolean }) => ReactNode;
  items: MenuItem[] | (() => MenuItem[]);
  placement?: "bottom-start" | "bottom-end" | "right-start";
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      {button({
        open: !!anchor,
        onClick: (e) => {
          e.stopPropagation();
          e.preventDefault();
          setAnchor(anchor ? null : (e.currentTarget as HTMLElement));
        },
      })}
      <Popover anchor={anchor} open={!!anchor} onClose={close} placement={placement}>
        <Menu items={typeof items === "function" ? items() : items} onClose={close} />
      </Popover>
    </>
  );
}

export function Modal({
  open,
  onClose,
  children,
  title,
  width = 560,
  className,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  title?: ReactNode;
  width?: number;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[900] flex items-start justify-center bg-black/40 p-4 pt-[10vh]" onMouseDown={onClose}>
      <div
        data-popover
        className={clsx("popover w-full max-h-[80vh] overflow-auto scrollbar-thin", className)}
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {title && (
          <div className="flex items-center justify-between px-4 py-3 border-b border-c">
            <div className="font-semibold">{title}</div>
            <button className="btn btn-ghost p-1" onClick={onClose} aria-label={t("閉じる")}>
              <X size={16} />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** スマホ向け: 画面の下から出るパネル（背景を押す・Esc で閉じる） */
export function Sheet({ open, onClose, children, label }: { open: boolean; onClose: () => void; children: ReactNode; label?: string }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[900] flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div
        data-popover
        role="dialog"
        aria-label={label}
        className="popover w-full max-w-[480px] mx-auto max-h-[85vh] overflow-auto scrollbar-thin rounded-b-none rounded-t-2xl pb-[max(8px,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mt-2 mb-1 h-1 w-9 rounded-full bg-[var(--border)]" />
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Avatar({ user, size = 24, ring }: { user?: User | null; size?: number; ring?: boolean }) {
  const name = user?.name || user?.email || "?";
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: size * 0.45,
    background: user?.color ?? "#999",
    boxShadow: ring ? `0 0 0 2px var(--bg), 0 0 0 4px ${user?.color ?? "#999"}` : undefined,
  };
  if (user?.avatarUrl) {
    return <img src={user.avatarUrl} alt={name} title={name} className="rounded-full object-cover shrink-0" style={style} referrerPolicy="no-referrer" />;
  }
  return (
    <span title={name} className="rounded-full inline-flex items-center justify-center text-white font-medium shrink-0 select-none" style={style}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

const EMOJI_GROUPS: { name: string; emojis: string }[] = [
  { name: t("よく使う"), emojis: "📄📝📌📎📊📈📅🗂️📁💡✅⭐🔥🚀🎯🎨🧠💬📚🛠️⚙️🔒🏠🌏" },
  { name: t("顔"), emojis: "😀😃😄😁😆😅😂🙂😉😊😇🥰😍🤩😘😋😜🤪🤓😎🥳😏😌😴🤔🤨😐😶🙄😬😮😯😲😳🥺😢😭😤😡🤯😱🤗🤭🤫" },
  { name: t("人・手"), emojis: "👍👎👏🙌🙏💪✌️🤞👌🤝👋✍️👀👤👥🧑‍💻🧑‍🎨🧑‍🏫🧑‍🔬🧑‍🚀" },
  { name: t("自然"), emojis: "🌱🌿🍀🌸🌻🌳🌵🍁🌈☀️🌙⭐☁️⚡❄️🔥🌊🐶🐱🐰🦊🐻🐼🐨🐯🦁🐸🐧🐦🦄🐝🦋🐙" },
  { name: t("食べ物"), emojis: "🍎🍊🍋🍌🍉🍇🍓🍑🍒🥑🥕🌽🍞🧀🍔🍕🍣🍙🍜🍰🍩🍪☕🍵🍺🍷" },
  { name: t("活動"), emojis: "⚽🏀🏈⚾🎾🏐🎮🎲🎯🎳🎸🎹🎤🎧🎬🎭🏆🥇🎁🎉🎊" },
  { name: t("物"), emojis: "💻🖥️⌨️🖱️📱☎️📷🎥📺⏰⌛💰💳📦✉️📮📋📏✂️🔑🔨🧰🧪🔬🔭💊🩺🧭🗺️🚗✈️🚢🏢🏫🏥" },
  { name: t("記号"), emojis: "❤️🧡💛💚💙💜🖤🤍💯✔️❌⭕❗❓⚠️🚫♻️✳️🔴🟠🟡🟢🔵🟣⚫⚪🟥🟧🟨🟩🟦🟪⬛⬜🔶🔷" },
];

const splitEmojis = (s: string) => {
  const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
  return [...seg.segment(s)].map((x) => x.segment);
};

export function EmojiPicker({ onPick, onRemove }: { onPick: (e: string) => void; onRemove?: () => void }) {
  const [custom, setCustom] = useState("");
  return (
    <div className="w-[340px] p-2">
      <div className="flex gap-2 mb-2">
        <input
          className="input"
          placeholder={t("絵文字を入力・貼り付け")}
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && custom.trim()) onPick(splitEmojis(custom.trim())[0]);
          }}
        />
        {onRemove && (
          <button className="btn" onClick={onRemove}>
            {t("削除")}
          </button>
        )}
      </div>
      <div className="max-h-[300px] overflow-auto scrollbar-thin">
        {EMOJI_GROUPS.map((g) => (
          <div key={g.name} className="mb-2">
            <div className="text-xs text-faint px-1 mb-1">{g.name}</div>
            <div className="grid grid-cols-10 gap-0.5">
              {splitEmojis(g.emojis).map((e, i) => (
                <button key={g.name + i} className="h-8 w-8 rounded hover-bg text-xl leading-none" onClick={() => onPick(e)}>
                  {e}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <div className={clsx("h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent opacity-50", className)} />;
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx("relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-[var(--accent)]" : "bg-black/20 dark:bg-white/20", disabled && "opacity-50")}
    >
      <span className={clsx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform", checked ? "translate-x-4" : "translate-x-0.5")} />
    </button>
  );
}

/** トースト通知（actions: 「開く」「取り消す」などのボタン） */
export interface ToastAction {
  label: string;
  onClick: () => void;
}
type ToastItem = { id: number; text: string; kind: "info" | "error"; actions?: ToastAction[]; duration?: number };
let pushToast: (t: Omit<ToastItem, "id">) => void = () => {};
export const toast = (text: string, kind: "info" | "error" = "info", opts?: { actions?: ToastAction[]; duration?: number }) =>
  pushToast({ text, kind, ...opts });

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    let n = 0;
    pushToast = (t) => {
      const id = ++n;
      setItems((xs) => [...xs, { ...t, id }]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), t.duration ?? (t.actions?.length ? 8000 : 3500));
    };
  }, []);
  return createPortal(
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[2000] flex flex-col gap-2 items-center">
      {items.map((t) => (
        <div key={t.id} role="status" className={clsx("popover px-4 py-2 text-sm flex items-center gap-3", t.kind === "error" && "text-red-600 dark:text-red-400")}>
          <span>{t.text}</span>
          {t.actions?.map((a) => (
            <button
              key={a.label}
              className="text-[var(--accent)] font-medium hover:underline whitespace-nowrap"
              onClick={() => {
                setItems((xs) => xs.filter((x) => x.id !== t.id));
                a.onClick();
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}

export const COLOR_NAMES = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export const TAG_COLORS: Record<string, { bg: string; fg: string; darkBg: string; darkFg: string }> = {
  default: { bg: "rgba(206,205,202,0.5)", fg: "#37352f", darkBg: "rgba(255,255,255,0.12)", darkFg: "rgba(255,255,255,0.86)" },
  gray: { bg: "#e3e2e0", fg: "#32302c", darkBg: "#5a5a5a", darkFg: "#fff" },
  brown: { bg: "#eee0da", fg: "#442a1e", darkBg: "#603b2c", darkFg: "#fff" },
  orange: { bg: "#fadec9", fg: "#49290e", darkBg: "#854c1d", darkFg: "#fff" },
  yellow: { bg: "#fdecc8", fg: "#402c1b", darkBg: "#89632a", darkFg: "#fff" },
  green: { bg: "#dbeddb", fg: "#1c3829", darkBg: "#2b593f", darkFg: "#fff" },
  blue: { bg: "#d3e5ef", fg: "#183347", darkBg: "#28456c", darkFg: "#fff" },
  purple: { bg: "#e8deee", fg: "#412454", darkBg: "#492f64", darkFg: "#fff" },
  pink: { bg: "#f5e0e9", fg: "#4c2337", darkBg: "#69314c", darkFg: "#fff" },
  red: { bg: "#ffe2dd", fg: "#5d1715", darkBg: "#6e3630", darkFg: "#fff" },
};

export function Tag({ name, color, onRemove }: { name: string; color?: string; onRemove?: () => void }) {
  const c = TAG_COLORS[color ?? "default"] ?? TAG_COLORS.default;
  const dark = document.documentElement.classList.contains("dark");
  return (
    <span
      className="inline-flex items-center gap-1 rounded px-1.5 text-[13px] leading-[20px] whitespace-nowrap max-w-full overflow-hidden text-ellipsis"
      style={{ background: dark ? c.darkBg : c.bg, color: dark ? c.darkFg : c.fg }}
    >
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          className="opacity-60 hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <X size={12} />
        </button>
      )}
    </span>
  );
}
