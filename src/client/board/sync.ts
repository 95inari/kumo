import { appPath } from "../lib/workspace";
import * as Y from "yjs";
import type YProvider from "y-partyserver/provider";
import { CaptureUpdateAction, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFileData, BinaryFiles, Collaborator, ExcalidrawImperativeAPI, SocketId } from "@excalidraw/excalidraw/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import { BOARD_ELEMENTS, BOARD_FILES, type BoardFile } from "../../shared/board";
import { toast } from "../components/ui";
import { t } from "../lib/i18n";
import { holdUnload } from "./connection";

/**
 * Excalidraw と Yjs の橋渡し。
 * - 要素は elements（Y.Map<ID, 要素>）。version が変わった要素だけを少しずつまとめて送る
 * - 他の人の変更は Excalidraw の reconcileElements で手元の状態とマージ（編集中の要素は手元を優先）
 * - 画像は R2 にアップロードして URL だけを files に入れる
 * - カーソル・選択は awareness で共有
 */

const LOCAL = Symbol("kumo-local");
const SEND_DELAY = 50;

/**
 * 要素の版（version と versionNonce）。
 * version だけで比べると、2人が同時に同じ要素を変えて version がそろったときに、
 * Excalidraw のマージ（versionNonce の小さい方が勝つ）と Yjs（後勝ち）が別の方を選んでも気づけず、人によって見た目が食い違ったままになる
 */
const sig = (el: { version: number; versionNonce?: number }) => `${el.version}:${el.versionNonce ?? 0}`;

/**
 * 重なり順（index）で並べる。
 * Y.Map の並びは作成順なので、そのまま Excalidraw に渡すと並びに合わせて index が振り直され、
 * 「最前面へ／最背面へ」で変えた順番が開き直すたびに元に戻る（しかも振り直した順番が全員分に保存される）
 */
export function byZOrder<T extends { id: string; index?: string | null }>(els: T[]): T[] {
  return els.sort((a, b) => {
    if (a.index && b.index) return a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : 1;
    return a.index ? -1 : b.index ? 1 : 0;
  });
}

interface Me {
  id: string;
  name: string;
  color: string;
  avatarUrl?: string | null;
}

interface PeerState {
  user?: { id: string; name: string; color: string; avatarUrl?: string | null };
  pointer?: { x: number; y: number; button?: "up" | "down" } | null;
  selected?: Record<string, true>;
}

export interface BoardSync {
  onLocalChange(elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles): void;
  setPointer(pointer: { x: number; y: number }, button: "up" | "down"): void;
  clearPointer(): void;
  setPeerCursorsVisible(visible: boolean): void;
  /** アップロード中の画像がすべて終わるまで待つ（画面を離れるときに、終わるまで接続を残すため） */
  uploadsSettled(): Promise<void>;
  destroy(): void;
}

/** 画像のアップロードをやり直すまでの時間（失敗した回数ごと）。最後まで失敗したらあきらめる */
const UPLOAD_RETRY = [5_000, 15_000, 60_000, 180_000, 300_000];

class UploadError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * 画像を R2 にアップロードして URL を返す（ログイン切れでもログイン画面に飛ばさない。編集中の内容を失わないため）。
 * どのボードの画像かを伝えておくと、ボードで使われなくなったときにサーバーが消す
 */
async function uploadImage(file: File, pageId: string): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(appPath(`/api/files?board=${encodeURIComponent(pageId)}`), { method: "POST", body: form, credentials: "same-origin" });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      /* 本文が JSON でない */
    }
    throw new UploadError(res.status, msg);
  }
  return ((await res.json()) as { url: string }).url;
}

/** Excalidraw の initialData（Yjs の中身をそのまま最初の画面に） */
export function boardInitialData(doc: Y.Doc) {
  const elements = restoreElements(byZOrder([...doc.getMap<ExcalidrawElement>(BOARD_ELEMENTS).values()]) as never, null, { refreshDimensions: false, repairBindings: true });
  const files: BinaryFiles = {};
  for (const f of doc.getMap<BoardFile>(BOARD_FILES).values()) {
    if (f?.url) files[f.id] = { id: f.id, mimeType: f.mimeType, dataURL: f.url, created: f.created } as unknown as BinaryFiles[string];
  }
  return { elements, files, scrollToContent: elements.length > 0 };
}

export function bindBoard(api: ExcalidrawImperativeAPI, doc: Y.Doc, provider: YProvider, me: Me, opts: { readOnly: boolean; pageId: string; showPeerCursors: boolean }): BoardSync {
  const yElements = doc.getMap<ExcalidrawElement>(BOARD_ELEMENTS);
  const yFiles = doc.getMap<BoardFile>(BOARD_FILES);
  /** Yjs 側にある各要素の版（ここと違う要素が「手元で変わった要素」） */
  const synced = new Map<string, string>();

  const loadFiles = (list: BoardFile[]) => {
    const have = api.getFiles();
    const add = list.filter((f) => f?.url && !have[f.id]).map((f) => ({ id: f.id, mimeType: f.mimeType, dataURL: f.url, created: f.created }));
    if (add.length) api.addFiles(add as unknown as BinaryFileData[]);
  };

  // ---- 最初の表示は initialData（boardInitialData）で渡す。読み込みが終わるまでは同期を止めておく ----
  for (const el of yElements.values()) synced.set(el.id, sig(el));
  let ready = false;
  const pendingKeys = new Set<string>();

  /** Yjs の要素を手元の画面にマージする（他の人の変更・読み込み中に届いた変更） */
  const applyRemote = (keys: Iterable<string>) => {
    const remote: ExcalidrawElement[] = [];
    for (const k of keys) {
      const el = yElements.get(k);
      if (el) remote.push(el);
    }
    if (!remote.length) return;
    const restored = restoreElements(byZOrder(remote) as never, null, { refreshDimensions: false, repairBindings: false });
    const merged = reconcileElements(api.getSceneElementsIncludingDeleted(), restored as unknown as RemoteExcalidrawElement[], api.getAppState());
    // 手元が勝って残った要素は版が食い違ったままになるので、次の flush で送り直される
    for (const el of remote) synced.set(el.id, sig(el));
    api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
  };

  let readyTimer = 0;
  const waitReady = (tries = 0) => {
    if (api.getAppState().isLoading && tries < 100) {
      readyTimer = window.setTimeout(() => waitReady(tries + 1), 50);
      return;
    }
    ready = true;
    // 画面と Yjs で version が違う要素（読み込み中に変わったもの）をそろえる
    const scene = new Map(api.getSceneElementsIncludingDeleted().map((e) => [e.id, sig(e)]));
    for (const [id, el] of yElements) if (scene.get(id) !== sig(el)) pendingKeys.add(id);
    applyRemote([...pendingKeys]);
    pendingKeys.clear();
    loadFiles([...yFiles.values()]);
    onAwareness();
    // 読み込み中に手元で変わった要素（復元で直した要素など）を送る
    if (!timer) timer = window.setTimeout(flush, SEND_DELAY);
    // 全体が見えるように合わせる
    const els = api.getSceneElements();
    if (els.length) api.scrollToContent(els as ExcalidrawElement[], { fitToContent: true, animate: false });
  };

  // ---- 手元の変更 → Yjs ----
  let timer = 0;
  const flush = () => {
    timer = 0;
    if (opts.readOnly || !ready) return;
    const changed = api.getSceneElementsIncludingDeleted().filter((el) => synced.get(el.id) !== sig(el));
    if (!changed.length) return;
    doc.transact(() => {
      for (const el of changed) {
        yElements.set(el.id, el);
        synced.set(el.id, sig(el));
      }
    }, LOCAL);
  };

  const uploading = new Set<string>();
  /** アップロードに失敗した画像と、次にやり直す時刻（あきらめたものは Infinity） */
  const failed = new Map<string, { count: number; nextAt: number }>();
  const inflight = new Set<Promise<void>>();
  let retryTimer = 0;
  let destroyed = false;
  const holdKey = (id: string) => `board-upload:${doc.guid}:${id}`;

  const scheduleRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = 0;
    if (destroyed) return;
    const next = Math.min(...[...failed.values()].map((f) => f.nextAt));
    if (!Number.isFinite(next)) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      uploadNewFiles(api.getFiles());
    }, Math.max(0, next - Date.now()));
  };

  const uploadNewFiles = (files: BinaryFiles) => {
    if (opts.readOnly || destroyed) return;
    const now = Date.now();
    for (const f of Object.values(files)) {
      if (!f || yFiles.has(f.id) || uploading.has(f.id)) continue;
      // アップロード済みの画像（別のボードからコピーした・版の履歴から戻した画像）は、このボードにも URL を記録する。
      // 記録しないと、ほかの人の画面に出ず、元のボードで消したときに使っていないとみなされて消える
      if (f.dataURL.startsWith(appPath("/files/"))) {
        doc.transact(() => yFiles.set(f.id, { id: f.id, mimeType: f.mimeType, url: f.dataURL, created: f.created ?? now }), LOCAL);
        continue;
      }
      if (!f.dataURL.startsWith("data:")) continue;
      // 失敗した画像は決めた時刻まで待ってからやり直す（以前は操作するたびに送り直していた）
      const retried = failed.get(f.id);
      if (retried && now < retried.nextAt) continue;
      uploading.add(f.id);
      // 終わるまでは、タブを閉じる前に確認を出す（閉じると画像が消える）
      holdUnload(holdKey(f.id), true);
      const job = (async () => {
        try {
          const blob = await (await fetch(f.dataURL)).blob();
          const ext = (f.mimeType.split("/")[1] ?? "png").replace("svg+xml", "svg");
          const url = await uploadImage(new File([blob], `board-${f.id}.${ext}`, { type: f.mimeType }), opts.pageId);
          doc.transact(() => yFiles.set(f.id, { id: f.id, mimeType: f.mimeType, url, created: f.created ?? Date.now() }), LOCAL);
          failed.delete(f.id);
          holdUnload(holdKey(f.id), false);
          if (retried) toast(t("画像をアップロードしました"));
        } catch (e) {
          console.warn("Image upload failed", e);
          const count = (retried?.count ?? 0) + 1;
          const status = e instanceof UploadError ? e.status : 0;
          // 大きすぎる・形式が違う・アクセスを止められているなど、やり直しても通らないもの（ログイン切れはやり直す）
          const permanent = status >= 400 && status < 500 && ![401, 408, 429].includes(status);
          if (destroyed || permanent || count > UPLOAD_RETRY.length) {
            failed.set(f.id, { count, nextAt: Infinity });
            holdUnload(holdKey(f.id), false);
            const why = permanent && e instanceof Error && e.message ? e.message : "";
            toast(
              why
                ? t("画像をアップロードできませんでした（{0}）。この画像はほかの人には表示されず、再読み込みすると消えます。", why)
                : t("画像をアップロードできませんでした。この画像はほかの人には表示されず、再読み込みすると消えます。"),
              "error",
            );
          } else {
            failed.set(f.id, { count, nextAt: Date.now() + UPLOAD_RETRY[count - 1] });
            if (count === 1) {
              toast(
                status === 401
                  ? t("ログインが切れているため画像をアップロードできません。別のタブでログインし直すと、自動でやり直します。")
                  : t("画像をアップロードできませんでした。自動でやり直します（このタブは閉じないでください）。"),
                "error",
              );
            }
          }
        } finally {
          uploading.delete(f.id);
          scheduleRetry();
        }
      })();
      inflight.add(job);
      void job.finally(() => inflight.delete(job));
    }
  };

  // ---- Yjs → 手元（他の人の変更） ----
  const onElements = (ev: Y.YMapEvent<ExcalidrawElement>) => {
    if (ev.transaction.origin === LOCAL) return;
    if (!ready) {
      ev.keysChanged.forEach((k) => pendingKeys.add(k));
      return;
    }
    applyRemote(ev.keysChanged);
    // 手元の方が新しくて残った要素は、あとで送り直す
    if (!timer) timer = window.setTimeout(flush, SEND_DELAY);
  };
  const onFiles = (ev: Y.YMapEvent<BoardFile>) => {
    if (ev.transaction.origin === LOCAL) return;
    const list: BoardFile[] = [];
    ev.keysChanged.forEach((k) => {
      const f = yFiles.get(k);
      if (f) list.push(f);
    });
    loadFiles(list);
  };
  yElements.observe(onElements);
  yFiles.observe(onFiles);

  // ---- カーソル・選択（awareness） ----
  const awareness = provider.awareness;
  awareness.setLocalStateField("user", { id: me.id, name: me.name, color: me.color, avatarUrl: me.avatarUrl ?? null });
  let lastSelected = "";
  let pointerTimer = 0;
  let pendingPointer: PeerState["pointer"];
  let showPeerCursors = opts.showPeerCursors;
  const clearPointer = () => {
    clearTimeout(pointerTimer);
    pointerTimer = 0;
    pendingPointer = null;
    if (awareness.getLocalState()?.pointer) awareness.setLocalStateField("pointer", null);
  };
  const onVisibilityChange = () => {
    if (document.hidden) clearPointer();
  };
  const onAwareness = () => {
    const collaborators = new Map<SocketId, Collaborator>();
    awareness.getStates().forEach((raw, clientId) => {
      const st = raw as PeerState;
      if (clientId === doc.clientID || !st.user) return;
      const socketId = String(clientId) as SocketId;
      const pointer = showPeerCursors ? st.pointer : null;
      collaborators.set(socketId, {
        id: st.user.id,
        socketId,
        username: st.user.name,
        avatarUrl: st.user.avatarUrl ?? undefined,
        color: { background: st.user.color, stroke: st.user.color },
        pointer: pointer ? { x: pointer.x, y: pointer.y, tool: "pointer" } : undefined,
        button: pointer?.button ?? "up",
        selectedElementIds: st.selected ?? {},
      });
    });
    api.updateScene({ collaborators });
  };
  // 自分のカーソル・選択が変わっただけなら描き直さない（表示が変わるのは他の人の分だけ）
  const onAwarenessChange = (_changes: unknown, origin: unknown) => {
    if (origin !== "local") onAwareness();
  };
  awareness.on("change", onAwarenessChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  provider.on("connection-close", clearPointer);
  onAwareness();
  // Excalidraw の読み込みが終わってから同期を始める（ここまでで準備したものを使う）
  waitReady();

  return {
    onLocalChange(_elements, appState, files) {
      if (!timer) timer = window.setTimeout(flush, SEND_DELAY);
      uploadNewFiles(files);
      const sel = Object.keys(appState.selectedElementIds).filter((k) => appState.selectedElementIds[k]);
      const key = sel.join(",");
      if (key !== lastSelected) {
        lastSelected = key;
        awareness.setLocalStateField("selected", Object.fromEntries(sel.map((k) => [k, true])));
      }
    },
    setPointer(pointer, button) {
      if (document.hidden || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
      pendingPointer = { x: pointer.x, y: pointer.y, button };
      if (pointerTimer) return;
      pointerTimer = window.setTimeout(() => {
        pointerTimer = 0;
        if (pendingPointer) awareness.setLocalStateField("pointer", pendingPointer);
      }, 60);
    },
    clearPointer,
    setPeerCursorsVisible(visible) {
      showPeerCursors = visible;
      onAwareness();
    },
    uploadsSettled() {
      return Promise.allSettled([...inflight]).then(() => undefined);
    },
    destroy() {
      destroyed = true;
      if (readyTimer) clearTimeout(readyTimer);
      if (timer) {
        clearTimeout(timer);
        flush();
      }
      // やり直し待ちの画像は、もうやり直せないので確認の対象から外す（アップロード中のものは終わったときに外れる）
      if (retryTimer) clearTimeout(retryTimer);
      for (const id of failed.keys()) if (!uploading.has(id)) holdUnload(holdKey(id), false);
      yElements.unobserve(onElements);
      yFiles.unobserve(onFiles);
      awareness.off("change", onAwarenessChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      provider.off("connection-close", clearPointer);
      clearPointer();
    },
  };
}
