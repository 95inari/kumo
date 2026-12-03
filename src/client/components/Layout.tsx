import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { useApp } from "../lib/app";
import { Sidebar } from "./Sidebar";
import { InboxDialog, SearchDialog, TemplatesDialog, TrashDialog } from "./Dialogs";
import { GameProjectDialog } from "./GameProjectDialog";
import { RowPeek } from "./RowPeek";
import { CaptureHost } from "../capture/host";
import { useQuery } from "@tanstack/react-query";
import { Api } from "../lib/api";
import { t } from "../lib/i18n";

/** デモモードのときだけ、画面の上に注意書きを出す */
function DemoBanner() {
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: Api.authConfig, staleTime: Infinity });
  const demo = cfg.data?.demo;
  if (!demo) return null;
  return (
    <div className="shrink-0 px-4 py-1.5 text-[12.5px] bg-amber-50 text-amber-900 border-b border-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-900 flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{t("これは Kumo のデモです。だれでも見られて、1時間ごとに最初の状態に戻ります。個人情報は入力しないでください。")}</span>
      <a href={demo.repoUrl} target="_blank" rel="noreferrer" className="font-medium underline">
        {t("自分の環境に立てる")}
      </a>
    </div>
  );
}

const ImportDialog = lazy(() => import("../import/ImportDialog"));

export function Layout({ children }: { children: ReactNode }) {
  const { sidebarOpen, setSidebarOpen } = useApp();
  const [search, setSearch] = useState(false);
  const [trash, setTrash] = useState(false);
  const [inbox, setInbox] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [gameProject, setGameProject] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((s) => !s);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setSidebarOpen(!sidebarOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen, setSidebarOpen]);

  return (
    <div className="h-full flex overflow-hidden">
      {/* モバイルではオーバーレイ */}
      {sidebarOpen && <div className="md:hidden fixed inset-0 z-40 bg-black/30" onClick={() => setSidebarOpen(false)} />}
      {/* 重なり順はモバイル（オーバーレイ）のときだけ上げる。PC で上げるとページ本文のメニューがサイドバーの下に隠れる */}
      <aside
        className={clsx(
          "shrink-0 border-r border-c z-50 md:z-auto transition-[margin,transform] duration-200",
          "fixed md:relative inset-y-0 left-0 w-[260px]",
          sidebarOpen ? "translate-x-0 md:ml-0" : "-translate-x-full md:translate-x-0 md:-ml-[260px]",
        )}
      >
        <Sidebar
          onSearch={() => setSearch(true)}
          onTrash={() => setTrash(true)}
          onInbox={() => setInbox(true)}
          onTemplates={() => setTemplates(true)}
          onGameProject={() => setGameProject(true)}
          onImport={() => setImporting(true)}
        />
      </aside>
      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        <DemoBanner />
        {children}
      </main>
      {/* データベースの行を右側に開くパネル（?peek=行ID） */}
      <RowPeek />
      {/* 選んだ文章をデータベースに入れるダイアログ（openCapture で開く） */}
      <CaptureHost />
      <SearchDialog open={search} onClose={() => setSearch(false)} />
      <TrashDialog open={trash} onClose={() => setTrash(false)} />
      <InboxDialog open={inbox} onClose={() => setInbox(false)} />
      <TemplatesDialog open={templates} onClose={() => setTemplates(false)} />
      <GameProjectDialog open={gameProject} onClose={() => setGameProject(false)} />
      {importing && (
        <Suspense fallback={null}>
          <ImportDialog open={importing} onClose={() => setImporting(false)} />
        </Suspense>
      )}
    </div>
  );
}
