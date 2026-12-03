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
  /** mcp: AI 連携 / ingest: 会議メモの送信だけ */
  scope?: string;
}
const route = "/api/ai/connections";

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="btn" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setCopied(true); }
    catch (error) { toast((error as Error).message, "error"); }
  }}>{copied ? <Check size={14} /> : <Copy size={14} />}{label}</button>;
}

function CopyField({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center gap-2">
    <input className="input min-w-0 flex-1 font-mono text-xs" aria-label={label} readOnly value={value} onFocus={(e) => e.target.select()} />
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
          <CopyButton label={t("Muse のチャットに貼る接続文をコピー")}
            value={t("Kumo をカスタムコネクタとして追加してください。MCP URL は {0}、接続方式は Streamable HTTP、認証は OAuth（動的クライアント登録）です。追加したら、Kumo にログインするボタンを表示してください。", query.data.endpoint)} />
        </section>
        <section className="border-t border-c pt-4 space-y-2">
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
        <KnowledgePrompt endpoint={query.data.endpoint} />
        <MeetNotesScript onIssued={() => void query.refetch()} />
        <section className="border-t border-c pt-4 space-y-2">
          <h2 className="font-semibold">{t("接続済みのアプリ")}</h2>
          {!query.data.connections.length && <p className="text-soft">{t("接続はまだありません。")}</p>}
          {query.data.connections.map((item) => <div key={item.kind + item.id} className="flex items-center justify-between gap-3 py-1">
            <div className="min-w-0"><div className="truncate">{item.name}</div>
              <div className="text-xs text-soft">{item.scope === "ingest" ? t("会議メモの送信だけ") : item.canWrite ? t("編集できる") : t("閲覧のみ")}{item.expiresAt ? " · " + t("期限") + " " + formatDate(item.expiresAt) : ""}</div></div>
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

/**
 * ナレッジのまとめを、AI の定期実行（Claude・ChatGPT・Gemini のスケジュール機能）に任せるためのプロンプト。
 * AI 側の Slack・Google ドライブのコネクタで読み、この MCP で Kumo のナレッジベースに書く。
 */
function KnowledgePrompt({ endpoint }: { endpoint: string }) {
  const dbs = useQuery({ queryKey: ["capture-dbs", "", null], queryFn: () => api<{ id: string; title: string }[]>("/api/captures/databases?q=&ids=") });
  const [dbId, setDbId] = useState("");
  const db = dbs.data?.find((d) => d.id === dbId) ?? dbs.data?.find((d) => d.title.includes(t("ナレッジ")));
  const origin = new URL(endpoint).origin;
  const prompt = db
    ? t(
        "毎朝、前日分のナレッジを Kumo にまとめてください。\n1. Slack の指定したチャンネルで前日に話されたスレッドと、Google ドライブの前日の会議の「Gemini によるメモ」を読む。\n2. 決定事項・手順やノウハウ・FAQ・仕様・トラブル対応・用語になるものだけを取り出す（雑談や未決の話は入れない）。\n3. Kumo の「{0}」データベース（ID: {1}、{2}）に入れる。先に fetch で項目を確かめ、search で同じ話題の行を探す。あれば append_to_page で追記し、無ければ create_page で行を作る。create_page では parentId にデータベースの ID、sourceKey と sourceUrl に元のメッセージや会議メモのリンク、sourceLabel に「#チャンネル · 話した人」や会議名を入れる。fields は 種別・タグ・出典・出典元・日付・関係者 を埋め、ステータスは「要確認」にする。\n4. 本文には要点を短く書き、根拠になった発言はそのまま引用する。推測で書き足さない。\n5. 会議メモの「次のステップ」は、担当者と期限がわかるものだけタスクとして入れる。\n6. 最後に、作った行・追記した行の一覧を Kumo のリンク付きで返す。",
        pageTitleOf(db.title),
        db.id,
        `${origin}/p/${db.id}`,
      )
    : "";
  return (
    <section className="border-t border-c pt-4 space-y-2">
      <h2 className="font-semibold">{t("ナレッジのまとめを AI に任せる")}</h2>
      <p className="text-soft">
        {t("Claude・ChatGPT・Gemini の定期実行（スケジュール）に、次のプロンプトを登録します。AI 側の Slack・Google ドライブのコネクタで読み、Kumo のナレッジベースに書き込みます（上の接続で「作成・編集」を許可しておきます）。")}
      </p>
      {dbs.data && (
        <select className="input" value={db?.id ?? ""} onChange={(e) => setDbId(e.target.value)} aria-label={t("書き込むデータベース")}>
          <option value="" disabled>
            {t("書き込むデータベースを選ぶ")}
          </option>
          {dbs.data.map((d) => (
            <option key={d.id} value={d.id}>
              {pageTitleOf(d.title)}
            </option>
          ))}
        </select>
      )}
      {!db && <p className="text-xs text-faint">{t("サイドバーの「＋」→「ナレッジベース」で、まとめ用のデータベースを作れます。")}</p>}
      {db && <CopyButton label={t("プロンプトをコピー")} value={prompt} />}
    </section>
  );
}

const pageTitleOf = (title: string) => title.trim() || t("無題");

/** Google Meet の会議メモ（Gemini によるメモ）を Kumo に送る Apps Script（Google のアカウントで動くので、Google Cloud の設定は要らない） */
function appsScript(endpoint: string, token: string) {
  // i18n-ignore（Apps Script のコード。日本語のファイル名を探す言葉を含む）
  return `// ${t("Kumo に Google Meet の会議メモ（Gemini によるメモ）を送ります。")}
// ${t("使い方: script.google.com で新しいプロジェクトを作って貼り付け、保存して setup を一度実行します（権限を許可）。以後 1 時間ごとに送ります。")}
const KUMO_ENDPOINT = ${JSON.stringify(endpoint)};
const KUMO_TOKEN = ${JSON.stringify(token)};
// ${t("会議メモのファイル名に含まれる言葉（Google の表示言語によって変わります）")}
const TITLES = ["Gemini によるメモ", "Notes by Gemini"]; // i18n-ignore（Google の日本語のファイル名）

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("sendMeetNotes").timeBased().everyHours(1).create();
  sendMeetNotes();
}

function sendMeetNotes() {
  const props = PropertiesService.getUserProperties();
  const since = new Date(Number(props.getProperty("since")) || Date.now() - 7 * 86400000);
  const started = new Date();
  const titles = TITLES.map((x) => "title contains '" + x + "'").join(" or ");
  const files = DriveApp.searchFiles("mimeType = 'application/vnd.google-apps.document' and modifiedDate > '" + since.toISOString().slice(0, 19) + "' and (" + titles + ")");
  while (files.hasNext()) {
    const file = files.next();
    const text = DocumentApp.openById(file.getId()).getBody().getText();
    const res = UrlFetchApp.fetch(KUMO_ENDPOINT, {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + KUMO_TOKEN },
      payload: JSON.stringify({ key: file.getId(), title: file.getName(), url: file.getUrl(), text: text, at: file.getDateCreated().getTime() }),
    });
    if (res.getResponseCode() >= 300) throw new Error("Kumo: " + res.getResponseCode() + " " + res.getContentText());
  }
  props.setProperty("since", String(started.getTime()));
}
`;
}

function MeetNotesScript({ onIssued }: { onIssued: () => void }) {
  const [script, setScript] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="border-t border-c pt-4 space-y-2">
      <h2 className="font-semibold">{t("Google Meet の会議メモを送る")}</h2>
      <p className="text-soft">
        {t("Gemini の「メモを取る」で作られた会議メモを、Google の Apps Script から 1 時間ごとに Kumo に送ります。管理者が「ナレッジの自動まとめ」で会議メモをまとめる設定にしていると、ナレッジと次のステップ（タスク）になります。")}
      </p>
      {script ? (
        <div className="space-y-2">
          <p className="text-xs text-soft">{t("トークンはこのスクリプトの中にだけ表示されます。送信にだけ使え、1 年で切れます。")}</p>
          <textarea className="input font-mono text-[11px] h-40" readOnly value={script} onFocus={(e) => e.target.select()} />
          <CopyButton label={t("スクリプトをコピー")} value={script} />
        </div>
      ) : (
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api<{ token: string; endpoint: string }>("/api/knowledge/tokens", { method: "POST" });
              setScript(appsScript(r.endpoint, r.token));
              onIssued();
            } catch (e) {
              toast((e as Error).message, "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("トークンを発行してスクリプトを作る")}
        </button>
      )}
    </section>
  );
}
