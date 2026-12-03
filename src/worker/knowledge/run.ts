/**
 * ナレッジの自動まとめの実行。毎時の定期実行（cron.ts）から呼ばれ、設定した時刻にまとめる元を順に処理する。
 * 管理画面の「今すぐまとめる」からも呼ぶ。
 */
import type { User } from "../../shared/types";
import { resolveAllowedRole, toUser, type UserRow } from "../auth";
import type { Env } from "../env";
import { notify } from "../hub";
import { translator, userLocale, type Translate } from "../i18n";
import { knowledgeFields } from "../lib/knowledge";
import { getSetting } from "../lib/settings";
import { dayKey, hourIn, userTimeZone } from "../lib/time";
import { newId } from "../lib/util";
import { pageFor } from "../lib/writes";
import { applyExtraction, type ApplyCount } from "./apply";
import { collect, type Unit, type UnitMessage } from "./collect";
import { extract, llmConfigured, type LlmInput } from "./llm";
import { KNOWLEDGE_MODELS, type KnowledgeSettings, type KnowledgeSource } from "./types";

/** 1 回の AI への依頼に入れる会話の量（文字数）の目安 */
const CHARS_PER_REQUEST = 40_000;

export const knowledgeSettings = (env: Env) =>
  getSetting<KnowledgeSettings>(env, "knowledge", { summarizer: "external", enabled: false, model: KNOWLEDGE_MODELS[0], hour: 7, timezone: "", emoji: "📝", origin: env.APP_URL ?? "" }).then((s) => ({ ...s, summarizer: s.summarizer ?? "external" }));

async function ownerOf(env: Env, id: string): Promise<User | null> {
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(id).first<UserRow>();
  const role = row && (await resolveAllowedRole(env, row.email));
  return row && role ? toUser({ ...row, role }) : null;
}

export interface RunResult extends ApplyCount {
  runId: string;
  units: number;
  error?: string;
}

/** まとめる元を 1 つ処理する（エラーは記録して返す） */
/** opts.now: いまの時刻（テスト用）/ opts.immediate: 書いている途中かもしれない直近の会話も読む（手で「今すぐ」のとき） */
export async function runKnowledgeSource(env: Env, source: KnowledgeSource, settings: KnowledgeSettings, opts: { now?: number; immediate?: boolean } = {}): Promise<RunResult> {
  const now = opts.now ?? Date.now();
  const runId = newId();
  const result: RunResult = { runId, units: 0, created: 0, updated: 0, tasks: 0 };
  let inputTokens = 0;
  let outputTokens = 0;
  await env.DB.prepare("INSERT INTO knowledge_runs (id, source_id, started_at) VALUES (?, ?, ?)").bind(runId, source.id, now).run();
  try {
    if (!llmConfigured(env)) throw new Error("anthropic_api_key_missing");
    const owner = await ownerOf(env, source.owner_id);
    if (!owner) throw new Error("owner_unavailable");
    const t = translator(userLocale(env, owner.locale));
    const db = await pageFor(env, owner, source.database_id, "edit");
    if ("error" in db) throw new Error("knowledge_database_unavailable");
    if (source.task_database_id && "error" in (await pageFor(env, owner, source.task_database_id, "edit"))) throw new Error("task_database_unavailable");
    const slackEmoji = (await getSetting<{ reaction: string }>(env, "slack", { reaction: "memo" })).reaction;
    const { units, cursor } = await collect(env, source, source.kind === "slack" ? slackEmoji : settings.emoji, now, opts.immediate ? 0 : undefined);
    result.units = units.length;
    if (units.length) {
      const { fields, props } = await knowledgeFields(env, source.database_id, t);
      const kindProp = props.find((p) => p.id === fields.kind);
      const kinds = kindProp?.config.options?.map((o) => o.name).filter(Boolean) ?? [];
      const existingRows = (
        await env.DB.prepare("SELECT id, title, properties FROM pages WHERE database_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 200")
          .bind(source.database_id)
          .all<{ id: string; title: string; properties: string }>()
      ).results;
      const existingIds = new Set(existingRows.map((r) => r.id));
      const kindOf = (props: string) => {
        const v = fields.kind ? (JSON.parse(props) as Record<string, unknown>)[fields.kind] : null;
        return kindProp?.config.options?.find((o) => o.id === v)?.name ?? null;
      };
      const tz = userTimeZone(env, owner.timezone);
      const origin = (settings.origin || env.APP_URL || "").replace(/\/$/, "");
      // 会話の量で依頼を分ける
      for (const batch of batches(units)) {
        const refs = new Map<string, { unit: Unit; message: UnitMessage }>();
        let n = 0;
        const input: LlmInput = {
          kinds: kinds.length ? kinds : [t("決定事項"), t("手順・ノウハウ"), "FAQ", t("仕様"), t("トラブル対応"), t("用語")],
          existing: existingRows.map((r) => ({ id: r.id, title: r.title, kind: kindOf(r.properties) })),
          today: dayKey(now, tz),
          units: batch.map((unit) => ({
            key: unit.key,
            label: unit.label,
            messages: unit.messages.map((message) => {
              const id = `m${++n}`;
              refs.set(id, { unit, message });
              return { id, author: message.author, at: new Date(message.at).toISOString().slice(0, 16), text: message.text.slice(0, 4000) };
            }),
          })),
        };
        const llm = await extract(env, settings.model, input);
        inputTokens += llm.inputTokens;
        outputTokens += llm.outputTokens;
        const count = await applyExtraction(
          { env, owner, t, source, databaseId: source.database_id, fields, props, refs, origin, runId },
          llm.output,
          existingIds,
        );
        result.created += count.created;
        result.updated += count.updated;
        result.tasks += count.tasks;
      }
      // 会議メモは、まとめ終えたら印を付ける
      const inbox = units.flatMap((u) => (u.inboxId ? [u.inboxId] : []));
      if (inbox.length) await env.DB.prepare("UPDATE knowledge_inbox SET processed_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(Date.now(), JSON.stringify(inbox)).run();
      if (result.created || result.updated || result.tasks) await tellOwner(env, owner, t, source, result);
    }
    await env.DB.prepare("UPDATE knowledge_sources SET cursor = coalesce(?, cursor), last_run_at = ?, last_error = NULL WHERE id = ?").bind(cursor, Date.now(), source.id).run();
  } catch (e) {
    result.error = (e as Error).message;
    console.error("knowledge run failed", source.id, e);
    await env.DB.prepare("UPDATE knowledge_sources SET last_run_at = ?, last_error = ? WHERE id = ?").bind(Date.now(), result.error.slice(0, 500), source.id).run();
  }
  await env.DB.prepare("UPDATE knowledge_runs SET finished_at = ?, units = ?, created = ?, updated = ?, tasks = ?, input_tokens = ?, output_tokens = ?, error = ? WHERE id = ?")
    .bind(Date.now(), result.units, result.created, result.updated, result.tasks, inputTokens, outputTokens, result.error ?? null, runId)
    .run();
  return result;
}

function batches(units: Unit[]): Unit[][] {
  const out: Unit[][] = [];
  let cur: Unit[] = [];
  let size = 0;
  for (const u of units) {
    const len = u.messages.reduce((a, m) => a + m.text.length + m.author.length + 30, 0);
    if (cur.length && size + len > CHARS_PER_REQUEST) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(u);
    size += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** まとめた人（設定した人）の受信トレイに知らせる */
async function tellOwner(env: Env, owner: User, t: Translate, source: KnowledgeSource, r: RunResult) {
  const body = t("ナレッジを {0} 件追加、{1} 件に追記しました（タスク {2} 件）。確認してください。", r.created, r.updated, r.tasks);
  await env.DB.prepare("INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, NULL, ?, 'knowledge', ?, ?)")
    .bind(newId(), owner.id, source.database_id, body, Date.now())
    .run();
  await notify(env, { type: "notifications", userId: owner.id });
}

/** 毎時の定期実行から: 設定した時刻になったら、すべての元をまとめる */
export async function runDueKnowledge(env: Env, now: number): Promise<void> {
  const settings = await knowledgeSettings(env);
  // Muse などの AI がまとめる設定なら、その AI の定期タスクが knowledge_backlog を読みに来る
  if (settings.summarizer !== "builtin" || !settings.enabled) return;
  const tz = userTimeZone(env, settings.timezone);
  if (hourIn(now, tz) !== settings.hour) return;
  const { results } = await env.DB.prepare("SELECT * FROM knowledge_sources WHERE enabled = 1 ORDER BY created_at").all<KnowledgeSource>();
  for (const source of results) {
    // 同じ日に二度は回さない（定期実行が送り直されたとき）
    if (source.last_run_at && dayKey(source.last_run_at, tz) === dayKey(now, tz) && hourIn(source.last_run_at, tz) === settings.hour) continue;
    await runKnowledgeSource(env, source, settings, { now });
  }
}
