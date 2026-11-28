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

export function buildDoc(blocks: SeedBlock[]): Uint8Array {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment(DOC_FRAGMENT);
  doc.transact(() => {
    const group = new Y.XmlElement("blockGroup");
    const containers = blocks.map((b) => {
      const c = new Y.XmlElement("blockContainer");
      c.setAttribute("id", crypto.randomUUID());
      c.insert(0, [contentElement(b)]);
      return c;
    });
    // 末尾に空行（続けて書けるように）
    const tail = new Y.XmlElement("blockContainer");
    tail.setAttribute("id", crypto.randomUUID());
    const p = new Y.XmlElement("paragraph");
    for (const [k, v] of Object.entries(TEXT_DEFAULTS)) p.setAttribute(k, v);
    tail.insert(0, [p]);
    group.insert(0, [...containers, tail]);
    frag.insert(0, [group]);
  });
  return Y.encodeStateAsUpdate(doc);
}
