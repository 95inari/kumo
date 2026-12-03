import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  ArrowLeftRight,
  ChevronRight,
  Copy,
  Download,
  FolderInput,
  History,
  LayoutTemplate,
  Link2,
  Menu as MenuIcon,
  MessageSquare,
  MoreHorizontal,
  RotateCcw,
  Star,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  Clapperboard,
} from "lucide-react";
import { atLeast } from "../../shared/types";
import { Api, ApiError, api } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { usePageActions } from "../lib/hooks";
import { formatDateTime, formatNumber, t } from "../lib/i18n";
import { Avatar, MenuButton, Modal, Spinner, toast } from "../components/ui";
import { ShareDialog } from "../components/ShareDialog";
import { MoveDialog } from "../components/MoveDialog";
import { PageHeader } from "./PageHeader";
import { DocEditor, type DocPanel } from "../editor/DocEditor";
import type { KumoEditor } from "../editor/schema";
import { DatabaseView } from "../database/DatabaseView";
import { RowProperties } from "../database/RowProperties";
import { ChatView } from "../chat/ChatView";

const BoardEditor = lazy(() => import("../board/BoardEditor"));

/** サーバーが Content-Disposition を付けるファイルをダウンロード */
function download(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function PageView() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me, setViewingPage, viewers, userById, sidebarOpen, setSidebarOpen } = useApp();
  const actions = usePageActions();
  const q = useQuery({ queryKey: ["page", id], queryFn: () => Api.page(id) });
  const [share, setShare] = useState(false);
  const [moving, setMoving] = useState(false);
  const [panel, setPanel] = useState<DocPanel>(null);
  const [speakerExport, setSpeakerExport] = useState(false);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const editorRef = useRef<KumoEditor | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const onEditor = useCallback((e: KumoEditor | null) => (editorRef.current = e), []);

  useEffect(() => {
    setViewingPage(id);
    setPanel(null);
    return () => setViewingPage(null);
  }, [id, setViewingPage]);

  useEffect(() => {
    const p = q.data?.page;
    if (p) document.title = `${p.icon ? p.icon + " " : ""}${pageTitle(p)} - Kumo`;
  }, [q.data?.page]);

  if (q.isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (q.error || !q.data) {
    const status = (q.error as ApiError | undefined)?.status;
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-soft">
        {!sidebarOpen && (
          <button className="btn btn-ghost absolute top-2 left-2" onClick={() => setSidebarOpen(true)}>
            <MenuIcon size={18} />
          </button>
        )}
        <div className="text-lg">{status === 403 ? t("このページへのアクセス権がありません") : t("ページが見つかりません")}</div>
        <Link to="/" className="btn">
          {t("ホームに戻る")}
        </Link>
      </div>
    );
  }

  const { page, ancestors, isFavorite } = q.data;
  const canEdit = atLeast(page.access, "edit") && !page.archivedAt;
  const others = (viewers[page.id] ?? []).filter((u) => u !== me.id);
  const isBoard = page.type === "board";
  const isChat = page.type === "chat";

  const exportMarkdown = async () => {
    const ed = editorRef.current;
    if (!ed) return;
    const md = `# ${pageTitle(page)}\n\n` + (await ed.blocksToMarkdownLossy(ed.document));
    const blob = new Blob([md], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${pageTitle(page).replace(/[\\/:*?"<>|]/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importMarkdown = async (file: File) => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = await file.text();
    const blocks = await ed.tryParseMarkdownToBlocks(text);
    const last = ed.document[ed.document.length - 1];
    ed.insertBlocks(blocks, last, "after");
    toast(t("{0} ブロックを読み込みました", formatNumber(blocks.length)));
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* トップバー */}
      <div className="h-11 shrink-0 flex items-center gap-1 px-2 border-b border-transparent">
        {!sidebarOpen && (
          <button className="btn btn-ghost p-1.5" onClick={() => setSidebarOpen(true)} title={t("サイドバーを開く")}>
            <MenuIcon size={18} />
          </button>
        )}
        <nav className="flex items-center min-w-0 flex-1 text-sm overflow-hidden">
          {ancestors.map((a) => (
            <span key={a.id} className="flex items-center min-w-0 shrink">
              <Link to={`/p/${a.id}`} className="truncate px-1.5 py-0.5 rounded hover-bg text-soft max-w-[160px]">
                {a.icon ?? defaultIcon(a.type)} {pageTitle(a)}
              </Link>
              <ChevronRight size={14} className="text-faint shrink-0" />
            </span>
          ))}
          <span className="truncate px-1.5 py-0.5">
            {page.icon ?? defaultIcon(page.type)} {pageTitle(page)}
          </span>
        </nav>
        <div className="flex items-center gap-1 shrink-0">
          {(page.type === "doc" || page.type === "board" || isChat) && (
            <span title={status === "connected" ? t("リアルタイム同期中") : t("接続中…")} className={clsx("px-1", status === "connected" ? "text-emerald-500" : "text-amber-500")}>
              {status === "connected" ? <Wifi size={15} /> : <WifiOff size={15} />}
            </span>
          )}
          {others.length > 0 && (
            <div className="flex -space-x-1.5 mr-1" title={t("{0} が閲覧中", others.map((u) => userById(u)?.name).join(", "))}>
              {others.slice(0, 5).map((u) => (
                <Avatar key={u} user={userById(u)} size={24} ring />
              ))}
              {others.length > 5 && <span className="text-xs text-faint pl-2">+{others.length - 5}</span>}
            </div>
          )}
          <button className="btn btn-ghost text-sm" onClick={() => setShare(true)}>
            {t("共有")}
          </button>
          {page.type === "doc" && (
            <>
              <button className={clsx("btn btn-ghost p-1.5", panel === "comments" && "active-bg")} title={t("コメント一覧")} onClick={() => setPanel(panel === "comments" ? null : "comments")}>
                <MessageSquare size={16} />
              </button>
              <button className={clsx("btn btn-ghost p-1.5", panel === "history" && "active-bg")} title={t("ページ履歴")} onClick={() => setPanel(panel === "history" ? null : "history")}>
                <History size={16} />
              </button>
            </>
          )}
          <button className="btn btn-ghost p-1.5" title={isFavorite ? t("お気に入りから外す") : t("お気に入りに追加")} onClick={() => actions.favorite(page.id, !isFavorite)}>
            <Star size={16} className={isFavorite ? "fill-yellow-400 text-yellow-400" : ""} />
          </button>
          <MenuButton
            placement="bottom-end"
            button={({ onClick }) => (
              <button className="btn btn-ghost p-1.5" onClick={onClick}>
                <MoreHorizontal size={16} />
              </button>
            )}
            items={() => [
              ...(page.type !== "board" && !isChat
                ? [
                    {
                      label: page.fullWidth ? t("標準の幅に戻す") : t("全幅表示"),
                      icon: <ArrowLeftRight size={15} />,
                      disabled: !canEdit,
                      onClick: async () => {
                        await Api.updatePage(page.id, { fullWidth: !page.fullWidth });
                        await qc.invalidateQueries({ queryKey: ["page", page.id] });
                      },
                    },
                  ]
                : []),
              { label: t("リンクをコピー"), icon: <Link2 size={15} />, onClick: () => actions.copyLink(page.id) },
              { label: t("複製"), icon: <Copy size={15} />, onClick: () => actions.duplicate(page.id) },
              { label: t("移動…"), icon: <FolderInput size={15} />, onClick: () => setMoving(true), disabled: !canEdit || !!page.databaseId },
              {
                label: page.isTemplate ? t("テンプレートを解除") : t("テンプレートにする"),
                icon: <LayoutTemplate size={15} />,
                disabled: !canEdit || isChat,
                onClick: async () => {
                  await Api.updatePage(page.id, { isTemplate: !page.isTemplate });
                  await actions.refresh();
                  toast(page.isTemplate ? t("テンプレートを解除しました") : t("テンプレートに登録しました（サイドバーの「テンプレート」から使えます）"));
                },
              },
              ...(page.type === "doc"
                ? [
                    { divider: true, label: "" },
                    { label: t("Markdown でエクスポート"), icon: <Download size={15} />, onClick: exportMarkdown },
                    { label: t("Markdown を読み込む"), icon: <Upload size={15} />, onClick: () => importRef.current?.click(), disabled: !canEdit },
                  ]
                : []),
              ...(page.type === "doc" || page.type === "database"
                ? [
                    { divider: true, label: "" },
                    {
                      label: page.type === "database" ? t("台本を書き出し（全シーン・CSV）") : t("台本を書き出し（CSV）"),
                      icon: <Clapperboard size={15} />,
                      onClick: () => download(`/api/scenario/${page.type === "database" ? "databases" : "pages"}/${page.id}/export?format=csv`),
                    },
                    {
                      label: page.type === "database" ? t("台本を書き出し（全シーン・JSON）") : t("台本を書き出し（JSON）"),
                      icon: <Clapperboard size={15} />,
                      onClick: () => download(`/api/scenario/${page.type === "database" ? "databases" : "pages"}/${page.id}/export?format=json`),
                    },
                    { label: t("話者ごとの台本（ボイス収録用）…"), icon: <Clapperboard size={15} />, onClick: () => setSpeakerExport(true) },
                  ]
                : []),
              { divider: true, label: "" },
              { label: t("ゴミ箱に移動"), icon: <Trash2 size={15} />, danger: true, disabled: !canEdit, onClick: () => actions.archive(page.id, page.id) },
              {
                label: (
                  <span className="text-[11px] text-faint">
                    {t("最終更新 {0}", formatDateTime(page.updatedAt))}
                    {page.updatedBy && userById(page.updatedBy) ? ` · ${userById(page.updatedBy)!.name}` : ""}
                  </span>
                ),
                disabled: true,
              },
            ]}
          />
        </div>
      </div>

      {page.archivedAt && (
        <div className="shrink-0 bg-red-500 text-white text-sm flex items-center justify-center gap-3 py-1.5">
          {t("このページはゴミ箱にあります")}
          <button
            className="btn text-xs bg-transparent text-white border-white/60 hover:bg-white/10"
            onClick={async () => {
              await Api.restorePage(page.id);
              await actions.refresh();
            }}
          >
            <RotateCcw size={13} /> {t("復元")}
          </button>
          {page.access === "full" && (
            <button
              className="btn text-xs bg-transparent text-white border-white/60 hover:bg-white/10"
              onClick={async () => {
                if (!confirm(t("完全に削除します。元に戻せません。よろしいですか？"))) return;
                await Api.deletePermanently(page.id);
                await actions.refresh();
                navigate("/");
              }}
            >
              {t("完全に削除")}
            </button>
          )}
        </div>
      )}
      {page.access === "view" && !page.archivedAt && <div className="shrink-0 text-center text-xs py-1 bg-soft text-soft">{t("閲覧のみの権限です")}</div>}

      {isBoard ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="shrink-0 border-b border-c">
            <PageHeader page={page} canEdit={canEdit} compact />
          </div>
          <div className="flex-1 min-h-0">
            <Suspense fallback={<div className="h-full flex items-center justify-center"><Spinner /></div>}>
              <BoardEditor key={page.id} pageId={page.id} readOnly={!canEdit} onStatus={setStatus} />
            </Suspense>
          </div>
        </div>
      ) : isChat ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="shrink-0 border-b border-c">
            <PageHeader page={page} canEdit={canEdit} compact />
          </div>
          <ChatView key={page.id} page={page} canEdit={canEdit} onStatus={setStatus} />
        </div>
      ) : (
        <div className={clsx("flex-1 overflow-y-auto scrollbar-thin", panel && "md:pr-[360px]")}>
          <PageHeader key={page.id} page={page} canEdit={canEdit} onEnter={() => editorRef.current?.focus()} />
          <div className={`page-width ${page.fullWidth ? "full" : ""} pb-[30vh]`}>
            {page.databaseId && (
              <div className="mt-2 mb-4">
                <RowProperties page={page} canEdit={canEdit} />
              </div>
            )}
            {page.type === "doc" && (
              <div className="mt-2">
                <DocEditor key={page.id} page={page} canEdit={canEdit} panel={panel} onPanel={setPanel} onEditor={onEditor} onStatus={setStatus} />
                <Backlinks pageId={page.id} />
              </div>
            )}
            {page.type === "database" && (
              <div className="mt-4">
                <DatabaseView key={page.id} databaseId={page.id} readOnly={!canEdit} />
              </div>
            )}
          </div>
        </div>
      )}
      <input
        ref={importRef}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importMarkdown(f);
          e.target.value = "";
        }}
      />
      <ShareDialog open={share} onClose={() => setShare(false)} pageId={page.id} />
      {speakerExport && <SpeakerExportDialog kind={page.type === "database" ? "databases" : "pages"} id={page.id} onClose={() => setSpeakerExport(false)} />}
      <MoveDialog open={moving} onClose={() => setMoving(false)} page={page} />
    </div>
  );
}

function Backlinks({ pageId }: { pageId: string }) {
  const q = useQuery({ queryKey: ["backlinks", pageId], queryFn: () => Api.backlinks(pageId), staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <div className="mt-12 border-t border-c pt-3 text-sm">
      <button className="text-faint hover:underline" onClick={() => setOpen(!open)}>
        {t("{0} 件のバックリンク", formatNumber(list.length))}
      </button>
      {open && (
        <div className="mt-2 space-y-0.5">
          {list.map((p) => (
            <Link key={p.id} to={`/p/${p.id}`} className="flex items-center gap-2 px-2 py-1 rounded hover-bg">
              <span>{p.icon ?? defaultIcon(p.type)}</span>
              <span className="truncate">{pageTitle(p)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** 話者ごとの台本（ボイス収録用）の書き出し */
function SpeakerExportDialog({ kind, id, onClose }: { kind: "pages" | "databases"; id: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["speakers", kind, id],
    queryFn: () => api<{ speakers: { name: string; characterId: string | null; lines: number; chars: number }[] }>(`/api/scenario/${kind}/${id}/speakers`),
  });
  const base = `/api/scenario/${kind}/${id}/export`;
  return (
    <Modal open onClose={onClose} title={t("話者ごとの台本")} width={480}>
      <div className="p-3 text-sm">
        <p className="text-xs text-soft mb-2">{t("キャラクターごとのセリフだけを書き出します（行番号は全体の台本と同じ）。")}</p>
        {q.isLoading && <Spinner />}
        {!q.isLoading && (q.data?.speakers ?? []).length === 0 && <div className="py-6 text-center text-faint">{t("セリフがありません")}</div>}
        {(q.data?.speakers ?? []).map((sp) => (
          <div key={sp.name} className="flex items-center gap-2 px-2 py-1.5 rounded hover-bg">
            <span className="flex-1 min-w-0 truncate font-medium">{sp.name}</span>
            <span className="text-xs text-faint tabular-nums">
              {t("{0} 行・{1} 字", formatNumber(sp.lines), formatNumber(sp.chars))}
            </span>
            <button className="btn text-xs" onClick={() => download(`${base}?format=csv&speaker=${encodeURIComponent(sp.name)}`)}>
              CSV
            </button>
            <button className="btn text-xs" onClick={() => download(`${base}?format=tsv&speaker=${encodeURIComponent(sp.name)}`)}>
              TSV
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}
