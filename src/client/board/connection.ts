import type * as Y from "yjs";
import type YProvider from "y-partyserver/provider";

/**
 * ボードの接続を見張る。
 * - 接続状態（つながっている／つなぎ直し中／切れている）
 * - 切れている間に手元で変えた内容が、まだサーバーに届いていないか
 * - サーバーに切られた理由（ログイン切れ・権限なし・削除）。つなぎ直しても断られるだけなので、自動ではつなぎ直さない
 */

export type NetStatus = "connecting" | "connected" | "disconnected";
export type CloseReason = "session" | "forbidden" | "deleted";

export interface NetState {
  status: NetStatus;
  /** 切れている間の変更があり、まだサーバーに届いていない */
  unsent: boolean;
  closed: CloseReason | null;
}

export interface NetWatch {
  get(): NetState;
  /** 切られたあと（別のタブでログインし直したあとなど）につなぎ直す */
  reconnect(): void;
  /** 画面を離れる。未送信の変更があれば、送り終わるまで裏でつないだままにしてから片付ける */
  release(): void;
}

/** BoardRoom / DocRoom が接続を切るときのコード */
const CLOSE_REASON: Record<number, CloseReason> = { 4001: "session", 4003: "forbidden", 4004: "deleted" };

/** 見張っている接続（裏でつないだままのものも含む）。タブを閉じる前に、未送信の変更があれば確認を出す */
const watching = new Set<NetWatch>();
let unloadHooked = false;
function hookUnload() {
  if (unloadHooked) return;
  unloadHooked = true;
  window.addEventListener("beforeunload", (e) => {
    for (const w of watching) {
      if (!w.get().unsent) continue;
      e.preventDefault();
      e.returnValue = "";
      return;
    }
  });
}

export function watchConnection(provider: YProvider, doc: Y.Doc, onChange: (s: NetState) => void): NetWatch {
  hookUnload();
  let state: NetState = { status: provider.wsconnected ? "connected" : "connecting", unsent: false, closed: null };
  let released = false;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    watching.delete(watch);
    provider.off("status", onStatus);
    provider.off("connection-close", onClose);
    provider.off("synced", onSynced);
    doc.off("update", onUpdate);
    provider.destroy();
    doc.destroy();
  };
  const set = (patch: Partial<NetState>) => {
    const next = { ...state, ...patch };
    if (next.status === state.status && next.unsent === state.unsent && next.closed === state.closed) return;
    state = next;
    if (!released) onChange(state);
    // 画面を離れたあとに送り終わったら片付ける（最後の送信が出ていくまで少し待つ）
    else if (!state.unsent) setTimeout(dispose, 1000);
  };

  const onStatus = ({ status }: { status: NetStatus }) => set({ status });
  const onClose = (ev: CloseEvent) => {
    const closed = CLOSE_REASON[ev?.code];
    if (!closed) return;
    provider.disconnect();
    set({ closed, status: "disconnected" });
  };
  // サーバー（や同じブラウザの別タブ）から届いた変更は origin が provider。それ以外が手元の変更
  const onUpdate = (_u: Uint8Array, origin: unknown) => {
    if (origin !== provider && !provider.wsconnected) set({ unsent: true });
  };
  // つなぎ直して同期が済めば、切れている間の変更も送り終わっている
  const onSynced = (synced: boolean) => {
    if (synced) set({ unsent: false });
  };
  provider.on("status", onStatus);
  provider.on("connection-close", onClose);
  provider.on("synced", onSynced);
  doc.on("update", onUpdate);

  const watch: NetWatch = {
    get: () => state,
    reconnect() {
      set({ closed: null, status: "connecting" });
      void provider.connect();
    },
    release() {
      released = true;
      if (!state.unsent) return dispose();
      // 裏でつないでいる間は、自分のカーソルなどを他の人の画面に出さない
      provider.awareness.setLocalState(null);
    },
  };
  watching.add(watch);
  return watch;
}
