import { resolvePath, splitName, type NotionModel } from "./notion";

/** Notion の Markdown を Kumo 向けに整える（リンク・画像・コールアウト・行プロパティ） */

export interface PrepareContext {
  model: NotionModel;
  /** 取り込み元 → 新しいページID */
  newIdOf: (notionPathOrId: string) => string | null;
  /** ZIP 内のファイルをアップロードして URL を返す（失敗時 null） */
  upload: (zipPath: string) => Promise<string | null>;
}

const CALLOUT = "⁣CALLOUT:";

/** 先頭の「# タイトル」と、行ページのプロパティ行（「名前: 値」が続く部分）を取り除く */
export function stripHeader(md: string, isRow: boolean): string {
  const lines = md.replace(/^﻿/, "").split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (/^#\s+/.test(lines[i] ?? "")) i++;
  if (isRow) {
    let j = i;
    while (j < lines.length && !lines[j].trim()) j++;
    let k = j;
    while (k < lines.length && /^[^\s:#>*\-|`][^:\n]{0,80}: ?.*$/.test(lines[k]) && !/^https?:/.test(lines[k])) k++;
    if (k > j) i = k;
  }
  return lines.slice(i).join("\n").replace(/^\s+/, "");
}

/** Notion のリンク先（相対パス / notion.so URL）を取り込んだページに解決する */
function resolveTarget(ctx: PrepareContext, fromPath: string, href: string): string | null {
  if (/^https?:\/\/(www\.)?notion\.so\//i.test(href)) {
    const id = href.match(/([0-9a-f]{32})(?:[?#].*)?$/i)?.[1]?.toLowerCase();
    return id ? ctx.newIdOf(id) : null;
  }
  if (/^[a-z]+:/i.test(href)) return null;
  const path = resolvePath(fromPath, href);
  const direct = ctx.newIdOf(path);
  if (direct) return direct;
  // _all.csv と通常の .csv のどちらのリンクでも
  const alt = path.replace(/_all\.csv$/i, ".csv");
  const viaAlt = ctx.newIdOf(alt);
  if (viaAlt) return viaAlt;
  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.(md|csv)$/i, "");
  const id = splitName(base).id;
  return id ? ctx.newIdOf(id) : null;
}

export async function prepareMarkdown(md: string, fromPath: string, isRow: boolean, ctx: PrepareContext): Promise<string> {
  let body = stripHeader(md, isRow);

  // <aside>…</aside>（コールアウト）→ 目印つきの引用にしておき、あとでコールアウトブロックへ
  body = body.replace(/<aside>\s*([\s\S]*?)\s*<\/aside>/g, (_m, inner: string) => {
    const t = inner
      .replace(/<img[^>]*>/g, "")
      .replace(/<\/?[^>]+>/g, "")
      .trim();
    const emoji = t.match(/^(\p{Extended_Pictographic}️?(?:‍\p{Extended_Pictographic}️?)*)\s*/u);
    const rest = emoji ? t.slice(emoji[0].length) : t;
    const lines = rest.split(/\r?\n/).filter((l) => l.trim());
    return `\n> ${CALLOUT}${emoji?.[1] ?? "💡"} ${lines.join(" ")}\n`;
  });

  // 画像・リンク
  const re = /(!?)\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g;
  const matches = [...body.matchAll(re)];
  const replacements = new Map<string, string>();
  for (const m of matches) {
    const [whole, bang, label, href] = m;
    if (replacements.has(whole)) continue;
    if (bang) {
      if (/^(https?:|data:)/i.test(href)) continue;
      const url = await ctx.upload(resolvePath(fromPath, href));
      if (url) replacements.set(whole, `![${label}](${url})`);
      continue;
    }
    const target = resolveTarget(ctx, fromPath, href);
    if (target) {
      replacements.set(whole, `[${label}](/p/${target})`);
      continue;
    }
    // ZIP に含まれるファイル（PDF など）へのリンクはアップロード
    if (!/^[a-z]+:/i.test(href) && !href.startsWith("#")) {
      const p = resolvePath(fromPath, href);
      if (ctx.model.entries.has(p) && !/\.(md|csv)$/i.test(p)) {
        const url = await ctx.upload(p);
        if (url) replacements.set(whole, `[${label}](${url})`);
      }
    }
  }
  for (const [from, to] of replacements) body = body.split(from).join(to);
  return body;
}

// ---------- BlockNote ブロックの後処理 ----------
interface AnyBlock {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: AnyBlock[];
}

const inlineText = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((c: { type?: string; text?: string; content?: unknown }) => (c.type === "text" ? (c.text ?? "") : c.type === "link" ? inlineText(c.content) : ""))
        .join("")
    : "";

/** 1行まるごとページ/DB へのリンクならブロック（サブページ・DB 埋め込み）にする。コールアウトの目印も変換 */
export function postProcessBlocks(blocks: AnyBlock[], kindOf: (pageId: string) => "doc" | "database" | "board" | null): AnyBlock[] {
  const out: AnyBlock[] = [];
  for (const b of blocks) {
    const children = b.children?.length ? postProcessBlocks(b.children, kindOf) : [];
    if (b.type === "paragraph" && Array.isArray(b.content)) {
      const items = (b.content as { type: string; href?: string; text?: string }[]).filter((c) => !(c.type === "text" && !c.text?.trim()));
      if (items.length === 1 && items[0].type === "link" && /^\/p\/[\w-]+$/.test(items[0].href ?? "")) {
        const pageId = items[0].href!.slice(3);
        const kind = kindOf(pageId);
        if (kind === "database") {
          out.push({ type: "databaseEmbed", props: { pageId } }, ...children);
          continue;
        }
        if (kind) {
          out.push({ type: "pageLink", props: { pageId } }, ...children);
          continue;
        }
      }
    }
    if (b.type === "quote" && inlineText(b.content).startsWith(CALLOUT)) {
      const t = inlineText(b.content).slice(CALLOUT.length);
      const emoji = t.match(/^(\S+)\s*/);
      out.push({ type: "callout", props: { emoji: emoji?.[1] ?? "💡", color: "gray" }, content: t.slice(emoji?.[0].length ?? 0), children });
      continue;
    }
    out.push({ ...b, children });
  }
  return out;
}
