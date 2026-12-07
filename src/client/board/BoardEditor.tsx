import { appBase, appPath } from "../lib/workspace";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Y from "yjs";
import YProvider from "y-partyserver/provider";
import { useQueryClient } from "@tanstack/react-query";
import { History, MousePointer2, MousePointer2Off } from "lucide-react";
import { Button, Excalidraw, MainMenu, useDevice } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import "./board.css";
import { useApp } from "../lib/app";
import { Spinner, toast } from "../components/ui";
import { bindBoard, boardInitialData, type BoardSync } from "./sync";
import { watchConnection, type NetState, type NetStatus, type NetWatch } from "./connection";
import { canWriteAccess, parseRoomAccess, requestRecheck } from "../lib/roomAccess";
import { BoardOverlay } from "./ui/BoardOverlay";
import { ConnectionBanner } from "./ui/ConnectionBanner";
import { BoardHistory } from "./ui/BoardHistory";
import { excalidrawLangCode, t } from "../lib/i18n";

// フォントは Kumo から配信する（外部の CDN に頼らない）
(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = `${location.origin}/excalidraw/`;

const NUNITO = 6;

function MobileCursorToggle({ viewMode, children }: { viewMode: boolean; children: ReactNode }) {
  const { editor } = useDevice();
  return editor.isMobile ? <div className="kumo-mobile-cursor-toggle" data-view-mode={viewMode}>{children}</div> : null;
}

/**
 * ボード（Excalidraw）。ドキュメントと同じく Yjs（BoardRoom）で複数人が同時に編集できる。
 * embedded: ドキュメントに埋め込んだとき / publicToken: 公開リンク（閲覧のみ）
 */
export default function BoardEditor({
  pageId,
  embedded,
  publicToken,
  readOnly,
  onStatus,
}: {
  pageId: string;
  embedded?: boolean;
  publicToken?: string;
  readOnly?: boolean;
  /** 接続状態（ページ上部の表示用） */
  onStatus?: (s: NetStatus) => void;
}) {
  const { me, theme } = useApp();
  const queryClient = useQueryClient();
  /**
   * サーバー（BoardRoom）が認めている、この接続で編集できるか（null: まだ知らせが来ていない）。
   * ページの情報と両方で「編集できる」ときだけ編集させる（サーバーが認める前の変更は捨てられて保存されないため）
   */
  const [serverEdit, setServerEdit] = useState<boolean | null>(null);
  useEffect(() => setServerEdit(null), [pageId]);
  const ro = !!publicToken || !!readOnly || serverEdit === false;
  const roRef = useRef(ro);
  roRef.current = ro;
  /** 増やすとサーバーの内容で開き直す */
  const [generation, setGeneration] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showPeerCursors, setShowPeerCursors] = useState(true);
  const [conn, setConn] = useState<{ doc: Y.Doc; provider: YProvider; synced: boolean; failed: boolean } | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [net, setNet] = useState<NetState | null>(null);
  const syncRef = useRef<BoardSync | null>(null);
  const watchRef = useRef<NetWatch | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // ページごとに Y.Doc と WebSocket を作り直す
  useEffect(() => {
    // ページが変わったら前の Excalidraw の API を外す（前のボードの画面と新しいボードの Y.Doc を結び付けないため）
    setApi(null);
    const doc = new Y.Doc();
    const provider = new YProvider(location.host, pageId, doc, {
      party: "board-room",
      prefix: appBase ? appPath(`/parties/board-room/${encodeURIComponent(pageId)}`) : undefined,
      protocol: location.protocol === "https:" ? "wss" : "ws",
      params: publicToken ? { share: publicToken } : undefined,
      maxBackoffTimeout: 5000,
    } as ConstructorParameters<typeof YProvider>[3]);
    // 接続状態と、切れている間の未送信の変更を見張る（画面を離れても、未送信の変更は送り終わるまで裏でつないでおく）
    const watch = watchConnection(provider, doc, setNet);
    watchRef.current = watch;
    setNet(watch.get());
    let done = false;
    const markSynced = () => {
      if (done) return;
      done = true;
      setConn({ doc, provider, synced: true, failed: false });
    };
    provider.on("synced", markSynced);
    // この接続の権限は、つないだとき・確かめ直したとき・開いている間に変わったときにサーバーが知らせてくる
    const onServerMessage = (raw: string) => {
      const msg = parseRoomAccess(raw);
      if (!msg) return;
      const canEdit = canWriteAccess(msg.access);
      const wasRo = roRef.current;
      // 画面で編集できる状態だったのにサーバーが認めていないなら、その間の変更はサーバーで捨てられている
      const rejected = !canEdit && !wasRo && !!syncRef.current;
      setServerEdit(canEdit);
      if (msg.changed) void queryClient.invalidateQueries({ queryKey: ["page", pageId] });
      const why = msg.archived ? t("このボードはゴミ箱に移動されたため、閲覧のみに切り替えました") : t("編集の権限がなくなったため、閲覧のみに切り替えました");
      if (rejected) {
        toast(why);
        // サーバーの内容で開き直す（保存されなかった変更が画面に残らないように）
        setGeneration((g) => g + 1);
      } else if (msg.changed && !canEdit) toast(why);
      else if (msg.changed && wasRo) toast(t("このボードを編集できるようになりました"));
    };
    provider.on("custom-message", onServerMessage);
    const timer = setTimeout(() => {
      if (!done) setConn({ doc, provider, synced: false, failed: true });
    }, 15000);
    setConn({ doc, provider, synced: false, failed: false });
    return () => {
      clearTimeout(timer);
      // 裏でつないだままにしたとき、あとから届いた「同期できた」で前のボードに切り替わらないように外す
      provider.off("synced", markSynced);
      provider.off("custom-message", onServerMessage);
      watchRef.current = null;
      // アップロード中の画像は、終わって Yjs に書き込まれるまで接続を残す
      watch.release(syncRef.current?.uploadsSettled());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, publicToken, generation]);

  // ページの情報で権限が変わったら（ゴミ箱に入れた・戻した、権限を変えたなど）、サーバーにもすぐ確かめ直してもらう。
  // 編集できるようになった場合も、サーバーが認めるまでは閲覧のみのまま
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    if (readOnlyRef.current === readOnly) return;
    readOnlyRef.current = readOnly;
    requestRecheck(conn?.provider);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  // ページ上部の接続表示（ドキュメントと同じ）
  const status = net?.status;
  useEffect(() => {
    if (status) onStatus?.(status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // 権限がなくなった・削除されたと言われたら、保存できないのでそれ以上は編集させない
  const locked = net?.closed === "forbidden" || net?.closed === "deleted";

  // 接続できて Excalidraw が準備できたら同期を始める（閲覧のみ ↔ 編集できる が変わったら結び直す。そのままだと編集しても保存されない）
  useEffect(() => {
    if (!api || !conn?.synced) return;
    const s = bindBoard(api, conn.doc, conn.provider, me, { readOnly: ro, pageId, showPeerCursors });
    syncRef.current = s;
    if (import.meta.env.DEV) (window as unknown as { __kumoBoard?: unknown }).__kumoBoard = { api, doc: conn.doc, provider: conn.provider };
    return () => {
      s.destroy();
      syncRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, conn?.synced, conn?.doc, ro]);

  // 最初の画面は接続済みの Yjs の中身から作る（ページを開いた時点の内容）
  const initialData = useMemo(
    () =>
      conn?.synced
        ? {
            ...boardInitialData(conn.doc),
            appState: {
              currentItemFontFamily: NUNITO as never,
              currentItemRoughness: 0,
              currentItemStrokeColor: "#1e1e1e",
              currentItemFontSize: 18,
              viewBackgroundColor: "#ffffff",
            },
          }
        : null,
    [conn?.synced, conn?.doc],
  );
  const ready = !!conn?.synced && !!api;
  const viewMode = ro || locked;
  const clearPointer = () => syncRef.current?.clearPointer();
  const showCursorsLabel = t("ほかの人のカーソルを表示");
  const cursorToggle = (
    <Button
      className={showPeerCursors ? "active shrink-0 self-center" : "shrink-0 self-center"}
      aria-label={showCursorsLabel}
      aria-pressed={showPeerCursors}
      title={showPeerCursors ? t("ほかの人のカーソルを非表示") : showCursorsLabel}
      onSelect={() => {
        const visible = !showPeerCursors;
        setShowPeerCursors(visible);
        syncRef.current?.setPeerCursorsVisible(visible);
      }}
    >
      {showPeerCursors ? <MousePointer2 aria-hidden /> : <MousePointer2Off aria-hidden />}
    </Button>
  );
  return (
    <div
      ref={containerRef}
      className="kumo-board h-full w-full relative"
      style={{ isolation: "isolate" }}
      onPointerOut={(event) => {
        if (event.target instanceof HTMLCanvasElement) clearPointer();
      }}
      onPointerCancel={clearPointer}
    >
      {conn?.synced && (
        <Excalidraw
          excalidrawAPI={setApi}
          theme={theme.isDark ? "dark" : "light"}
          langCode={excalidrawLangCode}
          viewModeEnabled={viewMode}
          isCollaborating
          autoFocus={!embedded}
          handleKeyboardGlobally={!embedded}
          initialData={initialData}
          onChange={(elements, appState, files) => syncRef.current?.onLocalChange(elements, appState, files)}
          onPointerUpdate={(p) => syncRef.current?.setPointer(p.pointer, p.button)}
          renderTopRightUI={(isMobile) => isMobile ? null : cursorToggle}
          UIOptions={{
            canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false, clearCanvas: false, export: false, saveAsImage: true, changeViewBackgroundColor: true },
          }}
        >
          <MainMenu>
            {!ro && !locked && (
              <MainMenu.Item icon={<History size={16} strokeWidth={1.75} />} onSelect={() => setHistoryOpen(true)}>
                {t("版の履歴…")}
              </MainMenu.Item>
            )}
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
            <MainMenu.DefaultItems.Help />
          </MainMenu>
          <MobileCursorToggle viewMode={viewMode}>{cursorToggle}</MobileCursorToggle>
        </Excalidraw>
      )}
      {ready && !ro && !locked && <BoardOverlay api={api!} embedded={!!embedded} containerRef={containerRef} />}
      {ready && !ro && !locked && <BoardHistory api={api!} pageId={pageId} open={historyOpen} onClose={() => setHistoryOpen(false)} />}
      {conn?.synced && net && <ConnectionBanner net={net} isPublic={!!publicToken} onReconnect={() => watchRef.current?.reconnect()} />}
      {!conn?.synced && (
        <div className="absolute inset-0 flex items-center justify-center text-faint gap-2 text-sm">
          {conn?.failed ? <span className="text-red-500">{t("ボードに接続できませんでした。ページを再読み込みしてください。")}</span> : (<><Spinner /> {t("ボードに接続中…")}</>)}
        </div>
      )}
    </div>
  );
}
