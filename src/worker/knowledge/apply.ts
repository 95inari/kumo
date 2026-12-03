/**
 * AI が取り出したナレッジを検証して、ナレッジベースに書く。
 *   - 根拠（sources）の ID が実在しない記事は捨てる。引用は AI に書かせず、ID から元の発言を引く
 *   - 新しい記事は「要確認」で作る。同じ話題の記事には追記し、「要確認」に戻す
 *   - 会議の次のステップは、タスクのデータベースが決めてあれば行にする
 */
import { matchPeople, norm, parseDate } from "../../shared/capture";
import { m } from "../../shared/i18n";
import type { DbProperty, User } from "../../shared/types";
import type { Env } from "../env";
import type { Translate } from "../i18n";
import { convertContext, optionIds } from "../lib/capture";
import type { SeedBlock, SeedRun } from "../lib/doc-builder";
import type { KnowledgeFields } from "../lib/knowledge";
import { insertPage } from "../lib/pages";
import { newId, parseJson, sha256 } from "../lib/util";
import { editNote, pageChanged } from "../lib/writes";
import { loadProperties } from "../routes/databases";
import type { Unit, UnitMessage } from "./collect";
import type { Extraction } from "./llm";
import type { KnowledgeSource } from "./types";

export interface ApplyContext {
  env: Env;
  owner: User;
  t: Translate;
  source: KnowledgeSource;
  databaseId: string;
  fields: KnowledgeFields;
  props: DbProperty[];
  /** m1… → その発言と束 */
  refs: Map<string, { unit: Unit; message: UnitMessage }>;
  origin: string;
  runId: string;
}

export interface ApplyCount {
  created: number;
  updated: number;
  tasks: number;
}

const absolute = (origin: string, url: string | null) => (url?.startsWith("/") ? origin + url : url);
const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** 本文: 要約・要点・根拠の引用・出典のリンク */
function articleBlocks(ctx: ApplyContext, item: Extraction["items"][number], refs: { unit: Unit; message: UnitMessage }[], heading?: string): SeedBlock[] {
  const { t } = ctx;
  const blocks: SeedBlock[] = [];
  if (heading) blocks.push({ type: "heading", level: 3, text: heading });
  if (item.summary.trim()) blocks.push({ type: "paragraph", text: item.summary.trim().slice(0, 2000) });
  for (const p of item.points.slice(0, 12)) if (p.trim()) blocks.push({ type: "bulletListItem", text: p.trim().slice(0, 500) });
  blocks.push({ type: "heading", level: 3, text: t("根拠") });
  for (const r of refs.slice(0, 8)) blocks.push({ type: "quote", text: `${r.message.author}: ${r.message.text.slice(0, 500)}` });
  const units = [...new Map(refs.map((r) => [r.unit.key, r.unit])).values()];
  const runs: SeedRun[] = [{ text: `${t("出典")}: ` }];
  units.forEach((u, i) => {
    if (i) runs.push({ text: " / " });
    runs.push({ text: u.label || u.key, href: absolute(ctx.origin, u.url) ?? undefined });
  });
  blocks.push({ type: "paragraph", text: "", runs });
  return blocks;
}

async function optionId(ctx: ApplyContext, propId: string | null, name: string | null): Promise<string | null> {
  if (!propId || !name) return null;
  const prop = ctx.props.find((p) => p.id === propId);
  if (!prop) return null;
  const hit = prop.config.options?.find((o) => norm(o.name) === norm(name));
  return hit?.id ?? null;
}

/** 「要確認」（無ければ todo の最初の選択肢） */
function reviewStatus(ctx: ApplyContext): string | null {
  return reviewOption(ctx.props.find((p) => p.id === ctx.fields.status), ctx.t)?.id ?? null;
}

/** 「要確認」の選択肢（無ければ todo の最初の選択肢） */
export function reviewOption(prop: DbProperty | undefined, t: Translate) {
  const opts = prop?.config.options ?? [];
  return opts.find((o) => o.name === t("要確認")) ?? opts.find((o) => o.group === "todo") ?? opts[0] ?? null;
}

export const originName = (kind: KnowledgeSource["kind"]) => (kind === "slack" ? m("Slack") : kind === "meet" ? m("会議メモ") : m("チャンネル"));

export async function applyExtraction(ctx: ApplyContext, out: Extraction, existingIds: Set<string>): Promise<ApplyCount> {
  const { env, owner, t } = ctx;
  const count: ApplyCount = { created: 0, updated: 0, tasks: 0 };
  const users = (await convertContext(env, owner, { users: true })).users;
  const dayCtx = await convertContext(env, owner, { users: false });
  for (const item of out.items) {
    if (item.action === "skip") continue;
    const refs = item.sources.map((s) => ctx.refs.get(s)).filter((r): r is NonNullable<typeof r> => !!r);
    if (!refs.length || !item.title.trim()) continue;
    const title = item.title.trim().slice(0, 200);
    const unit = refs[0].unit;
    const date = isDay(item.date) ? item.date : new Date(unit.at).toISOString().slice(0, 10);
    const values: Record<string, unknown> = {};
    const status = reviewStatus(ctx);
    if (ctx.fields.status && status) values[ctx.fields.status] = status;

    if (item.action === "update" && item.targetId && existingIds.has(item.targetId)) {
      await editNote(env, owner, item.targetId, {
        kind: "blocks",
        requestId: `knowledge:${ctx.runId}:${item.targetId}:${await sha256(title)}`,
        blocks: articleBlocks(ctx, item, refs, t("{0} の追記", date)),
      });
      if (ctx.fields.tags && item.tags.length) {
        const prop = ctx.props.find((p) => p.id === ctx.fields.tags)!;
        const row = await env.DB.prepare("SELECT properties FROM pages WHERE id = ?").bind(item.targetId).first<string>("properties");
        const current = (parseJson<Record<string, unknown>>(row, {})[prop.id] as string[] | undefined) ?? [];
        values[prop.id] = [...new Set([...current, ...(await optionIds(env, owner, ctx.databaseId, prop, item.tags.slice(0, 8), t))])];
      }
      await env.DB.prepare("UPDATE pages SET properties = json_patch(properties, ?), updated_at = ?, updated_by = ? WHERE id = ?")
        .bind(JSON.stringify(values), Date.now(), owner.id, item.targetId)
        .run();
      await pageChanged(env, item.targetId, ctx.databaseId);
      count.updated++;
      continue;
    }

    // 新しい記事。同じ束・同じタイトルなら二度は作らない
    const rowId = await sha256(`knowledge:${ctx.source.id}:${unit.key}:${norm(title)}`);
    if (await env.DB.prepare("SELECT 1 FROM pages WHERE id = ?").bind(rowId).first()) continue;
    const kindId = await optionId(ctx, ctx.fields.kind, item.kind);
    if (ctx.fields.kind && kindId) values[ctx.fields.kind] = kindId;
    const originId = await optionId(ctx, ctx.fields.origin, t(originName(ctx.source.kind)));
    if (ctx.fields.origin && originId) values[ctx.fields.origin] = originId;
    if (ctx.fields.tags && item.tags.length) {
      const prop = ctx.props.find((p) => p.id === ctx.fields.tags)!;
      values[prop.id] = await optionIds(env, owner, ctx.databaseId, prop, [...new Set(item.tags.map((x) => x.trim()).filter(Boolean))].slice(0, 8), t);
    }
    const url = absolute(ctx.origin, unit.url);
    if (ctx.fields.source && url && /^https?:\/\//.test(url)) values[ctx.fields.source] = url;
    if (ctx.fields.date) values[ctx.fields.date] = { start: date, end: null };
    const people = matchPeople(item.people.join(","), users);
    if (ctx.fields.people && people.length) values[ctx.fields.people] = people;

    const seeded = await (await editNote(env, owner, rowId, { kind: "blocks", requestId: "initial", blocks: articleBlocks(ctx, item, refs), initial: true }))
      .json<{ text: string; charCount: number }>();
    await insertPage(env, owner, { id: rowId, type: "doc", parentId: ctx.databaseId, databaseId: ctx.databaseId, title, properties: values, bodyIndex: seeded }, [
      // 行の「出典」に出す
      env.DB.prepare(
        `INSERT OR IGNORE INTO captures (id, user_id, request_id, source_kind, source_ref, source_url, source_label, excerpt, database_id, page_id, property_id, created_row, created_at)
         VALUES (?, ?, ?, 'ai', ?, ?, ?, ?, ?, ?, 'body', 1, ?)`,
      ).bind(newId(), owner.id, `knowledge:${rowId}`, unit.key.slice(0, 500), url ?? null, unit.label.slice(0, 300), item.summary.slice(0, 4000), ctx.databaseId, rowId, Date.now()),
    ]);
    existingIds.add(rowId);
    count.created++;
  }

  // 次のステップ → タスク
  if (ctx.source.task_database_id && out.tasks.length) {
    const taskProps = await loadProperties(env, ctx.source.task_database_id);
    const person = taskProps.find((p) => p.type === "person");
    const due = taskProps.find((p) => p.type === "date");
    for (const task of out.tasks.slice(0, 30)) {
      const refs = task.sources.map((s) => ctx.refs.get(s)).filter((r): r is NonNullable<typeof r> => !!r);
      if (!refs.length || !task.title.trim()) continue;
      const rowId = await sha256(`knowledge-task:${ctx.source.id}:${refs[0].unit.key}:${norm(task.title)}`);
      if (await env.DB.prepare("SELECT 1 FROM pages WHERE id = ?").bind(rowId).first()) continue;
      const values: Record<string, unknown> = {};
      const who = task.assignee ? matchPeople(task.assignee, users) : [];
      if (person && who.length) values[person.id] = who.slice(0, 1);
      const day = task.due ? (isDay(task.due) ? task.due : parseDate(task.due, dayCtx, false)) : null;
      if (due && day) values[due.id] = { start: day, end: null };
      const blocks: SeedBlock[] = [
        ...refs.slice(0, 4).map((r) => ({ type: "quote" as const, text: `${r.message.author}: ${r.message.text.slice(0, 500)}` })),
        { type: "paragraph", text: "", runs: [{ text: `${t("出典")}: ` }, { text: refs[0].unit.label, href: absolute(ctx.origin, refs[0].unit.url) ?? undefined }] },
      ];
      const seeded = await (await editNote(env, owner, rowId, { kind: "blocks", requestId: "initial", blocks, initial: true })).json<{ text: string; charCount: number }>();
      await insertPage(env, owner, { id: rowId, type: "doc", parentId: ctx.source.task_database_id, databaseId: ctx.source.task_database_id, title: task.title.trim().slice(0, 200), properties: values, bodyIndex: seeded });
      count.tasks++;
    }
    if (count.tasks) await pageChanged(env, ctx.source.task_database_id, ctx.source.task_database_id);
  }
  if (count.created) await pageChanged(env, ctx.databaseId, ctx.databaseId);
  return count;
}
