import * as Y from "yjs";

export const DOC_FRAGMENT = "document-store";

export interface DocIndex {
  text: string;
  /** 本文の文字数（空白・改行・話者名などの付加情報を除く） */
  charCount: number;
  pageLinks: string[];
  userMentions: string[];
}

/** BlockNote の Yjs ドキュメントから検索用テキスト・ページリンク・メンションを抽出 */
export function indexDoc(doc: Y.Doc, mode: "search" | "read" = "search"): DocIndex {
  const frag = doc.getXmlFragment(DOC_FRAGMENT);
  const lines: string[] = [];
  const pageLinks = new Set<string>();
  const userMentions = new Set<string>();
  let current = "";
  let charCount = 0;

  const visit = (node: Y.XmlElement | Y.XmlText | Y.XmlHook) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown; attributes?: { link?: { href?: string } } }[]) {
        if (typeof op.insert === "string") {
          const href = mode === "read" && op.attributes?.link?.href;
          current += href ? `[${op.insert}](${href})` : op.insert;
          charCount += op.insert.replace(/\s/g, "").length;
        }
        else if (op.insert instanceof Y.XmlElement) visit(op.insert);
      }
      return;
    }
    if (node instanceof Y.XmlElement) {
      const name = node.nodeName;
      if (mode === "read") {
        if (name === "blockGroup" && current.trim()) {
          lines.push(current.trim());
          current = "";
        }
        if (name === "heading") current += "#".repeat(Math.min(6, Math.max(1, Number(node.getAttribute("level")) || 1))) + " ";
        if (name === "bulletListItem") current += "- ";
        if (name === "numberedListItem") current += "1. ";
        if (name === "checkListItem") current += String(node.getAttribute("checked")) === "true" ? "- [x] " : "- [ ] ";
        if (name === "quote") current += "> ";
      }
      if (name === "pageMention" || name === "pageLink" || name === "boardEmbed" || name === "databaseEmbed" || name === "choice") {
        const id = node.getAttribute("pageId");
        if (typeof id === "string" && id) pageLinks.add(id);
        const title = node.getAttribute("title");
        if (typeof title === "string") current += title;
      }
      if (name === "embed") {
        const u = node.getAttribute("url");
        if (typeof u === "string" && u) current += " " + u + " ";
      }
      if (name === "dialogue") {
        const speaker = node.getAttribute("speaker");
        if (typeof speaker === "string" && speaker) current += speaker + "「"; // i18n-ignore（検索用の本文）
      }
      if (name === "mention") {
        const id = node.getAttribute("userId");
        if (typeof id === "string" && id) userMentions.add(id);
        const label = node.getAttribute("name");
        if (typeof label === "string") current += "@" + label;
      }
      for (const child of node.toArray()) visit(child as Y.XmlElement | Y.XmlText);
      if (name === "blockContainer" || name === "tableCell" || name === "tableHeader") {
        if (current.trim()) lines.push(current.trim());
        current = "";
      }
    }
  };
  for (const child of frag.toArray()) visit(child as Y.XmlElement | Y.XmlText);
  if (current.trim()) lines.push(current.trim());
  const text = lines.join("\n");
  return { text: mode === "read" ? text : text.slice(0, 200_000), charCount, pageLinks: [...pageLinks], userMentions: [...userMentions] };
}

/** スナップショットの本文で現在の本文を置き換える（コメントは残す）。クライアントには通常の更新として届く */
export function restoreFragment(target: Y.Doc, snapshot: Uint8Array) {
  const old = new Y.Doc();
  Y.applyUpdate(old, snapshot);
  const src = old.getXmlFragment(DOC_FRAGMENT);
  const dst = target.getXmlFragment(DOC_FRAGMENT);
  target.transact(() => {
    if (dst.length) dst.delete(0, dst.length);
    const nodes = src.toArray().map((n) => (n as Y.XmlElement | Y.XmlText).clone());
    if (nodes.length) dst.insert(0, nodes);
  }, "restore");
}

/** 別ドキュメントの本文を空のドキュメントへコピー（複製・テンプレート用） */
export function copyFragmentInto(target: Y.Doc, source: Uint8Array) {
  restoreFragment(target, source);
}
