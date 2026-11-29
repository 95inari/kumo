import { useRef, useState } from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { ExternalLink, Grid2X2, Link2, List, Pencil } from "lucide-react";
import clsx from "clsx";
import { EMBED_ICON, parseEmbed } from "../embeds";
import { t } from "../../lib/i18n";

type Props = { url: string; height: number; folderView: "grid" | "list" };

function EmbedView({
  props,
  editable,
  onChange,
}: {
  props: Props;
  editable: boolean;
  onChange: (p: Partial<Props>) => void;
}) {
  const [editing, setEditing] = useState(!props.url);
  const [draft, setDraft] = useState(props.url);
  const [liveHeight, setLiveHeight] = useState<number | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const info = props.url ? parseEmbed(props.url, { folderView: props.folderView }) : null;

  const submit = () => {
    const v = draft.trim();
    if (!v) return;
    if (!parseEmbed(v)) return;
    onChange({ url: v, height: 0 });
    setEditing(false);
  };

  if (editing || !info) {
    if (!editable) return <div className="text-faint text-sm py-1">{t("（埋め込みなし）")}</div>;
    return (
      <div className="w-full rounded-lg border border-dashed border-c p-3 bg-soft" onKeyDown={(e) => e.stopPropagation()}>
        <div className="text-sm font-medium mb-2 flex items-center gap-1.5">
          <Link2 size={15} /> {t("リンクを埋め込む")}
        </div>
        <div className="flex gap-2">
          <input
            className="input"
            placeholder={t("Google ドライブ・ドキュメント・スプレッドシート・スライド・フォルダ・YouTube・Figma などのリンク")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
              if (e.key === "Escape" && props.url) setEditing(false);
            }}
          />
          <button className="btn btn-primary" onClick={submit} disabled={!draft.trim()}>
            {t("埋め込む")}
          </button>
          {props.url && (
            <button className="btn" onClick={() => setEditing(false)}>
              {t("キャンセル")}
            </button>
          )}
        </div>
        <div className="text-xs text-faint mt-2">{t("Google のファイルは、見る人がこのブラウザで Google にログインしていて、閲覧権限がある場合に表示されます。")}</div>
      </div>
    );
  }

  // 埋め込めない普通のWebページはブックマークカード
  if (!info.embedUrl) {
    return (
      <a
        href={info.openUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="w-full flex items-center gap-3 rounded-lg border border-c px-3 py-2.5 hover-bg no-underline text-inherit"
      >
        <span className="text-xl">{EMBED_ICON.link}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium truncate">{info.label}</span>
          <span className="block text-xs text-faint truncate">{info.openUrl}</span>
        </span>
        <ExternalLink size={15} className="text-faint shrink-0" />
        {editable && (
          <button
            className="btn btn-ghost p-1"
            title={t("リンクを編集")}
            onClick={(e) => {
              e.preventDefault();
              setDraft(props.url);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
        )}
      </a>
    );
  }

  const h = liveHeight ?? (props.height || info.height);
  const useAspect = !!info.aspect && !props.height && liveHeight == null;

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = frameRef.current?.getBoundingClientRect().height ?? h;
    let latest = startH;
    const move = (ev: PointerEvent) => {
      latest = Math.max(160, Math.min(1600, Math.round(startH + ev.clientY - startY)));
      setLiveHeight(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onChange({ height: latest });
      setLiveHeight(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="w-full rounded-lg border border-c overflow-hidden my-1 group/embed">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-c bg-soft text-sm">
        <span>{EMBED_ICON[info.kind]}</span>
        <span className="font-medium shrink-0">{info.label}</span>
        <span className="text-xs text-faint truncate flex-1 min-w-0">{info.openUrl}</span>
        {info.kind === "gdrive-folder" && (
          <span className="flex items-center gap-0.5">
            <button
              className={clsx("btn btn-ghost p-1", props.folderView !== "list" && "active-bg")}
              title={t("グリッド表示")}
              onClick={() => onChange({ folderView: "grid" })}
            >
              <Grid2X2 size={14} />
            </button>
            <button className={clsx("btn btn-ghost p-1", props.folderView === "list" && "active-bg")} title={t("リスト表示")} onClick={() => onChange({ folderView: "list" })}>
              <List size={14} />
            </button>
          </span>
        )}
        {editable && (
          <button
            className="btn btn-ghost p-1"
            title={t("リンクを編集")}
            onClick={() => {
              setDraft(props.url);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
        )}
        <a href={info.openUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost p-1 text-inherit" title={t("新しいタブで開く")}>
          <ExternalLink size={14} />
        </a>
      </div>
      <div ref={frameRef} className="relative bg-[var(--bg)]" style={useAspect ? { aspectRatio: String(info.aspect) } : { height: h }}>
        <iframe
          key={info.embedUrl}
          src={info.embedUrl}
          title={info.label}
          className="absolute inset-0 w-full h-full border-0"
          loading="lazy"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
        {liveHeight != null && <div className="absolute inset-0" />}
      </div>
      {editable && (
        <div
          className="h-2 cursor-ns-resize bg-transparent hover:bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] opacity-0 group-hover/embed:opacity-100"
          onPointerDown={startResize}
          title={t("ドラッグで高さを変更")}
        />
      )}
    </div>
  );
}

export const EmbedBlock = createReactBlockSpec(
  {
    type: "embed",
    propSchema: { url: { default: "" }, height: { default: 0 }, folderView: { default: "grid", values: ["grid", "list"] as const } },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <div contentEditable={false} className="w-full">
        <EmbedView
          props={block.props as Props}
          editable={editor.isEditable}
          onChange={(p) => editor.updateBlock(block, { props: p as never })}
        />
      </div>
    ),
  },
);
