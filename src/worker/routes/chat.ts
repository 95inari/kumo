/**
 * チャンネルの API（/api/chat）。メッセージのやりとりは WebSocket（/parties/chat-room/:id → ChatRoom）。
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { getAccessMap } from "../access";

export const chatRoutes = new Hono<AppEnv>();

/** サイドバー用: チャンネルごとの未読と、未読のメンション・返信の数 */
chatRoutes.get("/unread", async (c) => {
  const user = c.get("user");
  const [heads, mentions] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT h.page_id, h.last_seq, coalesce(r.last_seq, 0) AS read_seq FROM chat_heads h
       JOIN pages p ON p.id = h.page_id AND p.archived_at IS NULL
       LEFT JOIN chat_reads r ON r.page_id = h.page_id AND r.user_id = ?`,
    ).bind(user.id),
    c.env.DB.prepare(
      `SELECT n.page_id, count(*) AS n FROM notifications n JOIN pages p ON p.id = n.page_id AND p.type = 'chat'
       WHERE n.user_id = ? AND n.read_at IS NULL AND n.kind IN ('mention', 'reply') GROUP BY n.page_id`,
    ).bind(user.id),
  ]);
  const access = await getAccessMap(c.env, user);
  const counts = new Map((mentions.results as { page_id: string; n: number }[]).map((r) => [r.page_id, r.n]));
  const out = (heads.results as { page_id: string; last_seq: number; read_seq: number }[])
    .filter((r) => (access.get(r.page_id) ?? "none") !== "none")
    .map((r) => ({ pageId: r.page_id, unread: r.last_seq > r.read_seq, mentions: counts.get(r.page_id) ?? 0 }));
  return c.json(out);
});
