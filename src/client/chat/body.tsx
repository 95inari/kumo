import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import clsx from "clsx";
import type { User } from "../../shared/types";

/**
 * メッセージの本文を表示用にする。
 *   ```コード```・`コード`・**太字**・URL・<@ユーザーID>（メンション）に対応。改行はそのまま。
 */
const TOKEN = /(```[\s\S]*?```|`[^`\n]+`|\*\*[^*\n]+\*\*|<@[A-Za-z0-9_-]{1,64}>|https?:\/\/[^\s<>"'）)」』]+)/g;

export function MessageBody({ body, userById, me }: { body: string; userById: (id: string) => User | undefined; me: string }) {
  const parts = body.split(TOKEN);
  return (
    <>
      {parts.map((part, i) => {
        if (!part) return null;
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        return <Fragment key={i}>{token(part, userById, me)}</Fragment>;
      })}
    </>
  );
}

function token(part: string, userById: (id: string) => User | undefined, me: string): ReactNode {
  if (part.startsWith("```")) {
    return <pre className="my-1 rounded-md bg-soft px-3 py-2 text-[12.5px] font-mono whitespace-pre-wrap overflow-x-auto">{part.slice(3, -3).replace(/^\n/, "")}</pre>;
  }
  if (part.startsWith("`")) return <code className="rounded bg-soft px-1 py-0.5 text-[12.5px] font-mono">{part.slice(1, -1)}</code>;
  if (part.startsWith("**")) return <strong>{part.slice(2, -2)}</strong>;
  if (part.startsWith("<@")) {
    const id = part.slice(2, -1);
    const u = userById(id);
    return (
      <span className={clsx("rounded px-0.5 font-medium", id === me ? "bg-amber-200/70 dark:bg-amber-500/30" : "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200")}>
        @{u?.name ?? id}
      </span>
    );
  }
  try {
    const url = new URL(part);
    if (url.origin === location.origin) return <Link to={url.pathname + url.search} className="text-[var(--accent)] hover:underline break-all">{part}</Link>;
  } catch {
    /* そのまま */
  }
  return (
    <a href={part} target="_blank" rel="noreferrer noopener" className="text-[var(--accent)] hover:underline break-all">
      {part}
    </a>
  );
}

/** 入力中の「@名前」を <@ID> にする（候補から選んだ名前だけ。長い名前から先に置き換える） */
export function encodeMentions(text: string, picked: Map<string, string>): string {
  let out = text;
  for (const [name, id] of [...picked.entries()].sort((a, b) => b[0].length - a[0].length)) {
    out = out.split(`@${name}`).join(`<@${id}>`);
  }
  return out;
}

/** 編集のとき: <@ID> を @名前 に戻す（戻した名前は picked に入れる） */
export function decodeMentions(body: string, userById: (id: string) => User | undefined, picked: Map<string, string>): string {
  return body.replace(/<@([A-Za-z0-9_-]{1,64})>/g, (_, id: string) => {
    const name = userById(id)?.name ?? id;
    picked.set(name, id);
    return `@${name}`;
  });
}
