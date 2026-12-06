import { createContext, Fragment, useContext, type ReactNode } from "react";
import { Link } from "react-router";
import clsx from "clsx";
import type { User } from "../../shared/types";
import { workspaceIdFromPath } from "../../shared/workspace";
import { currentWorkspaceId, routePath } from "../lib/workspace";

/**
 * メッセージの本文を表示用にする（本文はプレーンテキスト。保存するときに書式は付けない）。
 *   行ごと: ```コード```・> 引用・- 箇条書き・1. 番号付き
 *   文中:   `コード`・**太字**・_斜体_・~取り消し線~・[文字](URL)・URL・<@ユーザーID>・<#チャンネルID>
 */
const INLINE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![\p{L}\p{N}_])_[^_\n]+_(?![\p{L}\p{N}_])|~~[^~\n]+~~|~[^~\n]+~|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|<@[A-Za-z0-9_-]{1,64}>|<#[A-Za-z0-9_-]{1,64}>|https?:\/\/[^\s<>"'）)」』]+)/u;
const INLINE_G = new RegExp(INLINE.source, "gu");
const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g;
const CHANNEL = /<#([A-Za-z0-9_-]{1,64})>/g;

/** チャンネルの ID → 名前（会話の画面で入れる） */
export const ChannelNames = createContext<(id: string) => string | undefined>(() => undefined);

type Block =
  | { kind: "code"; text: string }
  | { kind: "quote"; lines: string[] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[]; start: number }
  | { kind: "text"; lines: string[] };

/** 本文を行のまとまりに分ける */
export function parseBlocks(body: string): Block[] {
  const out: Block[] = [];
  const parts = body.split(/(```[\s\S]*?```)/);
  parts.forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 1) {
      out.push({ kind: "code", text: part.slice(3, -3).replace(/^\n/, "").replace(/\n$/, "") });
      return;
    }
    // コードの前後の改行は、コードのまとまりの区切りとして捨てる
    let text = part;
    if (i > 0) text = text.replace(/^\n/, "");
    if (i < parts.length - 1) text = text.replace(/\n$/, "");
    if (!text && i > 0) return;
    let cur: Block | null = null;
    for (const line of text.split("\n")) {
      const quote = /^>\s?(.*)$/.exec(line) ?? /^&gt;\s?(.*)$/.exec(line);
      const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
      const ol = /^\s*(\d{1,4})[.)]\s+(.*)$/.exec(line);
      if (quote) {
        if (cur?.kind !== "quote") out.push((cur = { kind: "quote", lines: [] }));
        cur.lines.push(quote[1]);
      } else if (ul) {
        if (cur?.kind !== "ul") out.push((cur = { kind: "ul", items: [] }));
        cur.items.push(ul[1]);
      } else if (ol) {
        if (cur?.kind !== "ol") out.push((cur = { kind: "ol", items: [], start: Number(ol[1]) || 1 }));
        cur.items.push(ol[2]);
      } else {
        if (cur?.kind !== "text") out.push((cur = { kind: "text", lines: [] }));
        cur.lines.push(line);
      }
    }
  });
  return out;
}

/** 絵文字だけの短いメッセージは大きく出す */
const JUMBO = /^\s*(?:\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*\s*){1,5}$/u;

export function MessageBody({ body, userById, me }: { body: string; userById: (id: string) => User | undefined; me: string }) {
  const channelName = useContext(ChannelNames);
  if (JUMBO.test(body)) return <span className="text-[32px] leading-tight">{body.trim()}</span>;
  const inline = (s: string) => renderInline(s, userById, me, channelName);
  return (
    <>
      {parseBlocks(body).map((b, i) => {
        switch (b.kind) {
          case "code":
            return (
              <pre key={i} className="my-1 rounded-md border border-c bg-soft px-3 py-2 text-[12.5px] font-mono whitespace-pre-wrap overflow-x-auto">
                {b.text}
              </pre>
            );
          case "quote":
            return (
              <blockquote key={i} className="my-0.5 border-l-[3px] border-[color-mix(in_srgb,currentColor_25%,transparent)] pl-3 text-soft">
                {b.lines.map((l, j) => (
                  <Fragment key={j}>
                    {j > 0 && "\n"}
                    {inline(l)}
                  </Fragment>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={i} className="my-0.5 list-disc pl-6 whitespace-normal">
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={i} start={b.start} className="my-0.5 list-decimal pl-6 whitespace-normal">
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it)}</li>
                ))}
              </ol>
            );
          default:
            return (
              <Fragment key={i}>
                {b.lines.map((l, j) => (
                  <Fragment key={j}>
                    {j > 0 && "\n"}
                    {inline(l)}
                  </Fragment>
                ))}
                {/* 次がリストなどのまとまりなら、改行は要らない */}
              </Fragment>
            );
        }
      })}
    </>
  );
}

function renderInline(s: string, userById: (id: string) => User | undefined, me: string, channelName: (id: string) => string | undefined): ReactNode {
  const parts = s.split(INLINE_G);
  return parts.map((part, i) => (!part ? null : i % 2 === 0 ? <Fragment key={i}>{part}</Fragment> : <Fragment key={i}>{token(part, userById, me, channelName)}</Fragment>));
}

function token(part: string, userById: (id: string) => User | undefined, me: string, channelName: (id: string) => string | undefined): ReactNode {
  if (part.startsWith("`")) return <code className="rounded border border-c bg-soft px-1 py-px text-[12.5px] font-mono text-[#c7254e] dark:text-[#ff8fa3]">{part.slice(1, -1)}</code>;
  if (part.startsWith("**")) return <strong>{part.slice(2, -2)}</strong>;
  if (part.startsWith("_")) return <em>{part.slice(1, -1)}</em>;
  if (part.startsWith("~~")) return <s>{part.slice(2, -2)}</s>;
  if (part.startsWith("~")) return <s>{part.slice(1, -1)}</s>;
  if (part.startsWith("<@")) {
    const id = part.slice(2, -1);
    const u = userById(id);
    return (
      <span className={clsx("rounded px-0.5 font-medium", id === me ? "bg-amber-200/70 dark:bg-amber-500/30" : "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200")}>
        @{u?.name ?? id}
      </span>
    );
  }
  if (part.startsWith("<#")) {
    const id = part.slice(2, -1);
    const name = channelName(id);
    return (
      <Link to={`/chat/${encodeURIComponent(id)}`} className="rounded px-0.5 font-medium bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200 hover:underline">
        #{name ?? id}
      </Link>
    );
  }
  if (part.startsWith("[")) {
    const m = /^\[([^\]]+)\]\((.+)\)$/.exec(part);
    if (m) return linkTo(m[2], m[1]);
  }
  return linkTo(part, part);
}

function linkTo(href: string, label: string): ReactNode {
  try {
    const url = new URL(href);
    if (url.origin === location.origin && workspaceIdFromPath(url.pathname) === currentWorkspaceId) {
      return <Link to={routePath(url.pathname) + url.search + url.hash} className="text-[var(--accent)] hover:underline break-all">{label}</Link>;
    }
  } catch {
    /* そのまま */
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] hover:underline break-all">
      {label}
    </a>
  );
}

/** 入力中の「@名前」「#チャンネル」を <@ID>・<#ID> にする（候補から選んだものだけ。長い名前から先に置き換える） */
export function encodeMentions(text: string, picked: Map<string, string>, channels?: Map<string, string>): string {
  let out = text;
  for (const [name, id] of [...picked.entries()].sort((a, b) => b[0].length - a[0].length)) out = out.split(`@${name}`).join(`<@${id}>`);
  for (const [name, id] of [...(channels ?? new Map<string, string>()).entries()].sort((a, b) => b[0].length - a[0].length)) out = out.split(`#${name}`).join(`<#${id}>`);
  return out;
}

/** 編集のとき: <@ID>・<#ID> を @名前・#チャンネル に戻す（戻した名前は picked / channels に入れる） */
export function decodeMentions(
  body: string,
  userById: (id: string) => User | undefined,
  picked: Map<string, string>,
  channelName?: (id: string) => string | undefined,
  channels?: Map<string, string>,
): string {
  return body
    .replace(MENTION, (_, id: string) => {
      const name = userById(id)?.name ?? id;
      picked.set(name, id);
      return `@${name}`;
    })
    .replace(CHANNEL, (_, id: string) => {
      const name = channelName?.(id) ?? id;
      channels?.set(name, id);
      return `#${name}`;
    });
}

/** 一覧用: サーバーが作った文字（メンションは名前にしてある）から、書式の記号を除く */
export function stripFormatting(text: string): string {
  return text
    .replace(/```/g, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/~~?([^~\n]+)~~?/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/^\s*(?:>|[-*•]|\d{1,4}[.)])\s+/gm, "");
}
