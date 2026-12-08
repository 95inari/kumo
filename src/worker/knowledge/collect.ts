import { roomName } from "../lib/workspaces";
/**
 * まとめる元から、前回の続きの会話を「束（スレッド・会議メモ 1 つ）」にして集める。
 *   chat:  Kumo のチャンネル（ChatRoom の /knowledge）
 *   meet:  Apps Script などから届いた会議メモ（knowledge_inbox）
 * 書いている途中の会話を拾わないよう、1 時間より前のものだけを読む。
 */
import { getServerByName } from "partyserver";
import { groupMentionIds, mentionIds, plainBody } from "../../shared/chat";
import type { Env } from "../env";
import type { KnowledgeSource } from "./types";

export const SETTLE_MS = 60 * 60 * 1000;
const MAX_UNITS = 40;

export interface UnitMessage {
  author: string;
  text: string;
  at: number;
}

export interface Unit {
  /** 出どころの中で一意（chat:<ページ>:<番号> / meet:<ID>） */
  key: string;
  /** 元へのリンク（Kumo の中なら /chat/... の形） */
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
  return collectMeet(env);
}

async function collectChat(env: Env, source: KnowledgeSource, emoji: string, until: number): Promise<Collected> {
  const page = await env.DB.prepare("SELECT title FROM pages WHERE id = ? AND type = 'chat' AND archived_at IS NULL").bind(source.ref).first<{ title: string }>();
  if (!page) throw new Error("channel_not_found");
  const stub = await getServerByName(env.ChatRoom, roomName(env, source.ref));
  const qs = new URLSearchParams({ after: source.cursor ?? "0", until: String(until), mode: source.mode, emoji });
  const res = await stub.fetch(`https://do/knowledge?${qs}`);
  if (!res.ok) throw new Error("channel_read_failed");
  const data = await res.json<{ units: { root: number; at: number; messages: { seq: number; userId: string; body: string; at: number }[] }[]; last: number }>();
  const units = data.units.slice(0, MAX_UNITS);
  const messages = units.flatMap((u) => u.messages);
  const groupIds = [...new Set(messages.flatMap((m) => groupMentionIds(m.body)))];
  const [who, groups] = await Promise.all([
    names(env, [...new Set(messages.flatMap((m) => [m.userId, ...mentionIds(m.body)]))]),
    groupIds.length ? env.DB.prepare("SELECT id, name FROM user_groups WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(groupIds)).all<{ id: string; name: string }>() : null,
  ]);
  const groupNames = new Map(groups?.results.map((g) => [g.id, g.name]));
  // 読み切れなかった分は次の回に（束の数で打ち切ったら、最後に読んだ束の番号まで進める）
  const cursor = data.units.length > MAX_UNITS ? String(units.at(-1)!.root) : String(data.last);
  return {
    cursor,
    units: units.map((u) => ({
      key: `chat:${source.ref}:${u.root}`,
      url: `/chat/${source.ref}?m=${u.root}`,
      label: `#${page.title}`,
      at: u.at,
      messages: u.messages.map((m) => ({ author: who.get(m.userId) ?? m.userId, text: plainBody(m.body, (id) => who.get(id), (id) => groupNames.get(id)), at: m.at })),
    })),
  };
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
