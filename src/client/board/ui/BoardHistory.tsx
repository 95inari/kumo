import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { CaptureUpdateAction, exportToSvg, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { BoardFile } from "../../../shared/board";
import { api as request } from "../../lib/api";
import { useApp } from "../../lib/app";
import { formatDateTime, m, t } from "../../lib/i18n";
import { Avatar, Modal, Spinner, toast } from "../../components/ui";
import { byZOrder } from "../sync";
import { isMac } from "./context";

interface Version {
  id: string;
  createdAt: number;
  /** 「復元前の自動保存」など。自動で残した版にはない */
  name?: string;
  by: string[];
}

interface VersionContent {
  elements: ExcalidrawElement[];
  files: Record<string, BoardFile>;
}

const when = (ms: number) => formatDateTime(ms, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

const toBinaryFiles = (files: Record<string, BoardFile>) =>
  Object.fromEntries(Object.values(files).map((f) => [f.id, { id: f.id, mimeType: f.mimeType, dataURL: f.url, created: f.created }])) as unknown as BinaryFiles;

const nonce = () => 1 + Math.floor(Math.random() * 2 ** 31);

/** 版の要素を Excalidraw の形にそろえる（重なり順で並べてから。並べないと順番が振り直されてしまう） */
const versionElements = (content: VersionContent) => restoreElements(byZOrder([...content.elements]) as never, null) as ExcalidrawElement[];

/**
 * ボードの版の履歴。サーバー（BoardRoom）が開いた時点と編集中10分ごとに残した版を一覧し、選んだ版に戻す。
 * 戻すのは画面側で行うので、戻したあとも元に戻す（Ctrl+Z）で取り消せる
 */
export function BoardHistory({ api, pageId, open, onClose }: { api: ExcalidrawImperativeAPI; pageId: string; open: boolean; onClose: () => void }) {
  const { userById } = useApp();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Version | null>(null);
  const [content, setContent] = useState<VersionContent | null>(null);
  const [busy, setBusy] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (before?: string) => {
      try {
        const r = await request<{ snapshots: Version[]; nextCursor?: string }>(`/api/pages/${pageId}/versions?limit=50${before ? `&before=${before}` : ""}`);
        setVersions((v) => (before ? [...(v ?? []), ...r.snapshots] : r.snapshots));
        setCursor(r.nextCursor);
      } catch {
        setVersions((v) => v ?? []);
        setError(t("履歴を読み込めませんでした"));
      }
    },
    [pageId],
  );

  useEffect(() => {
    if (!open) return;
    setVersions(null);
    setCursor(undefined);
    setSelected(null);
    setContent(null);
    setError(null);
    void load();
  }, [open, load]);

  // 選んだ版の中身を読む
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setContent(null);
    request<VersionContent>(`/api/pages/${pageId}/versions/${selected.id}`)
      .then((c) => !cancelled && setContent(c))
      .catch(() => !cancelled && setError(t("この版を読み込めませんでした")));
    return () => {
      cancelled = true;
    };
  }, [selected, pageId]);

  // プレビュー（SVG）
  useEffect(() => {
    const box = previewRef.current;
    if (!box) return;
    box.replaceChildren();
    if (!content) return;
    const elements = versionElements(content);
    if (!elements.length) {
      box.textContent = t("何も描かれていない状態です");
      return;
    }
    let cancelled = false;
    exportToSvg({
      elements,
      files: toBinaryFiles(content.files),
      appState: { exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: false },
      exportPadding: 24,
      skipInliningFonts: true,
    })
      .then((svg: SVGSVGElement) => {
        if (cancelled) return;
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.style.width = "100%";
        svg.style.height = "100%";
        box.replaceChildren(svg);
      })
      .catch(() => {
        if (!cancelled) box.textContent = t("プレビューを表示できませんでした");
      });
    return () => {
      cancelled = true;
    };
  }, [content]);

  const restore = async () => {
    if (!selected || !content) return;
    setBusy(true);
    try {
      // 戻す前の状態も版として残しておく（名前は日本語のまま保存し、表示するときに訳す）
      await request(`/api/pages/${pageId}/versions?name=${encodeURIComponent(m("復元前の自動保存"))}`, { method: "POST" });
      const snap = versionElements(content);
      const current = api.getSceneElementsIncludingDeleted();
      const currentVersion = new Map(current.map((e) => [e.id, e.version]));
      const inSnap = new Set(snap.map((e) => e.id));
      const now = Date.now();
      // 版の要素は古い version のままだと、他の人の画面で「手元の方が新しい」とみなされて反映されない。今より上げて書き戻す
      const next = [
        ...snap.map((e) => ({ ...e, isDeleted: false, version: Math.max(currentVersion.get(e.id) ?? 0, e.version) + 1, versionNonce: nonce(), updated: now })),
        ...current
          .filter((e) => !inSnap.has(e.id))
          .map((e) => (e.isDeleted ? e : { ...e, isDeleted: true, version: e.version + 1, versionNonce: nonce(), updated: now })),
      ];
      const have = api.getFiles();
      const add = Object.values(toBinaryFiles(content.files)).filter((f) => !have[f.id]);
      if (add.length) api.addFiles(add as BinaryFileData[]);
      api.updateScene({ elements: byZOrder(next) as never, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      toast(t("{0} の版に戻しました（{1} で取り消せます）", when(selected.createdAt), isMac ? "⌘Z" : "Ctrl+Z"));
      onClose();
    } catch {
      toast(t("この版に戻せませんでした"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={t("ボードの版の履歴")} width={920}>
      {/* Excalidraw はキー操作をページ全体で受けるので、ここでの操作がボードに届かないようにする */}
      <div className="flex flex-col sm:flex-row h-[70vh] min-h-[360px]" onKeyDown={(e) => e.stopPropagation()}>
        <div className="sm:w-64 max-h-[40%] sm:max-h-none shrink-0 border-b sm:border-b-0 sm:border-r border-c overflow-auto scrollbar-thin">
          {error && <div className="px-3 py-2 text-xs text-red-500">{error}</div>}
          {versions === null ? (
            <div className="p-4 flex items-center gap-2 text-sm text-faint">
              <Spinner /> {t("読み込み中…")}
            </div>
          ) : versions.length === 0 ? (
            <div className="p-4 text-sm text-faint leading-relaxed">{t("まだ履歴がありません。ボードを開いた時点の状態と、編集中は10分ごとの状態が自動で残ります。")}</div>
          ) : (
            versions.map((v) => {
              const names = v.by
                .map((u) => userById(u)?.name)
                .filter(Boolean)
                .join(t("、"));
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelected(v)}
                  className={clsx("block w-full text-left px-3 py-2 hover-bg", selected?.id === v.id && "active-bg")}
                >
                  <div className="text-sm font-medium">{when(v.createdAt)}</div>
                  {v.name && <div className="text-xs text-faint">{t(v.name)}</div>}
                  {names && (
                    <div className="mt-1 flex items-center gap-1.5 min-w-0">
                      <span className="flex -space-x-1 shrink-0">
                        {v.by.slice(0, 3).map((u) => (
                          <Avatar key={u} user={userById(u)} size={16} />
                        ))}
                      </span>
                      <span className="text-xs text-faint truncate">{names}</span>
                    </div>
                  )}
                </button>
              );
            })
          )}
          {cursor && (
            <button type="button" className="block w-full px-3 py-2 text-xs text-soft hover-bg" onClick={() => void load(cursor)}>
              {t("さらに読み込む")}
            </button>
          )}
        </div>
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 p-3">
            <div ref={previewRef} className="w-full h-full flex items-center justify-center text-sm text-faint rounded border border-c bg-white overflow-hidden" />
          </div>
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-c">
            <span className="text-xs text-faint">
              {selected ? (content ? t("{0} の状態", when(selected.createdAt)) : t("読み込み中…")) : t("左の一覧から版を選ぶと、ここに表示されます")}
            </span>
            <button type="button" className="btn btn-primary shrink-0" disabled={!content || busy} onClick={() => void restore()}>
              {t("この版に戻す")}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
