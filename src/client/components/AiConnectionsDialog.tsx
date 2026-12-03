import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { api } from "../lib/api";
import { formatDate, t } from "../lib/i18n";
import { Modal, Spinner, toast } from "./ui";

interface Connection {
  kind: "oauth" | "token";
  id: string;
  name: string;
  canWrite: boolean;
  expiresAt: number | null;
}
const route = "/api/ai/connections";

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="flex items-center gap-2">
    <input className="input min-w-0 flex-1 font-mono text-xs" aria-label={label} readOnly value={value} onFocus={(e) => e.target.select()} />
  return <button type="button" className="btn" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); }
    catch (error) { toast((error as Error).message, "error"); }
  }}>{copied ? <Check size={14} /> : <Copy size={14} />}{label}</button>;
}

function CopyField({ label, value }: { label: string; value: string }) {
    <CopyButton label={t("コピー")} value={value} />
  </div>;
}

export function AiConnectionsDialog({ onClose }: { onClose: () => void }) {
  const query = useQuery({ queryKey: ["ai-connections"], queryFn: () => api<{ endpoint: string; connections: Connection[] }>(route), retry: false });
  const [name, setName] = useState("Gemini API");
  const [canWrite, setCanWrite] = useState(false);
  const [issued, setIssued] = useState<{ id: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); await query.refetch(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  return <Modal open onClose={onClose} title={t("AI 連携")}>
    <div className="p-4 space-y-5 text-sm">
      {query.isLoading && <Spinner />}
      {(error || query.error) && <p role="alert" className="text-red-600">{error || query.error?.message}</p>}
      {query.data && <>
        <section className="space-y-2">
          <h2 className="font-semibold">MCP URL</h2>
          <p className="text-soft">{t("AI の接続設定にこの URL を入力し、Kumo にログインしてください。")}</p>
          <CopyField label="MCP URL" value={query.data.endpoint} />
        </section>
        <section className="border-t border-c pt-4 space-y-2">
          <CopyButton label={t("Muse のチャットに貼る接続文をコピー")}
            value={t("Kumo をカスタムコネクタとして追加してください。MCP URL は {0}、接続方式は Streamable HTTP、認証は OAuth（動的クライアント登録）です。追加したら、Kumo にログインするボタンを表示してください。", query.data.endpoint)} />
          <h2 className="font-semibold">{t("個人用 API トークン")}</h2>
          <p className="text-soft">{t("Gemini API などで使うトークンは、発行から30日間有効です。")}</p>
          {issued ? <div className="space-y-2" role="status">
            <p>{t("このトークンは一度だけ表示されます。コピーして保管してください。")}</p>
            <CopyField key={issued.id} label={t("個人用 API トークン")} value={issued.token} />
            <button className="btn" onClick={() => setIssued(null)}>{t("閉じる")}</button>
          </div> : <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            void change(async () => setIssued(await api(route + "/tokens", { method: "POST", json: { name, canWrite } })));
          }}>
            <label className="block">{t("名前")}<input className="input mt-1" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)} />{t("ページの作成・編集も許可する")}</label>
            <button className="btn" disabled={busy || !name.trim()}>{t("トークンを発行")}</button>
          </form>}
        </section>
        <section className="border-t border-c pt-4 space-y-2">
          <h2 className="font-semibold">{t("接続済みのアプリ")}</h2>
          {!query.data.connections.length && <p className="text-soft">{t("接続はまだありません。")}</p>}
          {query.data.connections.map((item) => <div key={item.kind + item.id} className="flex items-center justify-between gap-3 py-1">
            <div className="min-w-0"><div className="truncate">{item.name}</div>
              <div className="text-xs text-soft">{item.canWrite ? t("編集できる") : t("閲覧のみ")}{item.expiresAt ? " · " + t("期限") + " " + formatDate(item.expiresAt) : ""}</div></div>
            <button className="btn shrink-0" disabled={busy} onClick={() => void change(async () => {
              await api(`${route}/${item.kind}/${encodeURIComponent(item.id)}`, { method: "DELETE" });
              if (item.id === issued?.id) setIssued(null);
            })}>{t("接続を取り消す")}</button>
          </div>)}
        </section>
      </>}
    </div>
  </Modal>;
}
