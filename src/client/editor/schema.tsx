import { lazy, Suspense, useContext, useMemo, useState } from "react";
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from "@blocknote/core";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { Link, useNavigate } from "react-router";
import { ExternalLink, FileText, Link2, ListTree } from "lucide-react";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { EmojiPicker, Popover, Spinner, TAG_COLORS } from "../components/ui";
import { DatabaseView } from "../database/DatabaseView";
import { scenarioBlockSpecs } from "./scenario/blocks";
import { EmbedBlock } from "./blocks/EmbedBlock";
import { t } from "../lib/i18n";

const BoardEditor = lazy(() => import("../board/BoardEditor"));

/** エディタ内のカスタムブロックが参照する「今開いているページ」 */
import { DocPageContext } from "./context";
export { DocPageContext };

// ---------- コールアウト ----------
const CALLOUT_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

function CalloutView({ emoji, color, onEmoji, onColor, contentRef, editable }: {
  emoji: string;
  color: string;
  onEmoji: (e: string) => void;
  onColor: (c: string) => void;
  contentRef: (n: HTMLElement | null) => void;
  editable: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const dark = document.documentElement.classList.contains("dark");
  const c = TAG_COLORS[color] ?? TAG_COLORS.gray;
  return (
    <div className="flex gap-2 rounded-md px-3 py-3 w-full my-0.5" style={{ background: dark ? c.darkBg + "66" : c.bg + "aa" }}>
      <button
        contentEditable={false}
        className="text-xl leading-6 h-7 w-7 shrink-0 rounded hover-bg"
        onClick={(e) => editable && setAnchor(e.currentTarget)}
      >
        {emoji}
      </button>
      <div className="flex-1 min-w-0 pt-0.5" ref={contentRef} />
      <Popover anchor={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <div className="flex gap-1 p-2 border-b border-c">
          {CALLOUT_COLORS.map((col) => (
            <button
              key={col}
              title={col}
              className="h-5 w-5 rounded-full border border-c"
              style={{ background: TAG_COLORS[col].bg }}
              onClick={() => onColor(col)}
            />
          ))}
        </div>
        <EmojiPicker
          onPick={(e) => {
            onEmoji(e);
            setAnchor(null);
          }}
        />
      </Popover>
    </div>
  );
}

export const CalloutBlock = createReactBlockSpec(
  {
    type: "callout",
    propSchema: { emoji: { default: "💡" }, color: { default: "gray" } },
    content: "inline",
  },
  {
    render: ({ block, editor, contentRef }) => (
      <CalloutView
        emoji={block.props.emoji}
        color={block.props.color}
        editable={editor.isEditable}
        contentRef={contentRef}
        onEmoji={(emoji) => editor.updateBlock(block, { props: { emoji } })}
        onColor={(color) => editor.updateBlock(block, { props: { color } })}
      />
    ),
  },
);

// ---------- ページリンク（サブページ） ----------
function PageLinkView({ pageId }: { pageId: string }) {
  const { pageById } = useApp();
  const { publicToken } = useContext(DocPageContext);
  const p = pageById(pageId);
  if (!pageId) return <div className="text-faint text-sm py-1">{t("（ページ未選択）")}</div>;
  const content = (
    <span className="inline-flex items-center gap-1.5 py-1 px-1 -mx-1 rounded hover-bg w-full">
      <span className="text-lg leading-none">{p?.icon ?? (p ? defaultIcon(p.type) : <FileText size={18} className="text-faint" />)}</span>
      <span className="underline decoration-[var(--border)] underline-offset-4 font-medium">{p ? pageTitle(p) : t("アクセスできないページ")}</span>
    </span>
  );
  if (publicToken) return <div contentEditable={false}>{content}</div>;
  return (
    <Link contentEditable={false} to={`/p/${pageId}`} className="block w-full no-underline text-inherit">
      {content}
    </Link>
  );
}

export const PageLinkBlock = createReactBlockSpec(
  { type: "pageLink", propSchema: { pageId: { default: "" } }, content: "none" },
  { render: ({ block }) => <PageLinkView pageId={block.props.pageId} /> },
);

// ---------- ボード埋め込み ----------
function BoardEmbedView({ pageId }: { pageId: string }) {
  const { pageById } = useApp();
  const { publicToken } = useContext(DocPageContext);
  const p = pageById(pageId);
  if (!pageId) return <div className="text-faint text-sm">{t("（ボード未選択）")}</div>;
  return (
    <div contentEditable={false} className="w-full rounded-lg border border-c overflow-hidden my-1">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-c bg-soft text-sm">
        <span className="flex items-center gap-1.5">
          <span>{p?.icon ?? "🎨"}</span>
          <span className="font-medium">{p ? pageTitle(p) : t("ボード")}</span>
        </span>
        {!publicToken && (
          <Link to={`/p/${pageId}`} className="flex items-center gap-1 text-soft hover:underline">
            <ExternalLink size={14} /> {t("全画面で開く")}
          </Link>
        )}
      </div>
      <div style={{ height: 440 }} onKeyDown={(e) => e.stopPropagation()} onPaste={(e) => e.stopPropagation()} onCopy={(e) => e.stopPropagation()}>
        <Suspense fallback={<div className="h-full flex items-center justify-center"><Spinner /></div>}>
          <BoardEditor pageId={pageId} embedded publicToken={publicToken} />
        </Suspense>
      </div>
    </div>
  );
}

export const BoardEmbedBlock = createReactBlockSpec(
  { type: "boardEmbed", propSchema: { pageId: { default: "" } }, content: "none" },
  { render: ({ block }) => <BoardEmbedView pageId={block.props.pageId} /> },
);

// ---------- データベース埋め込み ----------
export const DatabaseEmbedBlock = createReactBlockSpec(
  { type: "databaseEmbed", propSchema: { pageId: { default: "" } }, content: "none" },
  {
    render: ({ block }) => (
      <div contentEditable={false} className="w-full my-1" onKeyDown={(e) => e.stopPropagation()}>
        {block.props.pageId ? <DatabaseEmbedInner pageId={block.props.pageId} /> : <div className="text-faint text-sm">{t("（データベース未選択）")}</div>}
      </div>
    ),
  },
);
function DatabaseEmbedInner({ pageId }: { pageId: string }) {
  const { canEdit, publicToken } = useContext(DocPageContext);
  return <DatabaseView databaseId={pageId} embedded readOnly={!canEdit || !!publicToken} publicToken={publicToken} />;
}

// ---------- 目次 ----------
export const TocBlock = createReactBlockSpec(
  { type: "toc", propSchema: {}, content: "none" },
  {
    render: ({ editor }) => {
      type AnyBlock = { id: string; type: string; props: Record<string, unknown>; content: unknown; children: AnyBlock[] };
      const headings = (editor.document as unknown as AnyBlock[])
        .flatMap(function walk(b): AnyBlock[] {
          return [b, ...b.children.flatMap(walk)];
        })
        .filter((b) => b.type === "heading");
      return (
        <div contentEditable={false} className="w-full py-1">
          <div className="flex items-center gap-1 text-faint text-xs mb-1">
            <ListTree size={14} /> {t("目次")}
          </div>
          {headings.length === 0 && <div className="text-faint text-sm">{t("見出しを追加すると、ここに目次が表示されます")}</div>}
          {headings.map((h) => {
            const level = (h.props as { level?: number }).level ?? 1;
            const text = Array.isArray(h.content) ? (h.content as { text?: string }[]).map((c) => c.text ?? "").join("") : "";
            return (
              <button
                key={h.id}
                className="block text-left text-sm py-0.5 text-soft hover:underline"
                style={{ paddingLeft: (level - 1) * 16 }}
                onClick={() => document.querySelector(`[data-id="${h.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                {text || t("無題の見出し")}
              </button>
            );
          })}
        </div>
      );
    },
  },
);

// ---------- インライン: ユーザーへのメンション ----------
export const MentionInline = createReactInlineContentSpec(
  { type: "mention", propSchema: { userId: { default: "" }, name: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent }) => {
      const { userById } = useApp();
      const u = userById(inlineContent.props.userId);
      return (
        <span className="rounded px-0.5 text-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]" title={u?.email}>
          @{u?.name ?? inlineContent.props.name}
        </span>
      );
    },
  },
);

// ---------- インライン: ページへのリンク ----------
export const PageMentionInline = createReactInlineContentSpec(
  { type: "pageMention", propSchema: { pageId: { default: "" }, title: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent }) => {
      const { pageById } = useApp();
      const navigate = useNavigate();
      const { publicToken } = useContext(DocPageContext);
      const p = pageById(inlineContent.props.pageId);
      return (
        <span
          className="inline-flex items-center gap-0.5 rounded px-0.5 hover-bg cursor-pointer underline decoration-[var(--border)] underline-offset-4"
          onClick={() => !publicToken && navigate(`/p/${inlineContent.props.pageId}`)}
        >
          <span>{p?.icon ?? <Link2 size={13} className="inline" />}</span>
          <span className="font-medium">{p ? pageTitle(p) : inlineContent.props.title || t("ページ")}</span>
        </span>
      );
    },
  },
);

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    callout: CalloutBlock(),
    pageLink: PageLinkBlock(),
    boardEmbed: BoardEmbedBlock(),
    databaseEmbed: DatabaseEmbedBlock(),
    toc: TocBlock(),
    embed: EmbedBlock(),
    ...scenarioBlockSpecs,
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    mention: MentionInline,
    pageMention: PageMentionInline,
  },
});

export type KumoEditor = typeof schema.BlockNoteEditor;

export function useSchema() {
  return useMemo(() => schema, []);
}
