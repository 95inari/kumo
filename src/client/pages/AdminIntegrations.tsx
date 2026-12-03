import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Sparkles, Trash2 } from "lucide-react";
import { Api, api } from "../lib/api";
import { useApp } from "../lib/app";
import { formatDateTime, t } from "../lib/i18n";
import { Spinner, Toggle, toast } from "../components/ui";
import { CaptureApi } from "../capture/api";
import { knowledgeTaskPrompt } from "../lib/knowledgePrompt";

function CopyText({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="flex-1 min-w-0 truncate rounded bg-soft px-2 py-1 text-xs">{value}</code>
      <button
        className="btn btn-ghost p-1"
        aria-label={t("コピー")}
        onClick={() => void navigator.clipboard.writeText(value).then(() => setDone(true))}
      >
        {done ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

// ---------- ナレッジの自動まとめ ----------
interface KnowledgeAdmin {
  settings: { summarizer: "external" | "builtin"; enabled: boolean; model: string; hour: number; timezone: string; emoji: string; origin: string };
  models: string[];
  llm: boolean;
  fake: boolean;
  pendingNotes: number;
  sources: {
    id: string;
    kind: "chat" | "meet";
    ref: string;
    label: string;
    databaseId: string;
    databaseTitle: string | null;
    taskDatabaseTitle: string | null;
    mode: "threads" | "flagged" | "all";
    enabled: boolean;
    owner: string | null;
    lastRunAt: number | null;
    lastError: string | null;
  }[];
  runs: { id: string; source_id: string; summarizer: string; started_at: number; finished_at: number | null; units: number; created: number; updated: number; tasks: number; input_tokens: number; output_tokens: number; error: string | null }[];
}

const MODE_LABEL = () => ({ threads: t("返信のあるスレッド"), flagged: t("目印のリアクションを付けたもの"), all: t("すべて") });
const KIND_LABEL = () => ({ chat: t("Kumo のチャンネル"), meet: t("会議メモ（Apps Script から届いたもの）") });

export function KnowledgePanel() {
  const qc = useQueryClient();
  const { pages } = useApp();
  const q = useQuery({ queryKey: ["admin-knowledge"], queryFn: () => api<KnowledgeAdmin>("/api/admin/knowledge") });
  const dbs = useQuery({ queryKey: ["capture-dbs", "", null], queryFn: () => CaptureApi.databases("") });
  const [form, setForm] = useState<KnowledgeAdmin["settings"] | null>(null);
  const [draft, setDraft] = useState({ kind: "chat" as "chat" | "meet", ref: "", databaseId: "", taskDatabaseId: "", mode: "threads" as "threads" | "flagged" | "all" });
  const [running, setRunning] = useState<string | null>(null);
  useEffect(() => {
    if (q.data && !form) setForm({ ...q.data.settings, timezone: q.data.settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone });
  }, [q.data, form]);
  if (q.isLoading || !form) return <Spinner />;
  if (!q.data) return null;
  const d = q.data;
  const builtin = form.summarizer === "builtin";
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-knowledge"] });
  const save = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      await refresh();
      if (ok) toast(ok);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const channels = pages.filter((p) => p.type === "chat");
  return (
    <section className="rounded-xl border border-c p-4 space-y-4 text-sm">
      <h2 className="font-semibold flex items-center gap-2">
        <Sparkles size={18} /> {t("ナレッジの自動まとめ")}
        {builtin && (
          <span className={`ml-2 text-xs rounded-full px-2 py-0.5 ${d.llm ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" : "bg-soft text-soft"}`}>
            {d.fake ? t("テスト用の動作") : d.llm ? t("Claude API キー設定済み") : t("Claude API キー未設定")}
          </span>
        )}
      </h2>
      <p className="text-soft">
        {t("チャンネル・会議メモの会話から、決定事項・手順・FAQ・仕様・トラブル対応・用語を AI が取り出し、ナレッジベースに「要確認」で入れます。根拠の発言は引用し、元へのリンクを付けます。")}
      </p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("まとめる AI")}>
        {(["external", "builtin"] as const).map((v) => (
          <button
            key={v}
            role="radio"
            aria-checked={form.summarizer === v}
            className={`btn text-left ${form.summarizer === v ? "active-bg border-[var(--accent)]" : ""}`}
            onClick={() => setForm({ ...form, summarizer: v })}
          >
            {v === "external" ? t("Muse など、AI 連携でつないだ AI がまとめる") : t("Kumo の中で Claude API を使ってまとめる")}
          </button>
        ))}
      </div>
      {!builtin && (
        <div className="space-y-2 rounded-md bg-soft p-3">
          <p className="text-[13px]">
            {t("下の「まとめる元」を設定した人のアカウントで、Muse を Kumo につなぎます（「AI 連携」の接続文。「作成・編集も許可する」にチェック）。次の文を Muse に送ると、毎日決めた時刻に Muse が knowledge_backlog でまとめ待ちの会話を受け取り、記事にします。API キーは要りません。")}
          </p>
          <CopyText value={knowledgeTaskPrompt(form.hour)} />
        </div>
      )}
      {builtin && !d.llm && (
        <div className="space-y-1">
          <div className="text-xs text-soft">{t("Anthropic の API キーを Worker のシークレットに入れます（料金は Anthropic から請求されます）。")}</div>
          <CopyText value="npx wrangler secret put ANTHROPIC_API_KEY" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {builtin && (
          <label className="flex items-center gap-2">
            <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} /> {t("毎日まとめる")}
          </label>
        )}
        <label className="flex items-center gap-1">
          <select className="input w-auto py-1" value={form.hour} onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {t("{0} 時", h)}
              </option>
            ))}
          </select>
        </label>
        {builtin && (
          <>
            <input className="input w-44 py-1" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} aria-label={t("タイムゾーン")} />
            <select className="input w-auto py-1" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} aria-label={t("モデル")}>
              {d.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </>
        )}
        <label className="flex items-center gap-1 text-soft">
          {t("目印")}
          <input className="input w-14 py-1 text-center" value={form.emoji} onChange={(e) => setForm({ ...form, emoji: e.target.value })} />
        </label>
        <button className="btn btn-primary" onClick={() => void save(() => api("/api/admin/knowledge", { method: "PUT", json: form }), t("保存しました"))}>
          {t("保存")}
        </button>
      </div>

      <div className="border-t border-c pt-4 space-y-2">
        <h3 className="font-medium">{t("まとめる元")}</h3>
        {d.sources.length === 0 && <p className="text-faint">{t("まだありません。")}</p>}
        {d.sources.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-c px-3 py-2">
            <span className="font-medium">{s.kind === "chat" ? `#${s.label}` : t("会議メモ")}</span>
            <span className="text-faint">→ {s.databaseTitle || t("無題")}</span>
            {s.taskDatabaseTitle && <span className="text-faint text-xs">{t("タスク: {0}", s.taskDatabaseTitle)}</span>}
            <span className="text-xs rounded bg-soft px-1.5">{MODE_LABEL()[s.mode]}</span>
            <span className="text-xs text-faint">{s.lastRunAt ? t("最終 {0}", formatDateTime(s.lastRunAt)) : t("未実行")}</span>
            {s.lastError && <span className="text-xs text-red-600">{s.lastError}</span>}
            <span className="flex-1" />
            <Toggle checked={s.enabled} onChange={(v) => void save(() => api(`/api/admin/knowledge/sources/${s.id}`, { method: "PATCH", json: { enabled: v } }))} />
            {builtin && <button
              className="btn text-xs"
              disabled={running === s.id || !d.llm}
              onClick={async () => {
                setRunning(s.id);
                await save(async () => {
                  const r = await api<{ units: number; created: number; updated: number; tasks: number; error?: string }>(`/api/admin/knowledge/sources/${s.id}/run`, { method: "POST" });
                  if (r.error) throw new Error(r.error);
                  toast(t("{0} 件の会話から、{1} 件追加・{2} 件に追記・タスク {3} 件", r.units, r.created, r.updated, r.tasks));
                });
                setRunning(null);
              }}
            >
              {running === s.id ? <Spinner className="h-3.5 w-3.5" /> : null}
              {t("今すぐまとめる")}
            </button>}
            <button className="btn btn-ghost p-1 text-red-500" aria-label={t("削除")} onClick={() => void save(() => api(`/api/admin/knowledge/sources/${s.id}`, { method: "DELETE" }))}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {d.pendingNotes > 0 && <p className="text-xs text-faint">{t("まだまとめていない会議メモ: {0} 件", d.pendingNotes)}</p>}

        <div className="rounded-md bg-soft p-3 grid grid-cols-[100px_1fr] gap-2 items-center">
          <span className="text-soft">{t("種類")}</span>
          <select className="input py-1" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind, ref: "", mode: e.target.value === "meet" ? "all" : "threads" })}>
            {(["chat", "meet"] as const).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL()[k]}
              </option>
            ))}
          </select>
          {draft.kind !== "meet" && (
            <>
              <span className="text-soft">{t("元")}</span>
              <select className="input py-1" value={draft.ref} onChange={(e) => setDraft({ ...draft, ref: e.target.value })}>
                <option value="">{t("チャンネルを選ぶ")}</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    #{ch.title || t("無題")}
                  </option>
                ))}
              </select>
              <span className="text-soft">{t("拾い方")}</span>
              <select className="input py-1" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as typeof draft.mode })}>
                {(["threads", "flagged", "all"] as const).map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL()[m]}
                  </option>
                ))}
              </select>
            </>
          )}
          <span className="text-soft">{t("入れる先")}</span>
          <div className="flex gap-2">
            <select className="input py-1" value={draft.databaseId} onChange={(e) => setDraft({ ...draft, databaseId: e.target.value })}>
              <option value="">{t("ナレッジベースを選ぶ")}</option>
              {(dbs.data ?? []).map((db) => (
                <option key={db.id} value={db.id}>
                  {db.icon ?? "🗂️"} {db.title || t("無題")}
                </option>
              ))}
            </select>
            <button
              className="btn text-xs whitespace-nowrap"
              onClick={() =>
                void save(async () => {
                  const { id } = await Api.createKnowledgeBase({});
                  await qc.invalidateQueries({ queryKey: ["capture-dbs"] });
                  setDraft((x) => ({ ...x, databaseId: id }));
                }, t("ナレッジベースを作りました"))
              }
            >
              {t("新しく作る")}
            </button>
          </div>
          {draft.kind === "meet" && (
            <>
              <span className="text-soft">{t("タスク")}</span>
              <select className="input py-1" value={draft.taskDatabaseId} onChange={(e) => setDraft({ ...draft, taskDatabaseId: e.target.value })}>
                <option value="">{t("次のステップをタスクにしない")}</option>
                {(dbs.data ?? []).map((db) => (
                  <option key={db.id} value={db.id}>
                    {db.icon ?? "🗂️"} {db.title || t("無題")}
                  </option>
                ))}
              </select>
            </>
          )}
          <span />
          <div>
            <button
              className="btn"
              disabled={!draft.databaseId || (draft.kind !== "meet" && !draft.ref)}
              onClick={() =>
                void save(async () => {
                  await api("/api/admin/knowledge/sources", { method: "POST", json: { ...draft, taskDatabaseId: draft.taskDatabaseId || null } });
                  setDraft({ kind: "chat", ref: "", databaseId: draft.databaseId, taskDatabaseId: "", mode: "threads" });
                }, t("追加しました"))
              }
            >
              {t("追加")}
            </button>
          </div>
        </div>
        {draft.kind === "meet" && (
          <p className="text-xs text-faint">{t("会議メモは、各自が「AI 連携」の「Google Meet の会議メモを送る」で Apps Script を設定すると届きます。")}</p>
        )}
      </div>

      {d.runs.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-faint">{t("実行の記録")}</summary>
          <table className="mt-2 w-full">
            <tbody>
              {d.runs.map((r) => (
                <tr key={r.id} className="border-t border-c">
                  <td className="py-1 pr-2 whitespace-nowrap">{formatDateTime(r.started_at)}</td>
                  <td className="pr-2">
                    {r.summarizer === "external" && !r.finished_at
                      ? t("{0} 件の会話を AI に渡しました（まとめ中）", r.units)
                      : t("{0} 件の会話 → 追加 {1}・追記 {2}・タスク {3}", r.units, r.created, r.updated, r.tasks)}
                  </td>
                  <td className="pr-2 text-faint whitespace-nowrap">{t("トークン {0} / {1}", r.input_tokens, r.output_tokens)}</td>
                  <td className="text-red-600">{r.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
