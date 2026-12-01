import * as Y from "yjs";
import { DOC_FRAGMENT } from "./yjs-index";

/** サーバー側で BlockNote 形式の初期本文を組み立てる（テンプレート用） */
export type SeedBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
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
  if ("text" in b && b.text) {
    const t = new Y.XmlText();
    t.insert(0, b.text);
    el.insert(0, [t]);
  }
  return el;
}

export function appendBlocks(doc: Y.Doc, blocks: SeedBlock[]) {
  const frag = doc.getXmlFragment(DOC_FRAGMENT);
  doc.transact(() => {
    let group = frag.get(0);
    if (!(group instanceof Y.XmlElement) || group.nodeName !== "blockGroup") {
      group = new Y.XmlElement("blockGroup");
      frag.insert(frag.length, [group]);
    }
    const containers = blocks.map((b) => {
      const c = new Y.XmlElement("blockContainer");
      c.setAttribute("id", crypto.randomUUID());
      c.insert(0, [contentElement(b)]);
      return c;
    });
    group.insert(group.length, containers);
  });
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
  | { kind: "replace"; requestId: string; before: string; after: string };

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
