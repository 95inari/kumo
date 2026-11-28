import { createExtension, getBlockInfoFromSelection, type BlockNoteEditor } from "@blocknote/core";
import {
  acceptSpeakerPrefix,
  alternateBefore,
  dialogueEntries,
  getEditorCharacters,
  hasScenarioBlocks,
  withCurrentNames,
  recentSpeakers,
  requestPicker,
  SPEAKER_PREFIX,
  type PMNodeLike,
  type SpeakerRef,
} from "./speakers";

/**
 * 台本を速く書くためのキーボード操作（BlockNote のブロック拡張）
 * - セリフの行末で Enter: 次のセリフ行を作り、話者は「直前の相手」（会話は交互に進む）
 *   行の途中で Enter: 同じ話者のまま2行に分ける / 空の行で Enter: 通常の段落に戻す（experimental_keyboard）
 * - Tab / Shift+Tab: 話者を最近の話者・キャラクターで切り替える（候補がなければ話者ピッカーを開く）
 * - 空のセリフ行で Backspace: 通常の段落に戻す（BlockNote の resetsTo の既定）
 * - 段落の先頭で「名前「」「名前：」: その話者のセリフに変換（直後の Backspace で元に戻る）
 * - 選択肢で Tab: 分岐先ピッカーを開く
 * IME 変換中のキーは ProseMirror が handleKeyDown に渡さないが、念のためここでも確認する。
 */

type AnyEditor = BlockNoteEditor<any, any, any>;

const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
const docOf = (editor: AnyEditor) => editor.prosemirrorState.doc as unknown as PMNodeLike;
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const newBlockId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => ((c === "x" ? Math.random() * 16 : (Math.random() * 4) | 8) | 0).toString(16));

export function dialogueEnter(editor: AnyEditor, event: KeyboardEvent): boolean {
  if (composing(event)) return false;
  const state = editor.prosemirrorState;
  const sel = state.selection;
  if (!sel.empty) return false;
  const info = getBlockInfoFromSelection(state);
  if (!info.hasContent || info.blockNoteType !== "dialogue" || info.isContentEmpty) return false;
  // 行頭の Enter は既定（上に空行を入れる）
  if (sel.from <= info.contentStart || sel.from > info.contentEnd) return false;
  const attrs = info.content.node.attrs as Record<string, unknown>;
  let next: SpeakerRef = { speaker: str(attrs.speaker), characterId: str(attrs.characterId) };
  if (sel.from === info.contentEnd) {
    const chars = getEditorCharacters(editor);
    const [cur] = withCurrentNames([next], chars);
    next =
      alternateBefore(withCurrentNames(dialogueEntries(docOf(editor)), chars), info.content.beforePos, cur.speaker) ??
      chars.scene.find((c) => c.speaker && c.speaker !== cur.speaker) ?? { speaker: "", characterId: "" };
  }
  const blockType = info.block.node.type;
  const contentType = info.content.node.type;
  editor.transact((tr) => {
    tr.split(sel.from, 2, [
      // ID は BlockNote の UniqueID でも振られるが、表示前（ヘッドレス）でも一意になるようここで付ける
      { type: blockType, attrs: { id: newBlockId() } },
      { type: contentType, attrs: { ...attrs, speaker: next.speaker, characterId: next.characterId, expression: "" } },
    ]);
    tr.scrollIntoView();
  });
  return true;
}

export function cycleSpeaker(editor: AnyEditor, event: KeyboardEvent, dir: 1 | -1): boolean {
  if (composing(event)) return false;
  const state = editor.prosemirrorState;
  const info = getBlockInfoFromSelection(state);
  if (!info.hasContent || info.blockNoteType !== "dialogue") return false;
  const id = str(info.block.node.attrs.id);
  const attrs = info.content.node.attrs as Record<string, unknown>;
  const chars = getEditorCharacters(editor);
  const list = recentSpeakers(withCurrentNames(dialogueEntries(docOf(editor)), chars), info.content.beforePos, [...chars.scene, ...chars.all]);
  const [me] = withCurrentNames([{ speaker: str(attrs.speaker).trim(), characterId: str(attrs.characterId) }], chars);
  const cur = list.findIndex((s) => (me.characterId && s.characterId === me.characterId) || s.speaker === me.speaker);
  if (!list.length || (list.length === 1 && cur === 0)) {
    requestPicker("speaker", id);
    return true;
  }
  const idx = cur < 0 ? (dir > 0 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length;
  const pick = list[idx];
  const pos = info.content.beforePos;
  editor.transact((tr) => {
    tr.setNodeMarkup(pos, undefined, { ...attrs, speaker: pick.speaker, characterId: pick.characterId });
  });
  return true;
}

/** 「名前「」「名前：」→ その話者のセリフ（変換しないときは undefined） */
export function speakerPrefixReplace(editor: AnyEditor, match: RegExpMatchArray) {
  const state = editor.prosemirrorState;
  const info = getBlockInfoFromSelection(state);
  if (!info.hasContent) return undefined;
  const type = info.blockNoteType;
  if (type !== "paragraph" && type !== "dialogue") return undefined;
  const name = match[1].trim();
  const trigger = match[2];
  const doc = docOf(editor);
  const chars = getEditorCharacters(editor);
  const entries = withCurrentNames(dialogueEntries(doc), chars);
  const known = new Map<string, string>();
  for (const c of [...chars.scene, ...chars.all]) if (c.speaker && !known.has(c.speaker)) known.set(c.speaker, c.characterId);
  for (const e of entries) if (e.speaker && !known.has(e.speaker)) known.set(e.speaker, e.characterId);
  if (!acceptSpeakerPrefix(name, trigger, new Set(known.keys()), entries.length > 0 || hasScenarioBlocks(doc))) return undefined;
  const expression = type === "dialogue" ? str((info.content.node.attrs as Record<string, unknown>).expression) : "";
  return { type: "dialogue" as const, props: { speaker: name, characterId: known.get(name) ?? "", expression } };
}

export const dialogueKeyboard = createExtension({
  key: "kumo-scenario-dialogue",
  keyboardShortcuts: {
    Enter: ({ editor, event }) => dialogueEnter(editor, event),
    Tab: ({ editor, event }) => cycleSpeaker(editor, event, 1),
    "Shift-Tab": ({ editor, event }) => cycleSpeaker(editor, event, -1),
  },
  inputRules: [{ find: SPEAKER_PREFIX, replace: ({ match, editor }) => speakerPrefixReplace(editor, match) }],
});

export const choiceKeyboard = createExtension({
  key: "kumo-scenario-choice",
  keyboardShortcuts: {
    Tab: ({ editor, event }) => {
      if (composing(event)) return false;
      const info = getBlockInfoFromSelection(editor.prosemirrorState);
      if (!info.hasContent || info.blockNoteType !== "choice") return false;
      requestPicker("target", str(info.block.node.attrs.id));
      return true;
    },
  },
});
