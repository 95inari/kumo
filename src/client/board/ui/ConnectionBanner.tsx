import { useEffect, useState } from "react";
import type { NetState } from "../connection";
import { t } from "../../lib/i18n";

/** 接続が切れたときの案内（つながっている間は出さない） */
export function ConnectionBanner({ net, isPublic, onReconnect }: { net: NetState; isPublic: boolean; onReconnect: () => void }) {
  // 一瞬の切断で点滅しないように、少し待ってから出す（未送信の変更があるとき・サーバーに切られたときはすぐ出す）
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (net.status === "connected") {
      setLate(false);
      return;
    }
    const timer = setTimeout(() => setLate(true), 2000);
    return () => clearTimeout(timer);
  }, [net.status]);

  if (net.closed === "session") {
    return (
      <div className="kumo-netbar" data-tone="error" role="alert">
        <span>{t("ログインの有効期限が切れました。別のタブでログインし直してから再接続すると、この画面の変更を保存できます。")}</span>
        <button type="button" className="kumo-netbar__btn" onClick={onReconnect}>
          {t("再接続")}
        </button>
      </div>
    );
  }
  if (net.closed === "forbidden") {
    return (
      <div className="kumo-netbar" data-tone="error" role="alert">
        {isPublic ? t("このボードの公開は停止されました。") : t("このボードを開く権限がなくなったため、これ以降の変更は保存されません。")}
      </div>
    );
  }
  if (net.closed === "deleted") {
    return (
      <div className="kumo-netbar" data-tone="error" role="alert">
        {t("このボードは削除されました。")}
      </div>
    );
  }
  if (net.status === "connected" || !(net.unsent || late)) return null;
  return (
    <div className="kumo-netbar" data-tone="warn" role="status">
      {net.unsent ? t("オフラインです。つながり直すと、この画面の変更が保存されます（このタブは閉じないでください）。") : t("サーバーに再接続しています…")}
    </div>
  );
}
