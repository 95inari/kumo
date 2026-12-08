import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import { Check, FileText, Paperclip, CircleAlert } from "lucide-react";
import type { DbProperty, DbRow, SelectOption, User } from "../../shared/types";
import { Avatar, TAG_COLORS } from "../components/ui";
import { asDate, asFiles, asIds, formatDateValueRange, formatNumber, formatTimestamp, optionById, type DbCompute, type LiteUser } from "./compute";
import { isDate, valueToString, formatNumberPlain, type FValue } from "./formula";
import { useDb } from "./useDatabase";
import { EMBED_ICON, parseEmbed } from "../editor/embeds";
import { formatNumber as formatLocaleNumber, t } from "../lib/i18n";

// ---------- 小さな表示部品 ----------
export function OptionTag({
  option,
  name,
  color,
  dot,
  onRemove,
  className,
}: {
  option?: SelectOption;
  name?: string;
  color?: string;
  dot?: boolean;
  onRemove?: () => void;
  className?: string;
}) {
  const c = TAG_COLORS[option?.color ?? color ?? "default"] ?? TAG_COLORS.default;
  const style = { "--tb": c.bg, "--tf": c.fg, "--tbd": c.darkBg, "--tfd": c.darkFg } as CSSProperties;
  return (
    <span
      style={style}
      className={clsx(
        "inline-flex items-center gap-1 px-1.5 text-[13px] leading-[20px] whitespace-nowrap max-w-full min-w-0 bg-[var(--tb)] text-[var(--tf)] dark:bg-[var(--tbd)] dark:text-[var(--tfd)]",
        dot ? "rounded-full pl-2 pr-2" : "rounded",
        className,
      )}
    >
      {dot && <span className="h-2 w-2 rounded-full shrink-0 bg-current opacity-70" />}
      <span className="truncate">{option?.name ?? name ?? ""}</span>
      {onRemove && (
        <button
          type="button"
          className="opacity-60 hover:opacity-100 -mr-0.5"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={t("削除")}
        >
          ×
        </button>
      )}
    </span>
  );
}

export function CheckBox({ checked, onToggle, size = 16, disabled }: { checked: boolean; onToggle?: () => void; size?: number; disabled?: boolean }) {
  const box = (
    <span
      className={clsx(
        "inline-flex items-center justify-center rounded-[3px] shrink-0 transition-colors",
        checked ? "bg-[var(--accent)] text-white" : "border-[1.5px] border-[var(--fg-faint)]",
      )}
      style={{ width: size, height: size }}
    >
      {checked && <Check size={size - 4} strokeWidth={3} />}
    </span>
  );
  if (!onToggle) return box;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      className="inline-flex items-center"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {box}
    </button>
  );
}

const asUser = (u: LiteUser | undefined): User | undefined => (u ? { ...u, email: "", role: "member" } : undefined);

export function UserChip({ user, showName = true, size = 20 }: { user: LiteUser | undefined; showName?: boolean; size?: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
      <Avatar user={asUser(user) ?? null} size={size} />
      {showName && <span className="truncate">{user?.name ?? t("不明なユーザー")}</span>}
    </span>
  );
}

function UserList({ ids, compute, wrap }: { ids: string[]; compute: DbCompute; wrap?: boolean }) {
  if (!ids.length) return null;
  return (
    <span className={clsx("flex gap-x-2 gap-y-1 min-w-0", wrap ? "flex-wrap" : "overflow-hidden")}>
      {ids.map((id) => (
        <UserChip key={id} user={compute.users(id)} showName />
      ))}
    </span>
  );
}

const isImage = (f: { url: string; name: string }) => /\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|$)/i.test(f.name || f.url) || /\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|$)/i.test(f.url);
export { isImage as isImageFile };

const displayUrl = (s: string) => {
  // Google ドライブ・YouTube などは種類がわかる表示にする
  const info = parseEmbed(s);
  if (info && info.kind !== "link") return `${EMBED_ICON[info.kind]} ${info.label}`;
  return s.replace(/^https?:\/\//, "").replace(/\/$/, "");
};
export const safeHref = (s: string) => (/^(https?:|mailto:|tel:|\/)/i.test(s) ? s : `https://${s}`);

export function textLinks(text: string) {
  const tokens = text.matchAll(/https?:\/\/[^\s<>"'`「」『』【】〈〉《》（）、。！？；：]+/gi);
  return Array.from(tokens, (match) => {
    let url = match[0].replace(/[.,!?;:]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"]]) {
      let excess = url.split(close).length - url.split(open).length;
      while (excess > 0 && url.endsWith(close)) {
        url = url.slice(0, -1);
        excess -= 1;
      }
    }
    return { index: match.index, url };
  }).filter(({ url }) => {
    try {
      new URL(url);
      return true;
    } catch {
      return false;
    }
  });
}

export function TextLink({ url, className }: { url: string; className?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={clsx("text-[var(--accent)] underline underline-offset-2", className)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {url}
    </a>
  );
}

function linkedText(text: string): ReactNode {
  const links = textLinks(text);
  if (!links.length) return text;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const { index, url } of links) {
    parts.push(text.slice(end, index), <TextLink key={index} url={url} />);
    end = index + url.length;
  }
  parts.push(text.slice(end));
  return parts;
}

/** 数式結果の表示 */
export function FValueView({ value, wrap }: { value: FValue; wrap?: boolean }) {
  if (value == null) return null;
  if (typeof value === "boolean") return <CheckBox checked={value} />;
  if (typeof value === "number") return <span className="tabular-nums">{formatNumberPlain(value)}</span>;
  if (isDate(value)) return <span>{valueToString(value)}</span>;
  if (Array.isArray(value)) {
    const s = valueToString(value);
    return <span className={wrap ? "whitespace-pre-wrap break-words" : "truncate"}>{s}</span>;
  }
  return <span className={wrap ? "whitespace-pre-wrap break-words" : "truncate"}>{String(value)}</span>;
}

export function ErrorText({ message }: { message: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-red-500/80 dark:text-red-400/80 min-w-0" title={message}>
      <CircleAlert size={12} className="shrink-0" />
      <span className="truncate">{message}</span>
    </span>
  );
}

/**
 * プロパティ値の表示（編集はしない）。
 * variant: cell=テーブルのセル / card=ボード・ギャラリーのカード / page=行ページのプロパティ欄
 */
export function PropertyValue({
  row,
  prop,
  compute: computeProp,
  variant = "cell",
  wrap,
  onToggleCheckbox,
}: {
  row: DbRow;
  prop: DbProperty;
  compute?: DbCompute;
  variant?: "cell" | "card" | "page";
  wrap?: boolean;
  onToggleCheckbox?: () => void;
}): ReactNode {
  const db = useDb();
  const compute = computeProp ?? db.compute;
  const raw = row.properties[prop.id];
  const multiWrap = wrap || variant !== "cell";
  switch (prop.type) {
    case "title":
      return (
        <span className={clsx("min-w-0", wrap ? "whitespace-pre-wrap break-words" : "truncate", !row.title && "text-faint")}>
          {row.title || t("無題")}
        </span>
      );
    case "text": {
      if (typeof raw !== "string" || !raw) return null;
      // 改行を含む文章はテーブルでも行を広げて表示（長すぎる場合は 10 行まで）
      const multiline = variant === "cell" && raw.trim().includes("\n");
      return (
        <span
          className={clsx(
            "min-w-0",
            wrap || variant === "page" ? "whitespace-pre-wrap break-words" : multiline ? "whitespace-pre-wrap break-words line-clamp-10" : "truncate",
          )}
        >
          {linkedText(multiline && !wrap ? raw.trim() : raw)}
        </span>
      );
    }
    case "number":
      if (typeof raw !== "number") return null;
      return <span className="tabular-nums truncate">{formatNumber(raw, prop.config.numberFormat)}</span>;
    case "select": {
      const o = optionById(prop, raw);
      return o ? <OptionTag option={o} /> : null;
    }
    case "status": {
      const o = optionById(prop, raw);
      return o ? <OptionTag option={o} dot /> : null;
    }
    case "multi_select": {
      const opts = asIds(raw)
        .map((id) => optionById(prop, id))
        .filter((o): o is SelectOption => !!o);
      if (!opts.length) return null;
      return (
        <span className={clsx("flex gap-1 min-w-0", multiWrap ? "flex-wrap" : "overflow-hidden")}>
          {opts.map((o) => (
            <OptionTag key={o.id} option={o} />
          ))}
        </span>
      );
    }
    case "date": {
      const dv = asDate(raw);
      if (!dv) return null;
      return <span className="truncate">{formatDateValueRange(dv, prop.config.dateIncludeTime)}</span>;
    }
    case "checkbox":
      return <CheckBox checked={raw === true} onToggle={onToggleCheckbox} />;
    case "url":
    case "email":
    case "phone": {
      if (typeof raw !== "string" || !raw) return null;
      const href = prop.type === "email" ? `mailto:${raw}` : prop.type === "phone" ? `tel:${raw}` : safeHref(raw);
      return (
        <a
          href={href}
          target={prop.type === "url" ? "_blank" : undefined}
          rel="noopener noreferrer"
          className="truncate underline decoration-[var(--border)] underline-offset-2 hover:decoration-current min-w-0"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {prop.type === "url" ? displayUrl(raw) : raw}
        </a>
      );
    }
    case "person":
      return <UserList ids={asIds(raw)} compute={compute} wrap={multiWrap} />;
    case "created_by":
      return row.createdBy ? <UserChip user={compute.users(row.createdBy)} /> : null;
    case "last_edited_by":
      return row.updatedBy ? <UserChip user={compute.users(row.updatedBy)} /> : null;
    case "char_count":
      return <span className="truncate tabular-nums w-full text-right">{t("{0}字", formatLocaleNumber(row.charCount ?? 0))}</span>;
    case "created_time":
      return <span className="truncate">{formatTimestamp(row.createdAt)}</span>;
    case "last_edited_time":
      return <span className="truncate">{formatTimestamp(row.updatedAt)}</span>;
    case "files": {
      const files = asFiles(raw);
      if (!files.length) return null;
      return (
        <span className={clsx("flex gap-1 min-w-0 items-center", multiWrap ? "flex-wrap" : "overflow-hidden")}>
          {files.map((f, i) =>
            isImage(f) && variant !== "page" ? (
              <img key={i} src={f.url} alt={f.name} title={f.name} className="h-6 w-auto max-w-[80px] rounded object-cover border border-c" loading="lazy" />
            ) : (
              <a
                key={i}
                href={f.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 rounded px-1.5 bg-[var(--bg-hover)] text-[13px] leading-[20px] max-w-[200px] min-w-0 hover:underline"
                title={f.name}
              >
                <Paperclip size={12} className="shrink-0 text-faint" />
                <span className="truncate">{f.name}</span>
              </a>
            ),
          )}
        </span>
      );
    }
    case "relation":
      return <RelationChips row={row} prop={prop} compute={compute} wrap={multiWrap} />;
    case "formula": {
      const r = compute.formula(row, prop);
      if (!r.ok) return <ErrorText message={r.error} />;
      return <FValueView value={r.value} wrap={wrap || variant === "page"} />;
    }
    case "rollup": {
      const r = compute.rollup(row, prop);
      if (r.kind === "loading") return <span className="text-faint">…</span>;
      if (r.kind === "error") return <span className="text-[12px] text-faint truncate">{r.error}</span>;
      if (r.kind === "list") {
        if (!r.items.length) return null;
        return (
          <span className={clsx("flex gap-x-2 gap-y-1 items-center min-w-0", multiWrap ? "flex-wrap" : "overflow-hidden")}>
            {r.items.map((it) => (
              <span key={it.id} className="inline-flex min-w-0 shrink-0 max-w-full">
                {r.compute.isEmpty(it, r.target) ? null : <PropertyValue row={it} prop={r.target} compute={r.compute} variant={variant} />}
              </span>
            ))}
          </span>
        );
      }
      if (r.value == null) return null;
      if (typeof r.value === "number")
        return (
          <span className="tabular-nums truncate">
            {r.percent ? `${formatNumberPlain(Math.round(r.value * 1000) / 10)}%` : formatNumber(r.value, r.format)}
          </span>
        );
      return <FValueView value={r.value} />;
    }
  }
  return null;
}

function RelationChips({ row, prop, compute, wrap }: { row: DbRow; prop: DbProperty; compute: DbCompute; wrap?: boolean }) {
  const db = useDb();
  const ids = asIds(row.properties[prop.id]);
  if (!ids.length) return null;
  const rel = compute.related(prop.config.relationDatabaseId);
  return (
    <span className={clsx("flex gap-1 min-w-0", wrap ? "flex-wrap" : "overflow-hidden")}>
      {ids.map((id) => {
        const r = rel?.rowById.get(id);
        const label = r ? r.title || t("無題") : rel ? t("（削除済み）") : "…";
        const clickable = db.canOpenRows && !!r;
        return (
          <span
            key={id}
            role={clickable ? "link" : undefined}
            className={clsx(
              "inline-flex items-center gap-1 min-w-0 max-w-[220px] rounded px-1 text-[13px] leading-[20px]",
              clickable && "cursor-pointer hover:bg-[var(--bg-hover)]",
            )}
            onClick={
              clickable
                ? (e) => {
                    e.stopPropagation();
                    db.openRow(id);
                  }
                : undefined
            }
            onMouseDown={clickable ? (e) => e.stopPropagation() : undefined}
          >
            {r?.icon ? <span className="shrink-0">{r.icon}</span> : <FileText size={13} className="shrink-0 text-faint" />}
            <span className="truncate underline decoration-[var(--border)] underline-offset-2">{label}</span>
          </span>
        );
      })}
    </span>
  );
}
