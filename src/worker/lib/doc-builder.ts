import * as Y from "yjs";
import { DOC_FRAGMENT } from "./yjs-index";

/** サーバー側で BlockNote 形式の初期本文を組み立てる（テンプレート用） */
/** 文字の一部（href があればリンクにする） */
export interface SeedRun {
  text: string;
  href?: string;
}

export type SeedBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string; runs?: SeedRun[] }
  | { type: "quote"; text: string }
  | { type: "bulletListItem"; text: string }
  | { type: "checkListItem"; text: string; checked?: boolean }
  | { type: "callout"; emoji: string; color?: string; text: string }
  | { type: "dialogue"; speaker: string; text: string; expression?: string }
  | { type: "direction"; text: string }
  | { type: "choice"; text: string; pageId: string; condition?: string }
  | { type: "databaseEmbed"; pageId: string }
  | { type: "boardEmbed"; pageId: string }
  | { type: "pageLink"; pageId: string }
  | { type: "embed"; url: string }
  | { type: "divider" }
  | { type: "toc" };

const TEXT_DEFAULTS = { backgroundColor: "default", textColor: "default", textAlignment: "left" } as const;

function contentElement(b: SeedBlock): Y.XmlElement {
  const el = new Y.XmlElement(b.type);
  const attrs: Record<string, string | number | boolean> = {};
  switch (b.type) {
    case "heading":
      Object.assign(attrs, TEXT_DEFAULTS, { level: b.level, isToggleable: false });
      break;
    case "paragraph":
    case "bulletListItem":
      Object.assign(attrs, TEXT_DEFAULTS);
      break;
    case "quote":
      Object.assign(attrs, { backgroundColor: "default", textColor: "default" });
      break;
    case "checkListItem":
      Object.assign(attrs, TEXT_DEFAULTS, { checked: !!b.checked });
      break;
    case "callout":
      Object.assign(attrs, { emoji: b.emoji, color: b.color ?? "gray" });
      break;
    case "dialogue":
      Object.assign(attrs, { speaker: b.speaker, characterId: "", expression: b.expression ?? "" });
      break;
    case "choice":
      Object.assign(attrs, { pageId: b.pageId, condition: b.condition ?? "" });
      break;
    case "databaseEmbed":
    case "boardEmbed":
    case "pageLink":
      Object.assign(attrs, { pageId: b.pageId });
      break;
    case "embed":
      Object.assign(attrs, { url: b.url, height: 0, folderView: "grid" });
      break;
  }
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  if (b.type === "paragraph" && b.runs?.length) {
    const t = new Y.XmlText();
    let at = 0;
    for (const run of b.runs) {
      if (!run.text) continue;
      t.insert(at, run.text, run.href ? { link: { href: run.href } } : {});
      at += run.text.length;
    }
    el.insert(0, [t]);
  } else if ("text" in b && b.text) {
    const t = new Y.XmlText();
    t.insert(0, b.text);
    el.insert(0, [t]);
  }
  return el;
}

/** 本文の末尾にブロックを足し、足したブロックの ID を返す */
export function appendBlocks(doc: Y.Doc, blocks: SeedBlock[]): string[] {
  const frag = doc.getXmlFragment(DOC_FRAGMENT);
  const ids: string[] = [];
  doc.transact(() => {
    let group = frag.get(0);
    if (!(group instanceof Y.XmlElement) || group.nodeName !== "blockGroup") {
      group = new Y.XmlElement("blockGroup");
      frag.insert(frag.length, [group]);
    }
    const containers = blocks.map((b) => {
      const c = new Y.XmlElement("blockContainer");
      const id = crypto.randomUUID();
      ids.push(id);
      c.setAttribute("id", id);
      c.insert(0, [contentElement(b)]);
      return c;
    });
    // 末尾が空の段落なら、その前に入れる（続けて書くための空行を最後に残す）
    const last = group.length ? group.get(group.length - 1) : null;
    const lastEmpty = last instanceof Y.XmlElement && isEmptyParagraph(last);
    group.insert(lastEmpty ? group.length - 1 : group.length, containers);
  });
  return ids;
}

function isEmptyParagraph(container: Y.XmlElement): boolean {
  if (container.length !== 1) return false;
  const content = container.get(0);
  if (!(content instanceof Y.XmlElement) || content.nodeName !== "paragraph") return false;
  return content.toArray().every((n) => n instanceof Y.XmlText && n.length === 0);
}

/** appendBlocks で足したブロックを消す（取り消し）。見つかった数を返す */
export function removeBlocks(doc: Y.Doc, ids: string[]): number {
  const want = new Set(ids);
  const group = doc.getXmlFragment(DOC_FRAGMENT).get(0);
  if (!(group instanceof Y.XmlElement) || group.nodeName !== "blockGroup") return 0;
  let removed = 0;
  doc.transact(() => {
    for (let i = group.length - 1; i >= 0; i--) {
      const c = group.get(i);
      if (c instanceof Y.XmlElement && want.has(String(c.getAttribute("id")))) {
        group.delete(i, 1);
        removed++;
      }
    }
  });
  return removed;
}

export function buildDoc(blocks: SeedBlock[]): Uint8Array {
  const doc = new Y.Doc();
  // 末尾に空行（続けて書けるように）
  appendBlocks(doc, [...blocks, { type: "paragraph", text: "" }]);
  return Y.encodeStateAsUpdate(doc);
}

/** AI から受け取った見出し・箇条書き・チェック項目も、エディタで編集できるブロックにする。 */
export function noteBlocks(content: string): SeedBlock[] {
  return content.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) return { type: "heading", level: heading[1].length as 1 | 2 | 3, text: heading[2] };
    const check = /^\s*[-*] \[([ xX])\]\s+(.+)$/.exec(line);
    if (check) return { type: "checkListItem", checked: check[1] !== " ", text: check[2] };
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    return bullet ? { type: "bulletListItem", text: bullet[1] } : { type: "paragraph", text: line };
  });
}

export type NoteEdit =
  | { kind: "append"; requestId: string; content: string; initial?: boolean }
  | { kind: "replace"; requestId: string; before: string; after: string }
  /** 組み立て済みのブロックを末尾に足す（取り込み用。Worker の中からだけ使う） */
  | { kind: "blocks"; requestId: string; blocks: SeedBlock[]; initial?: boolean }
  /** blocks で足したブロックを消す（取り消し用） */
  | { kind: "remove"; requestId: string; ids: string[] };

/** Find one exact passage in live text. Keep inline objects intact and retain the first character's marks. */
export function replaceUniqueText(doc: Y.Doc, before: string, after: string): boolean {
  type Run = { insert: unknown; attributes?: Record<string, unknown> };
  let match: { node: Y.XmlText; offset: number; attributes?: Run["attributes"] } | undefined;
  const pending = [...doc.getXmlFragment(DOC_FRAGMENT).toArray()];
  while (pending.length) {
    const node = pending.pop()!;
    if (node instanceof Y.XmlElement) {
      pending.push(...node.toArray());
    } else if (node instanceof Y.XmlText) {
      const runs = node.toDelta() as Run[];
      const value = runs.map((run) => typeof run.insert === "string" ? run.insert : "\uFFFC").join("");
      const offset = value.indexOf(before);
      if (offset < 0) continue;
      if (match || value.indexOf(before, offset + 1) >= 0) return false;
      let end = 0;
      const first = runs.find((run) => {
        end += typeof run.insert === "string" ? run.insert.length : 1;
        return offset < end;
      });
      match = { node, offset, attributes: first?.attributes };
    }
  }
  if (!match) return false;
  const { node, offset, attributes } = match;
  doc.transact(() => {
    node.delete(offset, before.length);
    if (after) node.insert(offset, after, attributes ?? {});
  });
  return true;
}
