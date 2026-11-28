import * as Y from "yjs";
import type YProvider from "y-partyserver/provider";
import { CaptureUpdateAction, reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFileData, BinaryFiles, Collaborator, ExcalidrawImperativeAPI, SocketId } from "@excalidraw/excalidraw/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import { BOARD_ELEMENTS, BOARD_FILES, type BoardFile } from "../../shared/board";
import { uploadFile } from "../lib/api";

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
function byZOrder<T extends { id: string; index?: string | null }>(els: T[]): T[] {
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
  pointer?: { x: number; y: number; button?: "up" | "down" };
  selected?: Record<string, true>;
}

export interface BoardSync {
  onLocalChange(elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles): void;
  setPointer(pointer: { x: number; y: number }, button: "up" | "down"): void;
  destroy(): void;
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

export function bindBoard(api: ExcalidrawImperativeAPI, doc: Y.Doc, provider: YProvider, me: Me, opts: { readOnly: boolean }): BoardSync {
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
  const uploadNewFiles = (files: BinaryFiles) => {
    if (opts.readOnly) return;
    for (const f of Object.values(files)) {
      if (!f || yFiles.has(f.id) || uploading.has(f.id) || !f.dataURL.startsWith("data:")) continue;
      uploading.add(f.id);
      void (async () => {
        try {
          const blob = await (await fetch(f.dataURL)).blob();
          const ext = (f.mimeType.split("/")[1] ?? "png").replace("svg+xml", "svg");
          const r = await uploadFile(new File([blob], `board-${f.id}.${ext}`, { type: f.mimeType }));
          doc.transact(() => yFiles.set(f.id, { id: f.id, mimeType: f.mimeType, url: r.url, created: f.created ?? Date.now() }), LOCAL);
        } catch (e) {
          console.warn("画像のアップロードに失敗しました", e);
        } finally {
          uploading.delete(f.id);
        }
      })();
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
  let pendingPointer: PeerState["pointer"] | null = null;
  const onAwareness = () => {
    const collaborators = new Map<SocketId, Collaborator>();
    awareness.getStates().forEach((raw, clientId) => {
      const st = raw as PeerState;
      if (clientId === doc.clientID || !st.user) return;
      const socketId = String(clientId) as SocketId;
      collaborators.set(socketId, {
        id: st.user.id,
        socketId,
        username: st.user.name,
        avatarUrl: st.user.avatarUrl ?? undefined,
        color: { background: st.user.color, stroke: st.user.color },
        pointer: st.pointer ? { x: st.pointer.x, y: st.pointer.y, tool: "pointer" } : undefined,
        button: st.pointer?.button ?? "up",
        selectedElementIds: st.selected ?? {},
      } as Collaborator);
    });
    api.updateScene({ collaborators });
  };
  // 自分のカーソル・選択が変わっただけなら描き直さない（表示が変わるのは他の人の分だけ）
  const onAwarenessChange = (_changes: unknown, origin: unknown) => {
    if (origin !== "local") onAwareness();
  };
  awareness.on("change", onAwarenessChange);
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
      pendingPointer = { x: pointer.x, y: pointer.y, button };
      if (pointerTimer) return;
      pointerTimer = window.setTimeout(() => {
        pointerTimer = 0;
        if (pendingPointer) awareness.setLocalStateField("pointer", pendingPointer);
      }, 60);
    },
    destroy() {
      if (readyTimer) clearTimeout(readyTimer);
      if (timer) {
        clearTimeout(timer);
        flush();
      }
      if (pointerTimer) clearTimeout(pointerTimer);
      yElements.unobserve(onElements);
      yFiles.unobserve(onFiles);
      awareness.off("change", onAwarenessChange);
      awareness.setLocalStateField("pointer", null);
    },
  };
}
