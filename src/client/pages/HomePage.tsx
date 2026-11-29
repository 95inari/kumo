import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Database, FileText, Gamepad2, LayoutDashboard, Menu as MenuIcon } from "lucide-react";
import { GameProjectDialog } from "../components/GameProjectDialog";

const ImportDialog = lazy(() => import("../import/ImportDialog"));
import { Api } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { useCreatePage } from "../lib/hooks";
import { formatDate, t } from "../lib/i18n";

export function HomePage() {
  const { me, sidebarOpen, setSidebarOpen, setViewingPage } = useApp();
  const recents = useQuery({ queryKey: ["recents"], queryFn: Api.recents });
  const createPage = useCreatePage();
  const [gameDialog, setGameDialog] = useState(false);
  const [importDialog, setImportDialog] = useState(false);
  useEffect(() => {
    document.title = `${t("ホーム")} - Kumo`;
    setViewingPage(null);
  }, [setViewingPage]);
  const hour = new Date().getHours();
  const greet =
    hour < 5 ? t("こんばんは、{0}さん", me.name) : hour < 11 ? t("おはようございます、{0}さん", me.name) : hour < 18 ? t("こんにちは、{0}さん", me.name) : t("こんばんは、{0}さん", me.name);

  return (
    <div className="flex-1 overflow-y-auto">
      {!sidebarOpen && (
        <button className="btn btn-ghost p-1.5 m-2" onClick={() => setSidebarOpen(true)}>
          <MenuIcon size={18} />
        </button>
      )}
      <div className="max-w-4xl mx-auto px-6 py-16">
        <h1 className="text-3xl font-bold text-center mb-12">{greet}</h1>
        <section className="mb-12">
          <button
            onClick={() => setGameDialog(true)}
            className="w-full text-left rounded-xl border border-c p-4 mb-3 hover-bg flex items-center gap-4 bg-gradient-to-r from-[color-mix(in_srgb,var(--accent)_10%,transparent)] to-transparent"
          >
            <span className="h-11 w-11 rounded-lg bg-[var(--accent)] text-white flex items-center justify-center shrink-0">
              <Gamepad2 size={22} />
            </span>
            <span className="min-w-0">
              <span className="block font-semibold">{t("ゲーム開発プロジェクトを作成")}</span>
              <span className="block text-xs text-soft mt-0.5">{t("マイルストーン・タスク（ガント）・スプリント・バグ・アセット・キャラクター・シナリオ（分岐フロー）・GDD をまとめて用意")}</span>
            </span>
          </button>
          <button onClick={() => setImportDialog(true)} className="w-full text-left rounded-xl border border-c px-4 py-3 mb-6 hover-bg flex items-center gap-3 text-sm">
            <span className="text-lg">📥</span>
            <span className="min-w-0">
              <span className="font-medium">{t("Notion から取り込む")}</span>
              <span className="text-xs text-soft ml-2">{t("Notion で「Markdown と CSV」形式で書き出した ZIP をそのまま読み込めます")}</span>
            </span>
          </button>
          <h2 className="text-sm text-faint mb-3">{t("新規作成")}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              { type: "doc" as const, icon: <FileText />, title: t("ドキュメント"), desc: t("ブロックで書くページ") },
              { type: "board" as const, icon: <LayoutDashboard />, title: t("ボード"), desc: t("付箋・図形・矢印の無限キャンバス") },
              { type: "database" as const, icon: <Database />, title: t("データベース"), desc: t("テーブル・カンバン・カレンダー") },
            ].map((x) => (
              <button key={x.type} onClick={() => createPage({ type: x.type })} className="text-left rounded-xl border border-c p-4 hover-bg">
                <div className="text-soft mb-2">{x.icon}</div>
                <div className="font-medium">{x.title}</div>
                <div className="text-xs text-faint mt-0.5">{x.desc}</div>
              </button>
            ))}
          </div>
        </section>
        <section>
          <h2 className="text-sm text-faint mb-3">{t("最近見たページ")}</h2>
          {(recents.data ?? []).length === 0 && <div className="text-sm text-faint">{t("まだありません。左のサイドバーや上のボタンからページを作成してください。")}</div>}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {(recents.data ?? []).slice(0, 8).map((p) => (
              <Link key={p.id} to={`/p/${p.id}`} className="rounded-xl border border-c overflow-hidden hover-bg">
                <div className="h-14 bg-soft" />
                <div className="px-3 pb-3 -mt-4">
                  <div className="text-2xl">{p.icon ?? defaultIcon(p.type)}</div>
                  <div className="font-medium text-sm truncate mt-1">{pageTitle(p)}</div>
                  <div className="text-[11px] text-faint">{formatDate(p.updatedAt)}</div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      </div>
      <GameProjectDialog open={gameDialog} onClose={() => setGameDialog(false)} />
      {importDialog && (
        <Suspense fallback={null}>
          <ImportDialog open={importDialog} onClose={() => setImportDialog(false)} />
        </Suspense>
      )}
    </div>
  );
}
