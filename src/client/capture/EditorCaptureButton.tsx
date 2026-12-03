import { useBlockNoteEditor, useComponentsContext } from "@blocknote/react";
import { DatabaseZap } from "lucide-react";
import { t } from "../lib/i18n";
import { openCapture } from "./host";

/** ドキュメントの書式ツールバーのボタン: 選んだ文章をデータベースに入れる */
export function EditorCaptureButton({ pageId, pageTitle }: { pageId: string; pageTitle: string }) {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button
      mainTooltip={t("データベースに入れる")}
      label={t("データベースに入れる")}
      icon={<DatabaseZap size={16} />}
      onClick={() => {
        const text = editor.getSelectedText();
        if (!text.trim()) return;
        const block = editor.getSelection()?.blocks[0] ?? editor.getTextCursorPosition().block;
        openCapture(text, { kind: "doc", ref: `doc:${pageId}:${block.id}`, url: `/p/${pageId}`, label: pageTitle });
      }}
    />
  );
}
