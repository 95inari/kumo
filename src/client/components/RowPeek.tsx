import { appUrl } from "../lib/workspace";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronsRight, ChevronUp, Link2, Maximize2 } from "lucide-react";
import { atLeast } from "../../shared/types";
import { Api, type ApiError } from "../lib/api";
import { t } from "../lib/i18n";
import { PageHeader } from "../pages/PageHeader";
import { RowProperties } from "../database/RowProperties";
import { DocEditor } from "../editor/DocEditor";
import { closePeek, openPeek, peekNeighbors } from "../database/peek";
import { readLocal, writeLocal } from "../database/hooks";
import { Spinner, toast } from "./ui";

const WIDTH_KEY = "kumo-peek-width";
const MIN_WIDTH = 380;

const defaultWidth = () => Math.round(Math.min(760, Math.max(MIN_WIDTH, window.innerWidth * 0.46)));

/** 入力中（テキスト欄・エディタ）なら Esc で閉じない */
function isTyping(el: Element | null) {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * データベースの行を画面右に開くパネル（Notion のサイドピーク）。
 * URL の ?peek=<行ID> があるときに表示する。タイトル・プロパティ・本文をその場で編集できる。
 */
export function RowPeek() {
  const location = useLocation();
  const navigate = useNavigate();
  const id = new URLSearchParams(location.search).get("peek");
  const [width, setWidth] = useState(() => Number(readLocal(WIDTH_KEY)) || defaultWidth());
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  const panelRef = useRef<HTMLElement>(null);
  const q = useQuery({ queryKey: ["page", id], queryFn: () => Api.page(id!), enabled: !!id });

  useEffect(() => {
    const onResize = () => setMobile(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Esc で閉じる（入力中・ダイアログ表示中は除く）
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (isTyping(document.activeElement) || document.querySelector("[role=dialog], .fixed.inset-0.z-\\[900\\]")) return;
      closePeek(navigate);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, navigate]);

  // 別の行に切り替えたら先頭から表示
  useEffect(() => {
    panelRef.current?.querySelector(".kumo-peek-body")?.scrollTo({ top: 0 });
  }, [id]);

  if (!id) return null;

  const onResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const pid = e.pointerId;
    e.currentTarget.setPointerCapture(pid);
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      setWidth(Math.round(Math.min(window.innerWidth - 120, Math.max(MIN_WIDTH, window.innerWidth - ev.clientX))));
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setWidth((w) => {
        writeLocal(WIDTH_KEY, String(w));
        return w;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const nb = peekNeighbors(id);
  const page = q.data?.page;
  const canEdit = !!page && atLeast(page.access, "edit") && !page.archivedAt;
  const status = (q.error as ApiError | undefined)?.status;

  return (
    <aside
      ref={panelRef}
      className="kumo-peek fixed top-0 right-0 bottom-0 z-40 flex flex-col bg-[var(--bg)] border-l border-c shadow-[-8px_0_24px_rgba(0,0,0,0.08)] dark:shadow-[-8px_0_24px_rgba(0,0,0,0.4)]"
      style={{ width: mobile ? "100vw" : width }}
      aria-label={t("行のプレビュー")}
    >
      {!mobile && <div className="absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 cursor-col-resize hover:bg-[var(--accent)]/30 z-10" onPointerDown={onResizeStart} title={t("ドラッグで幅を変更")} />}
      <div className="h-11 shrink-0 flex items-center gap-0.5 px-2 border-b border-c">
        <button className="btn btn-ghost p-1.5" title={t("閉じる（Esc）")} aria-label={t("閉じる")} onClick={() => closePeek(navigate)}>
          <ChevronsRight size={17} />
        </button>
        <button className="btn btn-ghost p-1.5" title={t("全画面で開く")} aria-label={t("全画面で開く")} onClick={() => navigate(`/p/${id}`)}>
          <Maximize2 size={15} />
        </button>
        <button
          className="btn btn-ghost p-1.5"
          title={t("リンクをコピー")}
          aria-label={t("リンクをコピー")}
          onClick={() => {
            void navigator.clipboard.writeText(appUrl(`/p/${id}`));
            toast(t("リンクをコピーしました"));
          }}
        >
          <Link2 size={15} />
        </button>
        <span className="flex-1" />
        {nb.index >= 0 && nb.total > 1 && (
          <>
            <span className="text-[11px] text-faint tabular-nums mr-1">
              {nb.index + 1} / {nb.total}
            </span>
            <button className="btn btn-ghost p-1.5" title={t("前の行")} aria-label={t("前の行")} disabled={!nb.prev} onClick={() => nb.prev && openPeek(navigate, nb.prev)}>
              <ChevronUp size={16} />
            </button>
            <button className="btn btn-ghost p-1.5" title={t("次の行")} aria-label={t("次の行")} disabled={!nb.next} onClick={() => nb.next && openPeek(navigate, nb.next)}>
              <ChevronDown size={16} />
            </button>
          </>
        )}
      </div>
      <div className="kumo-peek-body flex-1 min-h-0 overflow-y-auto scrollbar-thin">
        {q.isLoading ? (
          <div className="py-16 flex justify-center">
            <Spinner />
          </div>
        ) : !page ? (
          <div className="py-16 text-center text-sm text-soft">{status === 403 ? t("このページへのアクセス権がありません") : t("ページが見つかりません")}</div>
        ) : (
          <div className="pb-[30vh]">
            <PageHeader key={page.id} page={page} canEdit={canEdit} compact />
            <div className="page-width full">
              {page.databaseId && (
                <div className="mt-2 mb-4">
                  <RowProperties page={page} canEdit={canEdit} />
                </div>
              )}
              {page.type === "doc" ? (
                <div className="mt-2">
                  <DocEditor key={page.id} page={page} canEdit={canEdit} />
                </div>
              ) : (
                <button className="btn mt-4" onClick={() => navigate(`/p/${page.id}`)}>
                  <Maximize2 size={14} /> {t("全画面で開く")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
