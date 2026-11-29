import { useContext, type ReactNode } from "react";
import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  BlockColorsItem,
  DragHandleMenu,
  RemoveBlockItem,
  SideMenu,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useExtensionState,
  usePortalElement,
} from "@blocknote/react";
import { ChevronRight, Clapperboard, Code, Copy, FileText, Heading1, Heading2, Heading3, Lightbulb, List, ListChecks, ListOrdered, MessageCircle, Palette, Quote, Repeat2, Trash2, Type } from "lucide-react";
import { Api } from "../lib/api";
import { toast } from "../components/ui";
import { t } from "../lib/i18n";
import { DocPageContext } from "./context";

/**
 * ブロック左の ⠿ を押したときのメニュー（Notion のブロックメニュー）。
 * ブロックタイプの変換・カラー・複製・削除。選択中の複数ブロックにもまとめて効く。
 */

type AnyBlock = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children: AnyBlock[] };
// 変換・複製はスキーマに依存しない形で扱う（カスタムブロックを含むため）
type LooseEditor = {
  schema: { blockSchema: Record<string, { content: string } | undefined> };
  getSelection(): { blocks: AnyBlock[] } | undefined;
  updateBlock(block: AnyBlock, update: Record<string, unknown>): void;
  insertBlocks(blocks: Record<string, unknown>[], ref: AnyBlock, placement: "before" | "after"): void;
  replaceBlocks(remove: AnyBlock[], insert: Record<string, unknown>[]): void;
  transact<T>(fn: () => T): T;
};

type Target = { label: string; icon: ReactNode; type: string; props?: Record<string, unknown> };

const ICON = 16;
const TARGETS: Target[] = [
  { label: t("テキスト"), icon: <Type size={ICON} />, type: "paragraph" },
  { label: t("見出し1"), icon: <Heading1 size={ICON} />, type: "heading", props: { level: 1, isToggleable: false } },
  { label: t("見出し2"), icon: <Heading2 size={ICON} />, type: "heading", props: { level: 2, isToggleable: false } },
  { label: t("見出し3"), icon: <Heading3 size={ICON} />, type: "heading", props: { level: 3, isToggleable: false } },
  { label: t("箇条書きリスト"), icon: <List size={ICON} />, type: "bulletListItem" },
  { label: t("番号付きリスト"), icon: <ListOrdered size={ICON} />, type: "numberedListItem" },
  { label: t("ToDoリスト"), icon: <ListChecks size={ICON} />, type: "checkListItem" },
  { label: t("トグルリスト"), icon: <ChevronRight size={ICON} />, type: "toggleListItem" },
  { label: t("コード"), icon: <Code size={ICON} />, type: "codeBlock" },
  { label: t("引用"), icon: <Quote size={ICON} />, type: "quote" },
  { label: t("コールアウト"), icon: <Lightbulb size={ICON} />, type: "callout" },
  { label: t("トグル見出し1"), icon: <Heading1 size={ICON} />, type: "heading", props: { level: 1, isToggleable: true } },
  { label: t("トグル見出し2"), icon: <Heading2 size={ICON} />, type: "heading", props: { level: 2, isToggleable: true } },
  { label: t("トグル見出し3"), icon: <Heading3 size={ICON} />, type: "heading", props: { level: 3, isToggleable: true } },
  { label: t("セリフ"), icon: <MessageCircle size={ICON} />, type: "dialogue" },
  { label: t("ト書き"), icon: <Clapperboard size={ICON} />, type: "direction" },
];

function isCurrent(block: AnyBlock, target: Target) {
  if (block.type !== target.type) return false;
  if (target.type !== "heading") return true;
  return block.props.level === target.props?.level && !!block.props.isToggleable === target.props?.isToggleable;
}

/** 文字だけを取り出す（コードブロック・ページ名用） */
function plainText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { type: string; text?: string; content?: unknown; props?: Record<string, unknown> }) => {
      if (c.type === "text") return c.text ?? "";
      if (c.type === "link") return plainText(c.content);
      if (c.type === "pageMention") return String(c.props?.title ?? "");
      if (c.type === "mention") return `@${String(c.props?.name ?? "")}`;
      return "";
    })
    .join("");
}

/** ブロックをコピー用の形にする（ID を外す） */
function cloneBlock(b: AnyBlock): Record<string, unknown> {
  return { type: b.type, props: { ...b.props }, content: b.content, children: (b.children ?? []).map(cloneBlock) };
}

/** ⠿ のブロックが選択範囲に含まれていれば選択中のブロックすべて、そうでなければそのブロックだけ */
function targetBlocks(editor: LooseEditor, block: AnyBlock): AnyBlock[] {
  const sel = editor.getSelection()?.blocks;
  return sel && sel.some((b) => b.id === block.id) ? sel : [block];
}

/** 文字を持つブロック（書式つきの文章 inline か、コードブロックの plain） */
function contentKind(editor: LooseEditor, type: string) {
  return editor.schema.blockSchema[type]?.content;
}
function isTextual(editor: LooseEditor, type: string) {
  const c = contentKind(editor, type);
  return c === "inline" || c === "plain";
}

function useMenuBlock() {
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  return { editor: editor as unknown as LooseEditor, block: block as unknown as AnyBlock | undefined };
}

function TurnIntoItem() {
  const Components = useComponentsContext()!;
  const portal = usePortalElement();
  const { editor, block } = useMenuBlock();
  const { pageId, canEdit } = useContext(DocPageContext);
  if (!block || !isTextual(editor, block.type)) return null;
  const targets = TARGETS.filter((target) => editor.schema.blockSchema[target.type]);

  const convert = (target: Target) => {
    const blocks = targetBlocks(editor, block).filter((b) => isTextual(editor, b.type));
    editor.transact(() => {
      for (const b of blocks) {
        if (isCurrent(b, target)) continue;
        // コードブロックとのあいだは書式を持ち越せないので文字だけにする
        if (contentKind(editor, target.type) === "plain" || contentKind(editor, b.type) === "plain") {
          editor.updateBlock(b, { type: target.type, props: target.props ?? {}, content: plainText(b.content) });
        } else editor.updateBlock(b, { type: target.type, props: target.props ?? {} });
      }
    });
  };

  // 1行をサブページにする（中のブロックがあるときは対象外）
  const toPage = async () => {
    const b = block;
    try {
      const p = await Api.createPage({ type: "doc", parentId: pageId, title: plainText(b.content).trim() });
      editor.replaceBlocks([b], [{ type: "pageLink", props: { pageId: p.id } }]);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <Components.Generic.Menu.Root position="right" sub portalElement={portal}>
      <Components.Generic.Menu.Trigger sub>
        <Components.Generic.Menu.Item className="bn-menu-item kumo-menu-item" subTrigger icon={<Repeat2 size={ICON} />}>
          {t("ブロックタイプの変換")}
        </Components.Generic.Menu.Item>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown sub className="bn-menu-dropdown kumo-turn-into">
        {targets.map((target) => (
          <Components.Generic.Menu.Item key={target.label} className="bn-menu-item kumo-menu-item" icon={target.icon} checked={isCurrent(block, target)} onClick={() => convert(target)}>
            {target.label}
          </Components.Generic.Menu.Item>
        ))}
        {canEdit && pageId && block.children.length === 0 && editor.schema.blockSchema.pageLink && (
          <>
            <Components.Generic.Menu.Divider />
            <Components.Generic.Menu.Item className="bn-menu-item kumo-menu-item" icon={<FileText size={ICON} />} onClick={() => void toPage()}>
              {t("ページ")}
            </Components.Generic.Menu.Item>
          </>
        )}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  );
}

function DuplicateItem() {
  const Components = useComponentsContext()!;
  const { editor, block } = useMenuBlock();
  if (!block) return null;
  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item kumo-menu-item"
      icon={<Copy size={ICON} />}
      onClick={() => {
        const blocks = targetBlocks(editor, block);
        editor.insertBlocks(blocks.map(cloneBlock), blocks[blocks.length - 1], "after");
      }}
    >
      {t("複製")}
    </Components.Generic.Menu.Item>
  );
}

function KumoDragHandleMenu() {
  return (
    <DragHandleMenu>
      <TurnIntoItem />
      <BlockColorsItem>
        <span className="inline-flex items-center gap-2.5">
          <Palette size={ICON} /> {t("カラー")}
        </span>
      </BlockColorsItem>
      <DuplicateItem />
      <RemoveBlockItem>
        <span className="inline-flex items-center gap-2.5">
          <Trash2 size={ICON} /> {t("削除")}
        </span>
      </RemoveBlockItem>
      <TableRowHeaderItem>{t("見出し行")}</TableRowHeaderItem>
      <TableColumnHeaderItem>{t("見出し列")}</TableColumnHeaderItem>
    </DragHandleMenu>
  );
}

/** SideMenuController に渡すサイドメニュー（＋ と ⠿） */
export function KumoSideMenu() {
  return <SideMenu dragHandleMenu={KumoDragHandleMenu} />;
}
