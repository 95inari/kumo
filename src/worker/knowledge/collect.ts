/**
 * まとめる元から、前回の続きの会話を「束（スレッド・会議メモ 1 つ）」にして集める。
 *   chat:  Kumo のチャンネル（ChatRoom の /knowledge）
 *   slack: Slack のチャンネル（conversations.history / replies。Kumo の Slack アプリがチャンネルに入っていること）
 *   meet:  Apps Script などから届いた会議メモ（knowledge_inbox）
 * 書いている途中の会話を拾わないよう、1 時間より前のものだけを読む。
 */
import { getServerByName } from "partyserver";
import { plainBody } from "../../shared/chat";
import type { Env } from "../env";
import { kumoUserFor, slackApi, slackToPlain } from "../slack/client";
import type { KnowledgeSource } from "./types";

export const SETTLE_MS = 60 * 60 * 1000;
const MAX_UNITS = 40;

export interface UnitMessage {
  author: string;
  text: string;
  at: number;
}

export interface Unit {
  /** 出どころの中で一意（chat:<ページ>:<番号> / slack:<チャンネル>:<ts> / meet:<ID>） */
  key: string;
  /** 元へのリンク（Kumo の中なら /p/... の形） */
  url: string | null;
  /** 出典の表示 */
  label: string;
  at: number;
  messages: UnitMessage[];
  /** 会議メモなら knowledge_inbox の ID（まとめ終えたら印を付ける） */
  inboxId?: string;
}

export interface Collected {
  units: Unit[];
  /** 次に読み始める位置 */
  cursor: string | null;
}

async function names(env: Env, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { results } = await env.DB.prepare("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ id: string; name: string }>();
  return new Map(results.map((r) => [r.id, r.name]));
}

/** settle: 書いている途中の会話を避けて、この時間より前のものだけ読む（手で「今すぐ」のときは 0） */
export async function collect(env: Env, source: KnowledgeSource, emoji: string, now = Date.now(), settle = SETTLE_MS): Promise<Collected> {
  if (source.kind === "chat") return collectChat(env, source, emoji, now - settle);
  if (source.kind === "slack") return collectSlack(env, source, emoji, now - settle);
  return collectMeet(env);
}

async function collectChat(env: Env, source: KnowledgeSource, emoji: string, until: number): Promise<Collected> {
  const page = await env.DB.prepare("SELECT title FROM pages WHERE id = ? AND type = 'chat' AND archived_at IS NULL").bind(source.ref).first<{ title: string }>();
  if (!page) throw new Error("channel_not_found");
  const stub = await getServerByName(env.ChatRoom, source.ref);
  const qs = new URLSearchParams({ after: source.cursor ?? "0", until: String(until), mode: source.mode, emoji });
  const res = await stub.fetch(`https://do/knowledge?${qs}`);
  if (!res.ok) throw new Error("channel_read_failed");
  const data = await res.json<{ units: { root: number; at: number; messages: { seq: number; userId: string; body: string; at: number }[] }[]; last: number }>();
  const units = data.units.slice(0, MAX_UNITS);
  const who = await names(env, [...new Set(units.flatMap((u) => u.messages.flatMap((m) => [m.userId, ...[...m.body.matchAll(/<@([A-Za-z0-9_-]+)>/g)].map((x) => x[1])])))]);
  // 読み切れなかった分は次の回に（束の数で打ち切ったら、最後に読んだ束の番号まで進める）
  const cursor = data.units.length > MAX_UNITS ? String(units.at(-1)!.root) : String(data.last);
  return {
    cursor,
    units: units.map((u) => ({
      key: `chat:${source.ref}:${u.root}`,
      url: `/p/${source.ref}?m=${u.root}`,
      label: `#${page.title}`,
      at: u.at,
      messages: u.messages.map((m) => ({ author: who.get(m.userId) ?? m.userId, text: plainBody(m.body, (id) => who.get(id)), at: m.at })),
    })),
  };
}

interface SlackMsg {
  ts: string;
  text?: string;
  user?: string;
  subtype?: string;
  thread_ts?: string;
  reply_count?: number;
  reactions?: { name: string }[];
}

async function collectSlack(env: Env, source: KnowledgeSource, emoji: string, until: number): Promise<Collected> {
  const teamId = (await slackApi<{ team_id?: string }>(env, "auth.test", {})).team_id ?? "";
  const info = await slackApi<{ channel?: { name?: string } }>(env, "conversations.info", { channel: source.ref });
  const oldest = source.cursor ?? String((until - 7 * 86400e3) / 1000);
  const latest = String(until / 1000);
  const hist = await slackApi<{ messages?: SlackMsg[] }>(env, "conversations.history", { channel: source.ref, oldest, latest, inclusive: "false", limit: "200" });
  if (!hist.ok) throw new Error(`slack_${hist.error ?? "error"}`);
  const msgs = (hist.messages ?? []).filter((m) => !m.subtype || m.subtype === "thread_broadcast" || m.subtype === "file_share").reverse();
  const flaggedName = emoji.replace(/:/g, "");
  const picks: { root: SlackMsg; thread: SlackMsg[] }[] = [];
  let loose: SlackMsg[] = [];
  const flush = () => {
    if (loose.length) picks.push({ root: loose[0], thread: loose.slice(1) });
    loose = [];
  };
  for (const m of msgs) {
    if (picks.length >= MAX_UNITS) break;
    const hasThread = (m.reply_count ?? 0) > 0;
    let thread: SlackMsg[] = [];
    if (hasThread && source.mode !== "all") {
      const r = await slackApi<{ messages?: SlackMsg[] }>(env, "conversations.replies", { channel: source.ref, ts: m.ts, limit: "200" });
      thread = (r.messages ?? []).filter((x) => x.ts !== m.ts);
    }
    const flagged = (x: SlackMsg) => !!x.reactions?.some((r) => r.name === flaggedName);
    const pick = source.mode === "all" || (source.mode === "threads" && hasThread) || (source.mode === "flagged" && (flagged(m) || thread.some(flagged)));
    if (!pick) continue;
    if (source.mode === "all") {
      if (hasThread) {
        flush();
        const r = await slackApi<{ messages?: SlackMsg[] }>(env, "conversations.replies", { channel: source.ref, ts: m.ts, limit: "200" });
        picks.push({ root: m, thread: (r.messages ?? []).filter((x) => x.ts !== m.ts) });
      } else {
        if (loose.length && (new Date(Number(loose[0].ts) * 1000).toDateString() !== new Date(Number(m.ts) * 1000).toDateString() || loose.length >= 40)) flush();
        loose.push(m);
      }
      continue;
    }
    picks.push({ root: m, thread });
  }
  flush();
  const units: Unit[] = [];
  for (const p of picks) {
    const all = [p.root, ...p.thread];
    const link = await slackApi<{ permalink?: string }>(env, "chat.getPermalink", { channel: source.ref, message_ts: p.root.ts });
    const messages: UnitMessage[] = [];
    for (const m of all) {
      messages.push({ author: m.user ? (await kumoUserFor(env, teamId, m.user)).name : "Slack", text: await slackToPlain(env, teamId, m.text ?? ""), at: Number(m.ts) * 1000 });
    }
    units.push({ key: `slack:${source.ref}:${p.root.ts}`, url: link.permalink ?? null, label: info.channel?.name ? `#${info.channel.name}` : "Slack", at: Number(p.root.ts) * 1000, messages });
  }
  const lastTs = picks.length >= MAX_UNITS ? picks.at(-1)!.root.ts : (msgs.at(-1)?.ts ?? source.cursor ?? latest);
  return { units, cursor: lastTs };
}

async function collectMeet(env: Env): Promise<Collected> {
  const { results } = await env.DB.prepare("SELECT * FROM knowledge_inbox WHERE kind = 'meet' AND processed_at IS NULL ORDER BY occurred_at LIMIT ?")
    .bind(MAX_UNITS)
    .all<{ id: string; user_id: string; key: string; title: string; url: string | null; body: string; occurred_at: number }>();
  return {
    cursor: null,
    units: results.map((r) => ({
      key: `meet:${r.key}`,
      url: r.url,
      label: r.title,
      at: r.occurred_at,
      inboxId: r.id,
      // 会議メモは段落ごとに分けて、根拠として引けるようにする
      messages: r.body
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 400)
        .map((text) => ({ author: r.title, text, at: r.occurred_at })),
    })),
  };
}
