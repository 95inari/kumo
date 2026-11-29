import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CheckCircle2, FileUp, FolderTree, Upload } from "lucide-react";
import { useApp } from "../lib/app";
import { formatDate, t } from "../lib/i18n";
import { Modal, Spinner, Toggle, toast } from "../components/ui";
import { buildModel, filesFromEntries, readFiles, topFolderOf, type NNode, type NotionModel } from "./notion";
import { runImport, type ImportProgress, type ImportResult } from "./runner";

const today = () => formatDate(Date.now());

function TreePreview({ nodes, depth = 0 }: { nodes: NNode[]; depth?: number }) {
  const shown = nodes.slice(0, depth === 0 ? 30 : 8);
  return (
    <div>
      {shown.map((n, i) => (
        <div key={n.key + i}>
          <div className="flex items-center gap-1.5 py-0.5 text-[13px]" style={{ paddingLeft: depth * 16 }}>
            <span>{n.kind === "database" ? "🗂️" : n.kind === "folder" ? "📁" : "📄"}</span>
            <span className="truncate">{n.title}</span>
            {n.kind === "database" && <span className="text-[11px] text-faint shrink-0">{t("{0} 行", n.rows?.length ?? 0)}</span>}
          </div>
          {depth < 2 && n.children.length > 0 && <TreePreview nodes={n.children} depth={depth + 1} />}
        </div>
      ))}
      {nodes.length > shown.length && (
        <div className="text-[11px] text-faint py-0.5" style={{ paddingLeft: depth * 16 }}>
          {t("ほか {0} 件", nodes.length - shown.length)}
        </div>
      )}
    </div>
  );
}

/** Notion の書き出し（Markdown と CSV の ZIP）を取り込む */
export default function ImportDialog({ open, onClose, parentId = null }: { open: boolean; onClose: () => void; parentId?: string | null }) {
  const { users } = useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [model, setModel] = useState<NotionModel | null>(null);
  const [fileNames, setFileNames] = useState<string[]>([]);
  const [wrap, setWrap] = useState(true);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const running = !!progress && progress.phase !== "done";
  // フォルダ選択（React の型に webkitdirectory がないので属性で付ける）
  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
  });

  const reset = () => {
    setModel(null);
    setFileNames([]);
    setProgress(null);
    setResult(null);
    setStatus(null);
  };

  const load = async (files: File[]) => {
    if (!files.length) return;
    reset();
    const folder = files.length > 3 ? topFolderOf(files[0]) : "";
    setFileNames(folder ? [t("{0}（{1} ファイル）", folder, files.length)] : files.map((f) => f.name));
    setStatus(t("ファイルを読み込み中…"));
    try {
      const entries = await readFiles(files, setStatus);
      const m = buildModel(entries);
      if (!m.roots.length) {
        setStatus(null);
        toast(t("取り込めるページが見つかりませんでした（Notion の「Markdown と CSV」形式で書き出した ZIP を選んでください）"), "error");
        return;
      }
      setModel(m);
      setStatus(null);
    } catch (e) {
      setStatus(null);
      toast(t("読み込みに失敗しました：{0}", (e as Error).message), "error");
    }
  };

  const start = async () => {
    if (!model) return;
    setProgress({ phase: "pages", done: 0, total: 1, current: "" });
    try {
      const r = await runImport(model, {
        parentId,
        wrapTitle: wrap ? t("Notion から取り込み（{0}）", today()) : null,
        users,
        onProgress: setProgress,
      });
      setResult(r);
      await Promise.all([qc.invalidateQueries({ queryKey: ["pages"] }), qc.invalidateQueries({ queryKey: ["database-any"] })]);
    } catch (e) {
      toast(t("取り込みに失敗しました：{0}", (e as Error).message), "error");
      setProgress(null);
    }
  };

  const close = () => {
    if (running) return;
    reset();
    onClose();
  };

  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;

  return (
    <Modal open={open} onClose={close} title={t("Notion から取り込む")} width={600}>
      <div className="p-4 space-y-4 text-sm">
        {!model && !result && (
          <>
            <ol className="text-[13px] text-soft space-y-1 list-decimal pl-5">
              <li>
                {t("Notion で書き出したいページ（ワークスペース全体なら「設定 → 一般 → コンテンツをすべてエクスポート」）の「…」→「")}
                <b>{t("エクスポート")}</b>
                {t("」")}
              </li>
              <li>
                {t("形式は「")}
                <b>{t("Markdown と CSV")}</b>
                {t("」、「サブページを含める」をオン、「サブページ用のフォルダを作成」をオン")}
              </li>
              <li>{t("ダウンロードした ZIP をそのままここにドロップ（解凍は不要です。Safari などで自動的に展開されたときは、そのフォルダをドロップ）")}</li>
            </ol>
            <div
              className={clsx(
                "rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors",
                dragOver ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_8%,transparent)]" : "border-c hover-bg",
              )}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                // フォルダは中身をたどる（項目はこのイベントの中で取り出しておく必要がある）
                const roots = [...e.dataTransfer.items]
                  .map((i) => (i.kind === "file" ? i.webkitGetAsEntry?.() : null))
                  .filter((x): x is FileSystemEntry => !!x);
                const plain = [...e.dataTransfer.files];
                if (!roots.some((r) => r.isDirectory)) return void load(plain);
                setStatus(t("フォルダを読み込み中…"));
                void filesFromEntries(roots, setStatus)
                  .then(load)
                  .catch((err) => {
                    setStatus(null);
                    toast(t("フォルダを読み込めませんでした：{0}", (err as Error).message), "error");
                  });
              }}
            >
              {status ? (
                <div className="flex items-center justify-center gap-2 text-soft">
                  <Spinner /> {status}
                </div>
              ) : (
                <>
                  <FileUp className="mx-auto mb-2 text-faint" size={28} />
                  <div className="font-medium">{t("ZIP ファイル・フォルダをドロップ、またはクリックして選択")}</div>
                  <div className="text-xs text-faint mt-1">{t(".zip（Notion の書き出し）や展開済みのフォルダのほか、.md・.csv も直接取り込めます")}</div>
                  <button
                    type="button"
                    className="btn btn-ghost text-xs mt-2"
                    onClick={(e) => {
                      e.stopPropagation();
                      folderRef.current?.click();
                    }}
                  >
                    {t("フォルダを選ぶ")}
                  </button>
                </>
              )}
            </div>
            <input
              ref={folderRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void load([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".zip,.md,.csv,.markdown"
              hidden
              onChange={(e) => {
                void load([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </>
        )}

        {model && !result && (
          <>
            <div className="flex items-center gap-2 text-xs text-soft">
              <FolderTree size={15} />
              <span className="truncate">{fileNames.join(t("、"))}</span>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              {[
                [t("ページ::複数"), model.counts.pages],
                [t("データベース"), model.counts.databases],
                [t("行"), model.counts.rows],
                [t("画像・ファイル"), model.counts.files],
              ].map(([label, n]) => (
                <div key={label as string} className="rounded-lg border border-c py-2">
                  <div className="text-lg font-semibold tabular-nums">{n as number}</div>
                  <div className="text-[11px] text-faint">{label}</div>
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-c p-2 max-h-[30vh] overflow-auto scrollbar-thin">
              <TreePreview nodes={model.roots} />
            </div>
            <label className="flex items-center justify-between gap-3">
              <span>
                {t("「Notion から取り込み（{0}）」というページの中にまとめる", today())}
                <span className="block text-xs text-faint">{parentId ? t("オフにするとこのページに直接並びます") : t("オフにするとワークスペースのトップに直接並びます")}</span>
              </span>
              <Toggle checked={wrap} onChange={setWrap} disabled={running} />
            </label>
            {progress ? (
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                  <div className="h-full bg-[var(--accent)] transition-[width]" style={{ width: `${pct}%` }} />
                </div>
                <div className="flex justify-between text-xs text-soft gap-2">
                  <span className="truncate">
                    {progress.phase === "pages" ? t("ページとデータベースを作成中：{0}", progress.current) : t("本文・画像を取り込み中：{0}", progress.current)}
                  </span>
                  <span className="tabular-nums shrink-0">
                    {progress.done}/{progress.total}
                  </span>
                </div>
                <div className="text-[11px] text-faint">{t("取り込みが終わるまでこの画面を閉じないでください。")}</div>
              </div>
            ) : (
              <div className="flex justify-end gap-2">
                <button className="btn" onClick={reset}>
                  {t("選び直す")}
                </button>
                <button className="btn btn-primary" onClick={start}>
                  <Upload size={14} /> {t("取り込む")}
                </button>
              </div>
            )}
          </>
        )}

        {result && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-base font-medium">
              <CheckCircle2 className="text-emerald-500" size={20} /> {t("取り込みが完了しました")}
            </div>
            <div className="text-soft">
              {t("ページ {0}・データベース {1}（{2} 行）・画像やファイル {3} を取り込みました。", result.pages, result.databases, result.rows, result.files)}
            </div>
            {result.errors.length > 0 && (
              <details className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3 py-2">
                <summary className="cursor-pointer text-[13px]">{t("うまく取り込めなかったもの（{0} 件）", result.errors.length)}</summary>
                <ul className="mt-2 space-y-1 text-xs max-h-40 overflow-auto">
                  {result.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex justify-end gap-2">
              <button className="btn" onClick={reset}>
                {t("続けて取り込む")}
              </button>
              {result.rootId && (
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const id = result.rootId!;
                    close();
                    navigate(`/p/${id}`);
                  }}
                >
                  {t("開く")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
