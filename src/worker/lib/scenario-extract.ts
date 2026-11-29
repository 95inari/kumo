import * as Y from "yjs";
import type { Translate } from "../i18n";

/**
 * 台本（シナリオ）の書き出し用ユーティリティ。
 * BlockNote の Yjs ドキュメント（XmlFragment "document-store"）から、セリフ・ト書き・選択肢などを順番に取り出す。
 * ここは純粋な関数だけにしておく（Node から単体テストする）。
 *
 * 構造: XmlFragment > blockGroup > blockContainer(id) > [ブロック本体(nodeName = type, props = 属性), blockGroup(子)?]
 */

export const SCRIPT_FRAGMENT = "document-store";

export type ScriptLineType = "dialogue" | "direction" | "choice" | "text" | "heading";

export interface ScriptLine {
  /** BlockNote のブロックID（ボイス収録・翻訳のキーにできる安定ID） */
  id: string;
  type: ScriptLineType;
  speaker: string;
  characterId: string;
  expression: string;
  text: string;
  targetPageId: string;
  condition: string;
}

export interface ExtractOptions {
  /** ページメンションのタイトルを最新に置き換える（無ければ保存時のタイトル） */
  resolvePageTitle?: (pageId: string) => string | undefined;
}

/** 本文として取り出すブロック（それ以外の画像・埋め込み・目次などは無視） */
const TEXT_BLOCKS = new Set(["paragraph", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "callout", "codeBlock"]);
/** ブロックを入れる入れ物（中身をたどる） */
const CONTAINERS = new Set(["blockGroup", "columnList", "column"]);

const str = (v: unknown): string => (v == null ? "" : typeof v === "string" ? v : String(v));

type YNode = Y.XmlElement | Y.XmlText | Y.XmlHook;

/** インライン要素のテキスト（改行・メンション・ページリンクを含む） */
function inlineText(el: Y.XmlElement, opts: ExtractOptions): string {
  let out = "";
  const visit = (node: YNode | unknown) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown }[]) {
        if (typeof op.insert === "string") out += op.insert;
        else visit(op.insert);
      }
      return;
    }
    if (!(node instanceof Y.XmlElement)) return;
    switch (node.nodeName) {
      case "hardBreak":
        out += "\n";
        return;
      case "mention":
        out += "@" + str(node.getAttribute("name"));
        return;
      case "pageMention": {
        const id = str(node.getAttribute("pageId"));
        const fresh = id ? opts.resolvePageTitle?.(id) : undefined;
        out += fresh ?? str(node.getAttribute("title"));
        return;
      }
    }
    for (const child of node.toArray()) visit(child);
  };
  for (const child of el.toArray()) visit(child);
  return out;
}

/** 表は1行ずつ「セル | セル」のテキストにする */
function tableText(el: Y.XmlElement, opts: ExtractOptions): string[] {
  const rows: string[] = [];
  const walk = (node: Y.XmlElement) => {
    if (node.nodeName === "tableRow") {
      const cells = node
        .toArray()
        .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
        .map((cell) => cellText(cell, opts).replace(/\s*\n\s*/g, " ").trim());
      if (cells.some(Boolean)) rows.push(cells.join(" | "));
      return;
    }
    for (const c of node.toArray()) if (c instanceof Y.XmlElement) walk(c);
  };
  walk(el);
  return rows;
}
function cellText(cell: Y.XmlElement, opts: ExtractOptions): string {
  // tableCell > tableParagraph > テキスト
  const parts = cell.toArray().map((c) => (c instanceof Y.XmlElement ? inlineText(c, opts) : c instanceof Y.XmlText ? c.toString() : ""));
  return parts.join("\n");
}

const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();

/** 1つのドキュメントから台本の行を順番に取り出す */
export function extractScript(doc: Y.Doc, opts: ExtractOptions = {}): ScriptLine[] {
  const lines: ScriptLine[] = [];
  const blank = (id: string, type: ScriptLineType): ScriptLine => ({
    id,
    type,
    speaker: "",
    characterId: "",
    expression: "",
    text: "",
    targetPageId: "",
    condition: "",
  });

  const block = (container: Y.XmlElement) => {
    const id = str(container.getAttribute("id"));
    const children = container.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
    const content = children.find((c) => !CONTAINERS.has(c.nodeName));
    if (content) {
      const type = content.nodeName;
      const attr = (k: string) => str(content.getAttribute(k));
      if (type === "dialogue") {
        const text = clean(inlineText(content, opts));
        if (text) lines.push({ ...blank(id, "dialogue"), speaker: attr("speaker").trim(), characterId: attr("characterId"), expression: attr("expression").trim(), text });
      } else if (type === "direction") {
        const text = clean(inlineText(content, opts));
        if (text) lines.push({ ...blank(id, "direction"), text });
      } else if (type === "choice") {
        const text = clean(inlineText(content, opts));
        const targetPageId = attr("pageId");
        const condition = attr("condition").trim();
        if (text || targetPageId) lines.push({ ...blank(id, "choice"), text, targetPageId, condition });
      } else if (type === "heading") {
        const text = clean(inlineText(content, opts));
        if (text) lines.push({ ...blank(id, "heading"), text });
      } else if (type === "table") {
        tableText(content, opts).forEach((text, i) => lines.push({ ...blank(i ? `${id}:${i}` : id, "text"), text }));
      } else if (TEXT_BLOCKS.has(type)) {
        const text = clean(inlineText(content, opts));
        if (text) lines.push({ ...blank(id, "text"), text });
      }
    }
    // 子ブロック（インデント）も文書順に
    for (const c of children) if (c !== content) walk(c);
  };

  const walk = (node: YNode) => {
    if (!(node instanceof Y.XmlElement)) return;
    if (node.nodeName === "blockContainer") return block(node);
    if (CONTAINERS.has(node.nodeName)) for (const c of node.toArray()) walk(c as YNode);
  };

  for (const c of doc.getXmlFragment(SCRIPT_FRAGMENT).toArray()) walk(c as YNode);
  return lines;
}

/** ページメンション・選択肢の分岐先など、タイトルを引くべきページID */
export function collectPageRefs(doc: Y.Doc): { pageIds: string[]; characterIds: string[] } {
  const pageIds = new Set<string>();
  const characterIds = new Set<string>();
  const visit = (node: unknown) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown }[]) if (typeof op.insert !== "string") visit(op.insert);
      return;
    }
    if (!(node instanceof Y.XmlElement)) return;
    if (node.nodeName === "pageMention" || node.nodeName === "choice") {
      const id = str(node.getAttribute("pageId"));
      if (id) pageIds.add(id);
    }
    if (node.nodeName === "dialogue") {
      const id = str(node.getAttribute("characterId"));
      if (id) characterIds.add(id);
    }
    for (const c of node.toArray()) visit(c);
  };
  for (const c of doc.getXmlFragment(SCRIPT_FRAGMENT).toArray()) visit(c);
  return { pageIds: [...pageIds], characterIds: [...characterIds] };
}

// ---------- 書き出し ----------
export interface SceneScript {
  id: string;
  title: string;
  lines: ScriptLine[];
  /** フロー（次のシーン）リレーションの行き先（同じデータベースの行） */
  next?: string[];
}

export interface ExportRow {
  sceneId: string;
  scene: string;
  /** シーン内の通し番号（1始まり。話者で絞っても元の番号のまま） */
  index: number;
  lineId: string;
  type: ScriptLineType;
  speaker: string;
  characterId: string;
  expression: string;
  text: string;
  targetPageId: string;
  targetTitle: string;
  condition: string;
}

export interface FilterOptions {
  /** 話者名で絞る（ボイス収録用の台本） */
  speaker?: string;
  /** キャラクター（行ID）で絞る */
  characterId?: string;
}

/** キャラクターID → 現在の名前で話者名を揃える（DBで名前を変えたときに追従） */
export function applyCharacterNames(scenes: SceneScript[], nameOf: (characterId: string) => string | undefined): SceneScript[] {
  return scenes.map((s) => ({
    ...s,
    lines: s.lines.map((l) => {
      if (l.type !== "dialogue" || !l.characterId) return l;
      const n = nameOf(l.characterId)?.trim();
      return n ? { ...l, speaker: n } : l;
    }),
  }));
}

export function matchesFilter(line: ScriptLine, f: FilterOptions): boolean {
  const sp = f.speaker?.trim();
  const ch = f.characterId?.trim();
  if (!sp && !ch) return true;
  if (line.type !== "dialogue") return false;
  if (ch && line.characterId === ch) return true;
  if (sp && line.speaker === sp) return true;
  return false;
}

/** シーンごとの行 → 表の行（番号・分岐先タイトルを付ける） */
export function toExportRows(scenes: SceneScript[], f: FilterOptions = {}, titleOf: (pageId: string) => string | undefined = () => undefined): ExportRow[] {
  const out: ExportRow[] = [];
  for (const s of scenes) {
    s.lines.forEach((l, i) => {
      if (!matchesFilter(l, f)) return;
      out.push({
        sceneId: s.id,
        scene: s.title,
        index: i + 1,
        lineId: l.id,
        type: l.type,
        speaker: l.speaker,
        characterId: l.characterId,
        expression: l.expression,
        text: l.text,
        targetPageId: l.targetPageId,
        targetTitle: l.targetPageId ? (titleOf(l.targetPageId) ?? "") : "",
        condition: l.condition,
      });
    });
  }
  return out;
}

/** 列（label: 見出し（書き出す人の言語）, en: 機械向けの英語のキー） */
const columns = (t: Translate): { key: keyof ExportRow; label: string; en: string }[] => [
  { key: "sceneId", label: t("シーンID"), en: "sceneId" },
  { key: "scene", label: t("シーン"), en: "scene" },
  { key: "index", label: t("番号"), en: "index" },
  { key: "type", label: t("種類"), en: "type" },
  { key: "speaker", label: t("話者"), en: "speaker" },
  { key: "expression", label: t("表情・演出"), en: "expression" },
  { key: "text", label: t("テキスト"), en: "text" },
  { key: "targetPageId", label: t("分岐先ID"), en: "targetPageId" },
  { key: "targetTitle", label: t("分岐先"), en: "targetTitle" },
  { key: "condition", label: t("条件"), en: "condition" },
  { key: "characterId", label: t("キャラクターID"), en: "characterId" },
  { key: "lineId", label: t("行ID"), en: "lineId" },
];

export const typeLabels = (t: Translate): Record<ScriptLineType, string> => ({
  dialogue: t("セリフ"),
  direction: t("ト書き"),
  choice: t("選択肢"),
  text: t("本文"),
  heading: t("見出し"),
});

/**
 * CSV/TSV の1フィールド。
 * - 区切り文字・引用符・改行を含むときは "..." で囲み、" は "" にする（RFC 4180）
 * - sanitize: 表計算ソフトで数式として実行されないよう、= + - @ で始まる文字列の先頭に ' を付ける
 */
export function delimitedField(value: string | number, delimiter: string, sanitize = true): string {
  if (typeof value === "number") return String(value);
  let s = value.replace(/\r\n?/g, "\n");
  if (sanitize && /^[=+\-@\t]/.test(s)) s = "'" + s;
  if (s.includes('"') || s.includes(delimiter) || s.includes("\n") || s.includes("\r")) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export interface DelimitedOptions {
  delimiter: "," | "\t";
  /** "ja": 見出しと種類を書き出す人の言語で（t の言語）, "en": 機械向けの英語のキー・値のまま */
  header?: "ja" | "en";
  /** 先頭に UTF-8 BOM（Excel で文字化けしないように） */
  bom?: boolean;
  sanitize?: boolean;
}

/** Excel / Google スプレッドシートで開ける CSV・TSV（CRLF 区切り） */
export function toDelimited(t: Translate, rows: ExportRow[], o: DelimitedOptions): string {
  const header = o.header ?? "ja";
  const sanitize = o.sanitize ?? true;
  const cols = columns(t);
  const labels = typeLabels(t);
  const lines = [cols.map((c) => delimitedField(header === "en" ? c.en : c.label, o.delimiter, false)).join(o.delimiter)];
  for (const r of rows) {
    lines.push(
      cols.map((c) => {
        const v = r[c.key];
        if (c.key === "type" && header === "ja") return delimitedField(labels[r.type] ?? r.type, o.delimiter, false);
        return delimitedField(v, o.delimiter, sanitize);
      }).join(o.delimiter),
    );
  }
  return (o.bom === false ? "" : "\ufeff") + lines.join("\r\n") + "\r\n";
}

export interface EngineJson {
  version: 1;
  exportedAt: string;
  source: { type: "page" | "database"; id: string; title: string };
  filter: { speaker: string; characterId: string };
  scenes: {
    id: string;
    title: string;
    next: string[];
    lines: {
      id: string;
      sceneId: string;
      scene: string;
      index: number;
      type: ScriptLineType;
      speaker: string;
      characterId: string;
      expression: string;
      text: string;
      targetPageId: string;
      targetTitle: string;
      condition: string;
    }[];
  }[];
}

/** ゲームエンジン（Unity の JsonUtility など）向け。null を使わず、全フィールドを常に出す */
export function toEngineJson(
  scenes: SceneScript[],
  source: EngineJson["source"],
  f: FilterOptions = {},
  titleOf: (pageId: string) => string | undefined = () => undefined,
  now = new Date(),
): EngineJson {
  return {
    version: 1,
    exportedAt: now.toISOString(),
    source,
    filter: { speaker: f.speaker?.trim() ?? "", characterId: f.characterId?.trim() ?? "" },
    scenes: scenes.map((s) => ({
      id: s.id,
      title: s.title,
      next: s.next ?? [],
      lines: s.lines
        .map((l, i) => ({
          id: l.id,
          sceneId: s.id,
          scene: s.title,
          index: i + 1,
          type: l.type,
          speaker: l.speaker,
          characterId: l.characterId,
          expression: l.expression,
          text: l.text,
          targetPageId: l.targetPageId,
          targetTitle: l.targetPageId ? (titleOf(l.targetPageId) ?? "") : "",
          condition: l.condition,
        }))
        .filter((_, i) => matchesFilter(s.lines[i], f)),
    })),
  };
}

export interface SpeakerStat {
  name: string;
  characterId: string;
  lines: number;
  /** 空白を除いた文字数 */
  chars: number;
}

/** 話者ごとのセリフ数・文字数（多い順） */
export function speakerStats(scenes: SceneScript[]): SpeakerStat[] {
  const map = new Map<string, SpeakerStat>();
  for (const s of scenes)
    for (const l of s.lines) {
      if (l.type !== "dialogue" || !l.speaker) continue;
      const cur = map.get(l.speaker) ?? { name: l.speaker, characterId: "", lines: 0, chars: 0 };
      cur.lines++;
      cur.chars += l.text.replace(/\s/g, "").length;
      if (!cur.characterId && l.characterId) cur.characterId = l.characterId;
      map.set(l.speaker, cur);
    }
  return [...map.values()].sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name, "ja"));
}

// ---------- ダウンロード用ヘッダー ----------
/** ファイル名に使えない文字を除く */
export function safeFileName(name: string, fallback = "scenario"): string {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return s || fallback;
}

/** UTF-8 のファイル名つき Content-Disposition（RFC 6266 / 5987） */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
