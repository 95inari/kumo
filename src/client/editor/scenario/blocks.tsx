import { createReactBlockSpec } from "@blocknote/react";
import { choiceKeyboard, dialogueKeyboard } from "./keys";
import { ensureScenarioStyles } from "./styles";
import { ChoiceExternal, ChoiceView, DialogueExternal, DialogueView, DirectionExternal, DirectionView } from "./views";

/**
 * シナリオ用ブロック（セリフ・ト書き・選択肢）
 * type 名と props はサーバー側の書き出し（src/worker/lib/scenario-extract.ts）・検索インデックスと共有するので変えないこと。
 * - dialogue  { speaker, characterId, expression }  … 話者チップ + セリフ。characterId はキャラクターDBの行ID
 * - direction {}                                     … ト書き
 * - choice    { pageId, condition }                  … 選択肢のテキスト + 分岐先のシーン + 条件
 */
ensureScenarioStyles();

export const DialogueBlock = createReactBlockSpec(
  {
    type: "dialogue",
    propSchema: {
      speaker: { default: "" },
      characterId: { default: "" },
      expression: { default: "" },
    },
    content: "inline",
  },
  {
    // 行の途中の Enter / 行頭の Enter でもセリフのまま。空の行で Enter → 段落に戻る
    experimental_keyboard: { splitKeepsType: true, emptyEnterResets: true },
    render: ({ block, editor, contentRef }) => <DialogueView block={block} editor={editor} contentRef={contentRef} />,
    toExternalHTML: ({ block, contentRef }) => <DialogueExternal block={block} contentRef={contentRef} />,
  },
  [dialogueKeyboard],
);

export const DirectionBlock = createReactBlockSpec(
  { type: "direction", propSchema: {}, content: "inline" },
  {
    render: ({ contentRef }) => <DirectionView contentRef={contentRef} />,
    toExternalHTML: ({ contentRef }) => <DirectionExternal contentRef={contentRef} />,
  },
);

export const ChoiceBlock = createReactBlockSpec(
  {
    type: "choice",
    propSchema: { pageId: { default: "" }, condition: { default: "" } },
    content: "inline",
  },
  {
    // 選択肢は続けて並べることが多いので Enter で次の選択肢。空の行で Enter → 段落に戻る
    experimental_keyboard: { splitKeepsType: true, emptyEnterResets: true },
    render: ({ block, editor, contentRef }) => <ChoiceView block={block} editor={editor} contentRef={contentRef} />,
    toExternalHTML: ({ block, contentRef }) => <ChoiceExternal block={block} contentRef={contentRef} />,
  },
  [choiceKeyboard],
);

/** schema.tsx に展開されるシナリオ用ブロック一覧（ブロックを増やすときはここに追加） */
export const scenarioBlockSpecs = {
  dialogue: DialogueBlock(),
  direction: DirectionBlock(),
  choice: ChoiceBlock(),
};
