import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ImageIcon, Smile, X } from "lucide-react";
import type { Page } from "../../shared/types";
import { Api, uploadFile } from "../lib/api";
import { EmojiPicker, Popover, toast } from "../components/ui";
import { t } from "../lib/i18n";

const GRADIENTS = [
  "linear-gradient(120deg,#fbc2eb 0%,#a6c1ee 100%)",
  "linear-gradient(120deg,#84fab0 0%,#8fd3f4 100%)",
  "linear-gradient(120deg,#fccb90 0%,#d57eeb 100%)",
  "linear-gradient(120deg,#e0c3fc 0%,#8ec5fc 100%)",
  "linear-gradient(120deg,#f6d365 0%,#fda085 100%)",
  "linear-gradient(120deg,#a1c4fd 0%,#c2e9fb 100%)",
  "linear-gradient(120deg,#d4fc79 0%,#96e6a1 100%)",
  "linear-gradient(120deg,#30cfd0 0%,#330867 100%)",
  "linear-gradient(120deg,#434343 0%,#000000 100%)",
  "#e9e5e3",
];

const coverStyle = (cover: string) =>
  cover.startsWith("linear-gradient") || cover.startsWith("#") ? { background: cover } : { backgroundImage: `url(${cover})`, backgroundSize: "cover", backgroundPosition: "center" };

function CoverPicker({ onPick }: { onPick: (c: string | null) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  return (
    <div className="p-3 w-[360px] space-y-3">
      <div className="grid grid-cols-5 gap-2">
        {GRADIENTS.map((g) => (
          <button key={g} className="h-12 rounded border border-c" style={{ background: g }} onClick={() => onPick(g)} />
        ))}
      </div>
      <div className="flex gap-2">
        <button className="btn flex-1 justify-center" onClick={() => fileRef.current?.click()}>
          {t("画像をアップロード")}
        </button>
        <button className="btn" onClick={() => onPick(null)}>
          {t("削除")}
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            const r = await uploadFile(f);
            onPick(r.url);
          } catch (err) {
            toast((err as Error).message, "error");
          }
        }}
      />
      <div className="flex gap-2">
        <input className="input" placeholder={t("画像URLを貼り付け")} value={url} onChange={(e) => setUrl(e.target.value)} />
        <button className="btn" disabled={!/^https?:\/\//.test(url)} onClick={() => onPick(url)}>
          {t("適用")}
        </button>
      </div>
    </div>
  );
}

/** カバー・アイコン・タイトル */
export function PageHeader({ page, canEdit, onEnter, compact }: { page: Page; canEdit: boolean; onEnter?: () => void; compact?: boolean }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(page.title);
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const [coverAnchor, setCoverAnchor] = useState<HTMLElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 他の人がタイトルを変えたら反映（入力中は上書きしない）
  useEffect(() => {
    if (!focused.current) setTitle(page.title);
  }, [page.title]);

  // 高さを文字に合わせる。ウィンドウやサイドバーで幅が変わったときも測り直す
  // （狭いときに測った高さのままだと、広げたあとタイトルの下に大きな空白が残る）
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
    };
    fit();
    let width = el.clientWidth;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      // 監視中の要素の高さをコールバック内で変えるとブラウザが警告を出すので次のフレームで
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [title]);

  // 作ったばかりの無題ページはタイトルにフォーカス
  useEffect(() => {
    if (canEdit && !page.title && Date.now() - page.createdAt < 15_000) {
      setTimeout(() => titleRef.current?.focus(), 30);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id]);

  const update = async (body: Parameters<typeof Api.updatePage>[1]) => {
    try {
      await Api.updatePage(page.id, body);
      await Promise.all([qc.invalidateQueries({ queryKey: ["page", page.id] }), qc.invalidateQueries({ queryKey: ["pages"] })]);
      if (page.databaseId) await qc.invalidateQueries({ queryKey: ["database", page.databaseId] });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  const saveTitle = (v: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void update({ title: v }), 400);
  };

  return (
    <div className="group/header">
      {page.cover && !compact && (
        <div className="relative h-[30vh] max-h-[280px] min-h-[140px] w-full group/cover" style={coverStyle(page.cover)}>
          {canEdit && (
            <div className="absolute right-4 bottom-3 hidden group-hover/cover:flex gap-1">
              <button className="btn text-xs bg-[var(--bg)]/90" onClick={(e) => setCoverAnchor(e.currentTarget)}>
                {t("カバーを変更")}
              </button>
              <button className="btn text-xs bg-[var(--bg)]/90" onClick={() => update({ cover: null })}>
                <X size={12} />
              </button>
            </div>
          )}
        </div>
      )}
      <div className={`page-width ${page.fullWidth ? "full" : ""}`}>
        <div className={page.cover && !compact ? "-mt-10" : compact ? "pt-4" : "pt-16"}>
          {page.icon && (
            <button
              className={`${compact ? "text-4xl" : "text-[72px]"} leading-none rounded-lg hover-bg p-1 -ml-1 relative`}
              disabled={!canEdit}
              onClick={(e) => setIconAnchor(e.currentTarget)}
            >
              {page.icon}
            </button>
          )}
          {canEdit && (
            <div className="flex gap-1 h-8 mt-1 opacity-0 group-hover/header:opacity-100 transition-opacity text-faint text-sm">
              {!page.icon && (
                <button className="btn btn-ghost text-faint" onClick={(e) => setIconAnchor(e.currentTarget)}>
                  <Smile size={15} /> {t("アイコンを追加")}
                </button>
              )}
              {!page.cover && !compact && (
                <button className="btn btn-ghost text-faint" onClick={(e) => setCoverAnchor(e.currentTarget)}>
                  <ImageIcon size={15} /> {t("カバーを追加")}
                </button>
              )}
            </div>
          )}
          <textarea
            ref={titleRef}
            rows={1}
            value={title}
            readOnly={!canEdit}
            placeholder={t("無題")}
            className={`w-full resize-none bg-transparent outline-none font-bold leading-tight placeholder:text-[var(--fg-faint)] ${compact ? "text-2xl" : "text-[40px]"} overflow-hidden`}
            onFocus={() => (focused.current = true)}
            onBlur={() => {
              focused.current = false;
              if (title !== page.title) void update({ title });
            }}
            onChange={(e) => {
              const v = e.target.value.replace(/\n/g, "");
              setTitle(v);
              saveTitle(v);
            }}
            onKeyDown={(e) => {
              // 日本語の変換を確定する Enter は無視（Safari は確定後に keyCode 229 で届く）
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                onEnter?.();
              }
            }}
          />
        </div>
      </div>
      <Popover anchor={iconAnchor} open={!!iconAnchor} onClose={() => setIconAnchor(null)}>
        <EmojiPicker
          onPick={(icon) => {
            setIconAnchor(null);
            void update({ icon });
          }}
          onRemove={
            page.icon
              ? () => {
                  setIconAnchor(null);
                  void update({ icon: null });
                }
              : undefined
          }
        />
      </Popover>
      <Popover anchor={coverAnchor} open={!!coverAnchor} onClose={() => setCoverAnchor(null)}>
        <CoverPicker
          onPick={(cover) => {
            setCoverAnchor(null);
            void update({ cover });
          }}
        />
      </Popover>
    </div>
  );
}
