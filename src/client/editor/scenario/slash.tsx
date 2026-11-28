import { getBlockInfoFromSelection, insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { Clapperboard, GitBranch, Heading2, MessageSquareQuote, MessagesSquare } from "lucide-react";
import type { KumoEditor } from "../schema";
import { dialogueEntries, getEditorCharacters, nextSpeakerAt, recentSpeakers, requestPicker, withCurrentNames, type PMNodeLike, type SpeakerRef } from "./speakers";

/**
 * スラッシュメニューの「シナリオ」グループ
 * - セリフ: 話者は直前のセリフの相手（会話は交互）。話者が決まらないときは話者ピッカーを開く
 * - セリフ（名前）: 最近の話者で直接セリフを入れる（「/アリス」で絞り込める）
 * - ト書き / 選択肢 / シーン見出し
 */
export function scenarioSlashItems(editor: KumoEditor): DefaultReactSuggestionItem[] {
  const state = editor.prosemirrorState;
  const entries = withCurrentNames(dialogueEntries(state.doc as unknown as PMNodeLike), getEditorCharacters(editor));
  const info = getBlockInfoFromSelection(state);
  const here = info.hasContent ? info.content.beforePos : state.selection.from;
  const next = nextSpeakerAt(entries, here);
  const recent = recentSpeakers(entries, here).slice(0, 4);

  const insertDialogue = (sp: SpeakerRef | null) => {
    const block = insertOrUpdateBlockForSlashMenu(editor, {
      type: "dialogue",
      props: { speaker: sp?.speaker ?? "", characterId: sp?.characterId ?? "" },
    });
    if (!sp?.speaker) requestPicker("speaker", block.id);
  };

  return [
    {
      title: "セリフ",
      subtext: next ? `話者つきのセリフ行（次は ${next.speaker}）` : "話者つきのセリフ行（Enter で次の行・Tab で話者切り替え）",
      aliases: ["dialogue", "serif", "line", "せりふ", "台詞", "会話", "しなりお", "シナリオ"],
      group: "シナリオ",
      icon: <MessageSquareQuote size={18} />,
      onItemClick: () => insertDialogue(next),
    },
    ...recent.map<DefaultReactSuggestionItem>((s) => ({
      title: `セリフ：${s.speaker}`,
      subtext: `${s.speaker} のセリフ`,
      aliases: [s.speaker, "dialogue", "せりふ", "台詞"],
      group: "シナリオ",
      icon: <MessagesSquare size={18} />,
      onItemClick: () => insertDialogue(s),
    })),
    {
      title: "ト書き",
      subtext: "状況・動作・演出の説明",
      aliases: ["direction", "togaki", "とがき", "演出", "しなりお"],
      group: "シナリオ",
      icon: <Clapperboard size={18} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "direction" }),
    },
    {
      title: "選択肢",
      subtext: "分岐先のシーンへつなぐ（Tab で分岐先を選ぶ）",
      aliases: ["choice", "branch", "option", "せんたくし", "分岐", "ぶんき"],
      group: "シナリオ",
      icon: <GitBranch size={18} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "choice" }),
    },
    {
      title: "シーン見出し",
      subtext: "場面の区切り（見出し2）",
      aliases: ["scene", "heading", "しーん", "場面", "ばめん"],
      group: "シナリオ",
      icon: <Heading2 size={18} />,
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "heading", props: { level: 2 } }),
    },
  ];
}
