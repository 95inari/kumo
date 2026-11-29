/**
 * 話者まわりの小さな部品（色・文書内の話者の一覧・ポップオーバーを開く合図）。
 * キーボード操作（keys.ts）・スラッシュメニュー・ブロックの表示から共通で使う。
 * ※ schema.tsx と循環しないよう、ここではエディタ関連の値を import しない。
 */

export interface SpeakerRef {
  speaker: string;
  characterId: string;
}
export interface DialogueEntry extends SpeakerRef {
  /** dialogue ノードの位置（文書順の比較に使う） */
  pos: number;
  id: string;
}

/** ProseMirror のノード（必要な分だけ） */
export interface PMNodeLike {
  type: { name: string };
  attrs: Record<string, unknown>;
  isTextblock: boolean;
  descendants(f: (node: PMNodeLike, pos: number, parent: PMNodeLike | null) => boolean | void): void;
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

// ---------- 色 ----------
const HUES = [4, 24, 40, 84, 142, 168, 190, 210, 232, 258, 284, 318];
/** 名前から決まる安定した色相（FNV-1a） */
export function speakerHue(name: string): number {
  let h = 0x811c9dc5;
  for (const ch of name.trim()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return HUES[(h >>> 0) % HUES.length];
}

// ---------- 文書内の話者 ----------
/** 文書内のセリフを文書順に */
export function dialogueEntries(doc: PMNodeLike): DialogueEntry[] {
  const out: DialogueEntry[] = [];
  doc.descendants((node, pos, parent) => {
    if (node.type.name === "dialogue") {
      out.push({ pos, id: str(parent?.attrs.id), speaker: str(node.attrs.speaker).trim(), characterId: str(node.attrs.characterId) });
      return false;
    }
    return !node.isTextblock;
  });
  return out;
}

const SCENARIO_TYPES = new Set(["dialogue", "direction", "choice"]);
/** 文書にシナリオ用ブロックがあるか（「名前：」の変換を台本でだけ有効にする） */
export function hasScenarioBlocks(doc: PMNodeLike): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (SCENARIO_TYPES.has(node.type.name)) {
      found = true;
      return false;
    }
    return !node.isTextblock;
  });
  return found;
}

/** pos より前で、speaker と違う一番近い話者（会話は交互に進むので、次の行の既定の話者） */
export function alternateBefore(entries: DialogueEntry[], pos: number, speaker: string): SpeakerRef | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.pos >= pos || !e.speaker) continue;
    if (e.speaker !== speaker) return { speaker: e.speaker, characterId: e.characterId };
  }
  return null;
}

/** pos の位置に新しいセリフを入れるときの既定の話者（直前のセリフの「相手」） */
export function nextSpeakerAt(entries: DialogueEntry[], pos: number): SpeakerRef | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.pos < pos && e.speaker) return alternateBefore(entries, e.pos, e.speaker);
  }
  return null;
}

/** 最近の話者（pos から近い順・重複なし）→ 後ろの行の話者 → 追加の候補（キャラクターDB） */
export function recentSpeakers(entries: DialogueEntry[], pos: number, extra: SpeakerRef[] = []): SpeakerRef[] {
  const seen = new Set<string>();
  const seenChar = new Set<string>();
  const out: SpeakerRef[] = [];
  const add = (r: SpeakerRef) => {
    const n = r.speaker.trim();
    if (!n || seen.has(n) || (r.characterId && seenChar.has(r.characterId))) return;
    seen.add(n);
    if (r.characterId) seenChar.add(r.characterId);
    out.push({ speaker: n, characterId: r.characterId });
  };
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].pos < pos) add(entries[i]);
  for (const e of entries) if (e.pos > pos) add(e);
  for (const c of extra) add(c);
  return out;
}

// ---------- キャラクター（キーボード操作から参照するためエディタごとに覚えておく） ----------
export interface EditorCharacters {
  /** このシーンの登場人物（リレーションの値） */
  scene: SpeakerRef[];
  /** キャラクターDBの全員 */
  all: SpeakerRef[];
}
const charactersByEditor = new WeakMap<object, EditorCharacters>();

/** キャラクターDBで名前が変わった話者は、DBの今の名前にそろえる（表示・書き出しと同じ） */
export function withCurrentNames<T extends SpeakerRef>(refs: T[], chars: EditorCharacters): T[] {
  if (!chars.all.length) return refs;
  const byId = new Map(chars.all.map((c) => [c.characterId, c.speaker]));
  return refs.map((r) => {
    const n = r.characterId ? byId.get(r.characterId) : undefined;
    return n && n !== r.speaker ? { ...r, speaker: n } : r;
  });
}
export const getEditorCharacters = (editor: object): EditorCharacters => charactersByEditor.get(editor) ?? { scene: [], all: [] };
export const setEditorCharacters = (editor: object, c: EditorCharacters) => charactersByEditor.set(editor, c);

// ---------- ポップオーバーを開く合図（キーボード・スラッシュメニュー → ブロックの表示） ----------
export type PickerKind = "speaker" | "target";
const bus = new EventTarget();
const pending = new Set<string>();

/** ブロックの話者／分岐先ピッカーを開く（まだ描画されていなければ描画されたときに開く） */
export function requestPicker(kind: PickerKind, blockId: string) {
  if (!blockId) return;
  pending.add(`${kind}:${blockId}`);
  bus.dispatchEvent(new CustomEvent("open", { detail: `${kind}:${blockId}` }));
}

/** 要求を待ち受ける（描画前に来ていた要求もすぐ届ける）。戻り値で解除 */
export function subscribePicker(kind: PickerKind, blockId: string, onOpen: () => void): () => void {
  const key = `${kind}:${blockId}`;
  const consume = () => {
    if (!pending.has(key)) return;
    pending.delete(key);
    onOpen();
  };
  const t = setTimeout(consume, 0);
  const onEvent = (e: Event) => (e as CustomEvent<string>).detail === key && consume();
  bus.addEventListener("open", onEvent);
  return () => {
    clearTimeout(t);
    bus.removeEventListener("open", onEvent);
  };
}

// ---------- 「名前：」「名前「」でセリフにする ----------
/** 段落の先頭で「名前：」「名前「」と打ったとき（名前は句読点・空白・括弧なし、20字まで） */
export const SPEAKER_PREFIX = /^([^\s「」『』、。，．,.！？!?：:]{1,20})([「：:])$/u;

/** 変換してよいか（誤変換を減らすため、トリガーごとに条件を変える） */
export function acceptSpeakerPrefix(name: string, trigger: string, known: Set<string>, docHasScenario: boolean): boolean {
  if (known.has(name)) return true;
  if (trigger === "「") return [...name].length <= 12; // i18n-ignore（台本の書式）
  if (trigger === "：") return docHasScenario; // i18n-ignore（台本の書式）
  return false; // 半角コロンは既知の話者だけ（URL や "Note:" を誤変換しない）
}
