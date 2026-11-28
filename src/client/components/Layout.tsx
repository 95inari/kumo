import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { useApp } from "../lib/app";
import { Sidebar } from "./Sidebar";
import { InboxDialog, SearchDialog, TemplatesDialog, TrashDialog } from "./Dialogs";
import { GameProjectDialog } from "./GameProjectDialog";
import { RowPeek } from "./RowPeek";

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
      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">{children}</main>
      {/* データベースの行を右側に開くパネル（?peek=行ID） */}
      <RowPeek />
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
