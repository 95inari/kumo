import { roomWorkspace } from "../lib/workspaces";
import { fileKey } from "../lib/boardFiles";
import { Server, type Connection, type ConnectionContext } from "partyserver";
import type { Env } from "../env";
import {
  CHAT_MAX_BODY,
  CHAT_MAX_FILES,
  CHAT_PAGE,
  groupMentionIds,
  mentionIds,
  plainBody,
  type ChatClientMessage,
  type ChatFile,
  type ChatMessage,
  type ChatServerMessage,
} from "../../shared/chat";
import type { User } from "../../shared/types";
import { isInsidePrivateChat, pageViewers } from "../access";
import { toUser, type UserRow } from "../auth";
import { notify, notifyUsers } from "../hub";
import { deliverChatNotices, type NoticeReason } from "../notify";
import { canWrite, connStateFrom, recheckConnection, type ConnState } from "../lib/room";
import { newId } from "../lib/util";

/**
 * チャンネル（Slack 風のチャット）1 つ分の部屋。ページ ID ごとに 1 つ。
 * メッセージ・スレッド・リアクションはこの Durable Object の SQLite に保存し、つないでいる画面に配る。
 * D1 には未読（chat_heads / chat_reads）・参加者（chat_members）・スレッドの一覧（chat_threads）・横断検索（chat_fts）・通知だけを書く。
 * やりとりの形は src/shared/chat.ts。
 */
const REVALIDATE_MS = 60 * 1000;

interface Row {
  seq: number;
  id: string;
  parent_seq: number | null;
  user_id: string;
  body: string;
  files: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  reply_count: number;
  last_reply_at: number | null;
  reply_users: string;
  fts_rid: number | null;
  pinned_at: number | null;
  pinned_by: string | null;
}

export class ChatRoom extends Server<Env> {
  private team?: ReturnType<typeof roomWorkspace>;
  private get workspace() {
    return this.team ??= roomWorkspace(this.env, this.name);
  }

  static options = { hibernate: true };

  private ready = false;
  private get store() {
    return this.ctx.storage.sql;
  }

  private ensure() {
    if (this.ready) return;
    this.store.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL,
      parent_seq INTEGER,
      user_id TEXT NOT NULL,
      body TEXT NOT NULL,
      files TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      edited_at INTEGER,
      deleted_at INTEGER,
      reply_count INTEGER NOT NULL DEFAULT 0,
      last_reply_at INTEGER,
      reply_users TEXT NOT NULL DEFAULT '[]',
      fts_rid INTEGER,
      pinned_at INTEGER,
      pinned_by TEXT
    )`);
    // ピン留めは後から足した列（前からある部屋には足す）
    const cols = this.store.exec("PRAGMA table_info(messages)").toArray() as { name: string }[];
    if (!cols.some((c) => c.name === "pinned_at")) {
      this.store.exec("ALTER TABLE messages ADD COLUMN pinned_at INTEGER");
      this.store.exec("ALTER TABLE messages ADD COLUMN pinned_by TEXT");
    }
    this.store.exec("CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_seq, seq)");
    this.store.exec("CREATE UNIQUE INDEX IF NOT EXISTS messages_client ON messages(user_id, id)");
    this.store.exec("CREATE TABLE IF NOT EXISTS reactions (seq INTEGER NOT NULL, emoji TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (seq, emoji, user_id))");
    this.ready = true;
  }

  private rows(sql: string, ...args: (string | number | null)[]): Row[] {
    return this.store.exec(sql, ...args).toArray() as unknown as Row[];
  }

  /** 行 → 画面に送る形（リアクションをまとめて付ける） */
  private toMessages(rows: Row[]): ChatMessage[] {
    if (!rows.length) return [];
    const reacts = this.store
      .exec("SELECT seq, emoji, user_id FROM reactions WHERE seq IN (SELECT value FROM json_each(?)) ORDER BY created_at", JSON.stringify(rows.map((r) => r.seq)))
      .toArray() as { seq: number; emoji: string; user_id: string }[];
    const bySeq = new Map<number, Map<string, string[]>>();
    for (const r of reacts) {
      const m = bySeq.get(r.seq) ?? new Map<string, string[]>();
      m.set(r.emoji, [...(m.get(r.emoji) ?? []), r.user_id]);
      bySeq.set(r.seq, m);
    }
    return rows.map((r) => ({
      seq: r.seq,
      id: r.id,
      parent: r.parent_seq,
      userId: r.user_id,
      body: r.deleted_at ? "" : r.body,
      files: r.deleted_at ? [] : (JSON.parse(r.files) as ChatFile[]),
      createdAt: r.created_at,
      editedAt: r.edited_at,
      deleted: !!r.deleted_at,
      replyCount: r.reply_count,
      lastReplyAt: r.last_reply_at,
      replyUsers: JSON.parse(r.reply_users) as string[],
      reactions: [...(bySeq.get(r.seq) ?? new Map<string, string[]>()).entries()].map(([emoji, users]) => ({ emoji, users })),
      pinnedAt: r.deleted_at ? null : (r.pinned_at ?? null),
      pinnedBy: r.deleted_at ? null : (r.pinned_by ?? null),
    }));
  }

  private one(seq: number): Row | undefined {
    return this.rows("SELECT * FROM messages WHERE seq = ?", seq)[0];
  }

  /** seq までの、チャンネル直下のメッセージの数（未読の件数に使う） */
  private topCount(upTo = Number.MAX_SAFE_INTEGER): number {
    return (this.store.exec("SELECT count(*) AS n FROM messages WHERE parent_seq IS NULL AND seq <= ?", upTo).one() as { n: number }).n;
  }

  private send(conn: Connection, msg: ChatServerMessage) {
    conn.send(JSON.stringify(msg));
  }

  private broadcastMessage(row: Row | undefined) {
    if (!row) return;
    this.broadcastChat({ t: "msg", message: this.toMessages([row])[0] });
  }

  private broadcastChat(message: ChatServerMessage, except?: string) {
    for (const conn of this.getConnections()) {
      const state = conn.state as ConnState | null;
      if (conn.id !== except && state?.user && state.access !== "none") this.send(conn, message);
    }
  }

  bookmarkTargetExists(root: number, reply: number | null): boolean {
    this.ensure();
    const row = this.one(reply ?? root);
    return !!row && row.parent_seq === (reply === null ? null : root) &&
      (!row.deleted_at || (reply === null && row.reply_count > 0));
  }

  bookmarksChanged() {
    this.broadcastChat({ t: "bookmarks" });
  }

  /** 新しい順に count 件（古い順に並べて返す） */
  private latest(before: number | null, count = CHAT_PAGE) {
    const rows = this.rows(
      "SELECT * FROM messages WHERE parent_seq IS NULL AND seq < ? ORDER BY seq DESC LIMIT ?",
      before ?? Number.MAX_SAFE_INTEGER,
      count + 1,
    );
    return { messages: this.toMessages(rows.slice(0, count).reverse()), hasMore: rows.length > count };
  }

  // ---- 接続 ----
  async onConnect(conn: Connection, ctx: ConnectionContext) {
    this.ensure();
    const state = connStateFrom(ctx.request.headers);
    if (!state.user) return conn.close(4001, "unauthorized");
    conn.setState(state);
    void this.scheduleRevalidate();
    const read = await this.workspace.env.DB.prepare("SELECT last_seq FROM chat_reads WHERE user_id = ? AND page_id = ?").bind(state.user.id, this.workspace.pageId).first<number>("last_seq");
    const { messages, hasMore } = this.latest(null);
    this.send(conn, { t: "init", messages, hasMore, access: state.access, lastRead: read ?? 0, archived: false });
  }

  async onMessage(conn: Connection, raw: string | ArrayBuffer) {
    if (typeof raw !== "string") return;
    this.ensure();
    const s = conn.state as ConnState | null;
    if (!s?.user) return;
    let msg: ChatClientMessage;
    try {
      msg = JSON.parse(raw) as ChatClientMessage;
    } catch {
      return;
    }
    const user = s.user;
    const fail = (message: string, id?: string) => this.send(conn, { t: "error", message, id });
    switch (msg.t) {
      case "send": {
        if (!canWrite(s)) return fail("read_only", msg.id);
        const id = String(msg.id ?? "").slice(0, 64);
        const body = typeof msg.body === "string" ? msg.body.trim() : "";
        const files = cleanFiles(this.workspace.env, msg.files);
        if (!id || (!body && !files.length)) return fail("empty", id);
        if (body.length > CHAT_MAX_BODY) return fail("too_long", id);
        if (user.role === "guest" && groupMentionIds(body).length) return fail("forbidden", id);
        // 同じ送信が二度届いたら、前の分を返す
        const dup = this.rows("SELECT * FROM messages WHERE user_id = ? AND id = ?", user.id, id)[0];
        if (dup) return this.send(conn, { t: "msg", message: this.toMessages([dup])[0] });
        let parent: Row | undefined;
        if (msg.parent != null) {
          parent = this.one(Number(msg.parent));
          if (!parent || parent.parent_seq !== null) return fail("no_parent", id);
        }
        const at = Date.now();
        const row = this.rows(
          "INSERT INTO messages (id, parent_seq, user_id, body, files, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
          id,
          parent?.seq ?? null,
          user.id,
          body,
          JSON.stringify(files),
          at,
        )[0];
        if (parent) {
          const users = [user.id, ...(JSON.parse(parent.reply_users) as string[]).filter((u) => u !== user.id)].slice(0, 3);
          this.store.exec("UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ?, reply_users = ? WHERE seq = ?", at, JSON.stringify(users), parent.seq);
        }
        this.broadcastMessage(row);
        if (parent) this.broadcastMessage(this.one(parent.seq));
        this.ctx.waitUntil(this.afterSend(user, row, parent).catch((e) => console.error("chat afterSend failed", e)));
        return;
      }
      case "edit": {
        const row = this.one(Number(msg.seq));
        const body = typeof msg.body === "string" ? msg.body.trim() : "";
        if (!row || row.deleted_at || row.user_id !== user.id || !canWrite(s)) return fail("forbidden");
        if (!body && JSON.parse(row.files).length === 0) return fail("empty");
        if (body.length > CHAT_MAX_BODY) return fail("too_long");
        if (user.role === "guest" && groupMentionIds(body).length) return fail("forbidden");
        this.store.exec("UPDATE messages SET body = ?, edited_at = ? WHERE seq = ?", body, Date.now(), row.seq);
        const updated = this.one(row.seq)!;
        this.broadcastMessage(updated);
        this.ctx.waitUntil(this.reindex(updated).catch((e) => console.error("chat reindex failed", e)));
        return;
      }
      case "delete": {
        const row = this.one(Number(msg.seq));
        if (!row || row.deleted_at) return;
        if (!(row.user_id === user.id && canWrite(s)) && s.access !== "full") return fail("forbidden");
        this.store.exec("UPDATE messages SET deleted_at = ?, body = '', files = '[]', pinned_at = NULL, pinned_by = NULL WHERE seq = ?", Date.now(), row.seq);
        this.store.exec("DELETE FROM reactions WHERE seq = ?", row.seq);
        const updated = this.one(row.seq)!;
        this.broadcastMessage(updated);
        this.ctx.waitUntil(this.reindex(updated).catch((e) => console.error("chat reindex failed", e)));
        return;
      }
      case "react": {
        const row = this.one(Number(msg.seq));
        const emoji = typeof msg.emoji === "string" ? msg.emoji.trim() : "";
        if (!row || row.deleted_at || !canWrite(s)) return fail("forbidden");
        if (!emoji || [...emoji].length > 8 || /\s/.test(emoji)) return;
        const had = this.store.exec("SELECT 1 FROM reactions WHERE seq = ? AND emoji = ? AND user_id = ?", row.seq, emoji, user.id).toArray().length > 0;
        if (had) this.store.exec("DELETE FROM reactions WHERE seq = ? AND emoji = ? AND user_id = ?", row.seq, emoji, user.id);
        else this.store.exec("INSERT INTO reactions (seq, emoji, user_id, created_at) VALUES (?, ?, ?, ?)", row.seq, emoji, user.id, Date.now());
        this.broadcastMessage(row);
        return;
      }
      case "history": {
        if (msg.parent != null) {
          const parent = Number(msg.parent);
          const rows = this.rows("SELECT * FROM messages WHERE parent_seq = ? ORDER BY seq LIMIT 500", parent);
          const head = this.one(parent);
          return this.send(conn, { t: "history", parent, messages: this.toMessages(head ? [head, ...rows] : rows), hasMore: false });
        }
        if (msg.around != null) {
          // その番号を含む前後（通知・検索から飛んできたとき）
          const around = Number(msg.around);
          const target = this.one(around);
          const top = target?.parent_seq ?? around;
          const older = this.latest(top + 1, CHAT_PAGE);
          const newer = this.rows("SELECT * FROM messages WHERE parent_seq IS NULL AND seq > ? ORDER BY seq LIMIT ?", top, CHAT_PAGE);
          return this.send(conn, { t: "history", parent: null, messages: [...older.messages, ...this.toMessages(newer)], hasMore: older.hasMore, around: top });
        }
        const { messages, hasMore } = this.latest(msg.before != null ? Number(msg.before) : null);
        return this.send(conn, { t: "history", parent: null, messages, hasMore });
      }
      case "read": {
        if (msg.parent != null) {
          const root = Math.floor(Number(msg.parent) || 0);
          if (root > 0) this.ctx.waitUntil(this.markThreadRead(user.id, root).catch((e) => console.error("chat thread read failed", e)));
          return;
        }
        const seq = Math.max(0, Math.floor(Number(msg.seq) || 0));
        this.ctx.waitUntil(this.markRead(user.id, seq).catch((e) => console.error("chat read failed", e)));
        return;
      }
      case "typing": {
        if (!canWrite(s)) return;
        const parent = msg.parent != null ? Math.floor(Number(msg.parent) || 0) || null : null;
        this.broadcastChat({ t: "typing", userId: user.id, parent }, conn.id);
        return;
      }
      case "pin": {
        const row = this.one(Number(msg.seq));
        // 外部ゲストはピン留めできない
        if (!row || row.deleted_at || !canWrite(s) || user.role === "guest") return fail("forbidden");
        if (row.pinned_at) this.store.exec("UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE seq = ?", row.seq);
        else this.store.exec("UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE seq = ?", Date.now(), user.id, row.seq);
        this.broadcastMessage(this.one(row.seq));
        return;
      }
      case "pins": {
        const rows = this.rows("SELECT * FROM messages WHERE pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC LIMIT 100");
        return this.send(conn, { t: "pins", messages: this.toMessages(rows) });
      }
      case "recheck": {
        void this.recheck(conn, new Map(), true).catch((e) => console.error("Failed to recheck access", e));
        return;
      }
    }
  }

  // ---- D1 への反映（未読・検索・通知） ----
  private async names(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const { results } = await this.workspace.env.DB.prepare("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ id: string; name: string }>();
    return new Map(results.map((r) => [r.id, r.name]));
  }

  private async textNames(bodies: string[], authors: string[] = []) {
    const groups = [...new Set(bodies.flatMap(groupMentionIds))];
    const [users, listed] = await Promise.all([
      this.names([...new Set([...authors, ...bodies.flatMap(mentionIds)])]),
      groups.length
        ? this.workspace.env.DB.prepare("SELECT id, name FROM user_groups WHERE id IN (SELECT value FROM json_each(?))")
            .bind(JSON.stringify(groups)).all<{ id: string; name: string }>()
        : null,
    ]);
    const groupNames = new Map(listed?.results.map((g) => [g.id, g.name]));
    return { users, text: (body: string) => plainBody(body, (id) => users.get(id), (id) => groupNames.get(id)) };
  }

  private async afterSend(sender: User, row: Row, parent: Row | undefined) {
    const env = this.workspace.env;
    const pageId = this.workspace.pageId;
    const info = await env.DB.prepare("SELECT p.dm, p.title, coalesce(h.everyone, 0) AS everyone FROM pages p LEFT JOIN chat_heads h ON h.page_id = p.id WHERE p.id = ?")
      .bind(pageId)
      .first<{ dm: number; title: string; everyone: number }>();
    const mentioned = mentionIds(row.body).filter((u) => u !== sender.id).slice(0, 20);
    const groupIds = sender.role === "guest" ? [] : groupMentionIds(row.body);
    const [names, groupMembers] = await Promise.all([
      this.textNames(parent ? [row.body, parent.body] : [row.body]),
      groupIds.length
        ? env.DB.prepare(`SELECT DISTINCT m.user_id FROM user_group_members m JOIN users u ON u.id = m.user_id
            WHERE m.group_id IN (SELECT value FROM json_each(?)) AND u.disabled = 0 AND u.role <> 'guest' AND u.id <> ?`)
            .bind(JSON.stringify(groupIds), sender.id).all<{ user_id: string }>()
        : null,
    ]);
    const text = names.text(row.body) || fileNames(row);
    const stmts: D1PreparedStatement[] = [
      // 公開チャンネルに書いた人は参加する。非公開では、送信の直後に外された人を戻さない。
      env.DB.prepare(`INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at)
        SELECT id, ?, ? FROM pages WHERE id = ? AND restricted = 0 AND dm = 0`).bind(sender.id, row.created_at, pageId),
    ];
    if (!parent) {
      const count = this.topCount();
      stmts.push(
        env.DB.prepare(
          `INSERT INTO chat_heads (page_id, last_seq, last_at, top_count) VALUES (?, ?, ?, ?)
           ON CONFLICT(page_id) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq), last_at = excluded.last_at, top_count = max(top_count, excluded.top_count)`,
        ).bind(pageId, row.seq, row.created_at, count),
        readStatement(env, sender.id, pageId, row.seq, count),
      );
    }
    // 通知: メンションされた人と、スレッドに参加している人（チャンネルを見られる人だけ）
    const anchor = parent ? `${parent.seq}/${row.seq}` : String(row.seq);
    const replyTo = parent ? [parent.user_id, ...this.rows("SELECT DISTINCT user_id FROM messages WHERE parent_seq = ?", parent.seq).map((r) => r.user_id)] : [];
    const targets = new Map<string, "mention" | "reply">();
    for (const u of mentioned) targets.set(u, "mention");
    for (const { user_id } of groupMembers?.results ?? []) targets.set(user_id, "mention");
    for (const u of replyTo) if (u !== sender.id && !targets.has(u)) targets.set(u, "reply");
    const starred = parent
      ? (await env.DB.prepare("SELECT user_id FROM chat_threads WHERE page_id = ? AND root_seq = ? AND starred = 1")
          .bind(pageId, parent.seq).all<{ user_id: string }>()).results.map((f) => f.user_id)
      : [];
    const candidates = [...new Set([...targets.keys(), ...starred])];
    const users = candidates.length
      ? (await env.DB.prepare("SELECT * FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify(candidates)).all<UserRow>()).results.map(toUser)
      : [];
    const viewers = await pageViewers(env, pageId, users);
    const notified = [...targets.keys()].filter((u) => viewers.has(u));
    const followers = starred.filter((u) => viewers.has(u));
    if (notified.length) {
      const recipients = notified.map((u) => ({ id: newId(), userId: u, kind: targets.get(u) }));
      stmts.push(env.DB.prepare(
        `INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at, anchor)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.userId'), ?, ?, json_extract(value, '$.kind'), ?, ?, ?
         FROM json_each(?)`,
      ).bind(sender.id, pageId, text.slice(0, 200), row.created_at, anchor, JSON.stringify(recipients)));
    }
    // スレッドの一覧: 親を書いた人・返信した人・この返信でメンションされた人
    const participants = parent ? [sender.id, ...notified] : [];
    if (parent) {
      const rootText = (names.text(parent.body) || fileNames(parent)).slice(0, 300);
      // お気に入りにしただけの人の一覧にも、新しい返信を反映する
      stmts.push(
        env.DB.prepare("UPDATE chat_threads SET root_text = ?, last_text = ?, last_user_id = ?, last_reply_at = ? WHERE page_id = ? AND root_seq = ? AND joined = 0").bind(
          rootText,
          text.slice(0, 300),
          sender.id,
          row.created_at,
          pageId,
          parent.seq,
        ),
      );
      stmts.push(
        env.DB.prepare(
          `INSERT INTO chat_threads (user_id, page_id, root_seq, root_user_id, root_text, last_text, last_user_id, last_reply_at, read_at, joined)
             SELECT value, ?, ?, ?, ?, ?, ?, ?, CASE WHEN value = ? THEN ? ELSE 0 END, 1 FROM json_each(?) WHERE 1
             ON CONFLICT(user_id, page_id, root_seq) DO UPDATE SET root_user_id = excluded.root_user_id, root_text = excluded.root_text, last_text = excluded.last_text,
               last_user_id = excluded.last_user_id, last_reply_at = excluded.last_reply_at, read_at = max(read_at, excluded.read_at), joined = 1`,
        ).bind(pageId, parent.seq, parent.user_id, rootText, text.slice(0, 300), sender.id, row.created_at, sender.id, row.created_at, JSON.stringify(participants)),
      );
    }
    // 検索の索引（rowid を覚えておき、編集・削除のときはそれで直す）
    const inserted = await env.DB.prepare("INSERT INTO chat_fts (page_id, seq, body) VALUES (?, ?, ?)").bind(pageId, row.seq, text).run();
    this.store.exec("UPDATE messages SET fts_rid = ? WHERE seq = ?", inserted.meta.last_row_id, row.seq);
    await env.DB.batch(stmts);
    // 画面への知らせ: 全員のチャンネルは全員に、それ以外は参加者だけに（DM や非公開チャンネルのことを、ほかの人に知らせない）
    const event = { type: "chat" as const, pageId, seq: row.seq, userId: sender.id, parent: parent?.seq ?? null };
    if (parent) {
      // スレッドの返信は、参加している人と、お気に入りにした人へ
      await notifyUsers(env, [...new Set([...participants, ...followers])], event);
    } else if (info?.everyone && !info.dm && !(await isInsidePrivateChat(env, pageId))) {
      await notify(env, event);
    } else {
      const { results } = await env.DB.prepare("SELECT user_id FROM chat_members WHERE page_id = ?").bind(pageId).all<{ user_id: string }>();
      await notifyUsers(env, [...new Set([sender.id, ...results.map((r) => r.user_id), ...notified])], event);
    }
    await notifyUsers(env, notified, { type: "notifications" });
    // 通知（プッシュと、開いている画面）: メンション・DM・自分のスレッド（参加・お気に入り）への返信・「すべてのメッセージ」にしたチャンネル
    const reasons = new Map<string, NoticeReason>();
    for (const u of notified) reasons.set(u, targets.get(u) === "mention" ? "mention" : "reply");
    for (const f of followers) if (f !== sender.id && !reasons.has(f)) reasons.set(f, "reply");
    if (info?.dm) {
      const { results } = await env.DB.prepare("SELECT user_id FROM chat_members WHERE page_id = ?").bind(pageId).all<{ user_id: string }>();
      for (const m of results) if (m.user_id !== sender.id && !reasons.has(m.user_id)) reasons.set(m.user_id, "dm");
    } else if (!parent) {
      // 通知を「すべてのメッセージ」にした人へ（スレッドの返信は、ほかと同じく自分のスレッドだけ）
      const { results } = await env.DB.prepare("SELECT user_id FROM chat_members WHERE page_id = ? AND notify_all = 1").bind(pageId).all<{ user_id: string }>();
      for (const m of results) if (m.user_id !== sender.id && !reasons.has(m.user_id)) reasons.set(m.user_id, "all");
    }
    await deliverChatNotices(env, {
      pageId,
      channelName: info?.title ?? "",
      dm: !!info?.dm,
      senderName: sender.name,
      text,
      url: `/chat/${pageId}?m=${anchor}`,
      reasons,
    });
  }

  private async reindex(row: Row) {
    if (row.fts_rid == null) return;
    if (row.deleted_at) {
      await this.workspace.env.DB.prepare("DELETE FROM chat_fts WHERE rowid = ?").bind(row.fts_rid).run();
      return;
    }
    const names = await this.textNames([row.body]);
    await this.workspace.env.DB.prepare("UPDATE chat_fts SET body = ? WHERE rowid = ?").bind(names.text(row.body), row.fts_rid).run();
  }

  /** 読んだところを進め、そこまでのチャンネル直下のメンションの通知を既読にする（スレッドの中のものは、スレッドを読んだとき） */
  private async markRead(userId: string, seq: number) {
    const env = this.workspace.env;
    const [, marked] = await env.DB.batch([
      readStatement(env, userId, this.workspace.pageId, seq, this.topCount(seq)),
      env.DB.prepare(
        `UPDATE notifications SET read_at = ? WHERE user_id = ? AND page_id = ? AND read_at IS NULL AND kind IN ('mention', 'reply')
         AND (anchor IS NULL OR (instr(anchor, '/') = 0 AND CAST(anchor AS INTEGER) <= ?))`,
      ).bind(Date.now(), userId, this.workspace.pageId, seq),
    ]);
    if (marked.meta.changes) await notifyUsers(env, [userId], { type: "notifications", userId });
    await notifyUsers(env, [userId], { type: "chat-sync", pageId: this.workspace.pageId });
  }

  /** スレッドを読んだ: スレッドの一覧の未読と、その中のメンション・返信の通知を既読にする */
  private async markThreadRead(userId: string, root: number) {
    const env = this.workspace.env;
    const at = Date.now();
    const [thread, marked] = await env.DB.batch([
      env.DB.prepare("UPDATE chat_threads SET read_at = ? WHERE user_id = ? AND page_id = ? AND root_seq = ? AND read_at < last_reply_at").bind(at, userId, this.workspace.pageId, root),
      env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND page_id = ? AND read_at IS NULL AND kind IN ('mention', 'reply') AND anchor LIKE ?")
        .bind(at, userId, this.workspace.pageId, `${root}/%`),
    ]);
    if (marked.meta.changes) await notifyUsers(env, [userId], { type: "notifications", userId });
    if (thread.meta.changes || marked.meta.changes) await notifyUsers(env, [userId], { type: "chat-sync", pageId: this.workspace.pageId });
  }

  // ---- 権限の確かめ直し（DocRoom と同じ。lib/room.ts） ----
  private async scheduleRevalidate() {
    const cur = await this.ctx.storage.getAlarm();
    if (!cur) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  private async recheck(conn: Connection, shareOk: Map<string, Promise<boolean>>, reply: boolean) {
    const s = conn.state as ConnState | null;
    if (!s) return;
    const r = await recheckConnection(this.workspace.env, this.workspace.pageId, s, shareOk);
    if ("close" in r) {
      conn.setState(null);
      this.send(conn, { t: "access", access: "none", archived: false });
      return conn.close(...r.close);
    }
    const changed = r.access !== s.access;
    // 役割が変わっていたら覚え直す（ゲストになった人に、メンバーの操作を残さない）
    const user = s.user && r.role && r.role !== s.user.role ? { ...s.user, role: r.role } : s.user;
    if (changed || user !== s.user) conn.setState({ ...s, access: r.access, user });
    if (changed || reply) this.send(conn, { t: "access", access: r.access, archived: r.archived });
  }

  async onAlarm() {
    if (await this.recheckConnections()) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  /** Worker が参加者や非公開設定を変えた直後に呼ぶ。 */
  async recheckConnections(userId?: string) {
    let any = false;
    const shareOk = new Map<string, Promise<boolean>>();
    for (const conn of this.getConnections()) {
      const state = conn.state as ConnState | null;
      if (userId && state?.user?.id !== userId) continue;
      any = true;
      await this.recheck(conn, shareOk, false);
    }
    return any;
  }

  // ---- Worker からの内部 HTTP API ----
  async onRequest(req: Request): Promise<Response> {
    this.ensure();
    const url = new URL(req.url);
    if (url.pathname === "/knowledge" && req.method === "GET") {
      // ナレッジのまとめ用: after より後のメッセージを、スレッドごと（または日ごと）の束にして返す
      const after = Number(url.searchParams.get("after") ?? 0) || 0;
      const until = Number(url.searchParams.get("until") ?? Date.now());
      const mode = url.searchParams.get("mode") ?? "threads";
      const emoji = url.searchParams.get("emoji") ?? "📝";
      const tops = this.rows("SELECT * FROM messages WHERE parent_seq IS NULL AND seq > ? AND created_at <= ? ORDER BY seq LIMIT 300", after, until);
      const replies = (seq: number) => this.rows("SELECT * FROM messages WHERE parent_seq = ? AND deleted_at IS NULL ORDER BY seq LIMIT 300", seq);
      const flagged = new Set(
        (this.store.exec("SELECT DISTINCT seq FROM reactions WHERE emoji = ?", emoji).toArray() as { seq: number }[]).map((r) => r.seq),
      );
      const out = (rows: Row[]) => rows.filter((r) => !r.deleted_at).map((r) => ({ seq: r.seq, userId: r.user_id, body: r.body, at: r.created_at }));
      const units: { root: number; at: number; messages: ReturnType<typeof out> }[] = [];
      let loose: Row[] = [];
      const flush = () => {
        if (loose.length) units.push({ root: loose[0].seq, at: loose[0].created_at, messages: out(loose) });
        loose = [];
      };
      for (const r of tops) {
        if (r.deleted_at && !r.reply_count) continue;
        const thread = r.reply_count ? replies(r.seq) : [];
        const pick =
          mode === "all" ||
          (mode === "threads" && thread.length > 0) ||
          (mode === "flagged" && (flagged.has(r.seq) || thread.some((x) => flagged.has(x.seq))));
        if (!pick) continue;
        if (mode === "all" && !thread.length) {
          // スレッドの無いメッセージは、同じ日のもの 40 件ずつにまとめる
          if (loose.length && (new Date(loose[0].created_at).toDateString() !== new Date(r.created_at).toDateString() || loose.length >= 40)) flush();
          loose.push(r);
          continue;
        }
        flush();
        units.push({ root: r.seq, at: r.created_at, messages: out([r, ...thread]) });
      }
      flush();
      return Response.json({ units: units.filter((u) => u.messages.length), last: tops.at(-1)?.seq ?? after });
    }
    if (url.pathname === "/seed" && req.method === "POST") {
      // デモの見本: メッセージをまとめて入れる（parent は同じ配列の中の親の位置）。Worker の中からだけ呼ぶ
      const { messages } = await req.json<{ messages: { userId: string; body: string; parent?: number; at: number }[] }>();
      const seqs: number[] = [];
      for (const m of messages) {
        const parent = m.parent !== undefined ? seqs[m.parent] : null;
        const row = this.rows("INSERT INTO messages (id, parent_seq, user_id, body, files, created_at) VALUES (?, ?, ?, ?, '[]', ?) RETURNING *", newId(), parent ?? null, m.userId, m.body, m.at)[0];
        seqs.push(row.seq);
        if (parent != null) {
          const p = this.one(parent)!;
          const users = [m.userId, ...(JSON.parse(p.reply_users) as string[]).filter((u) => u !== m.userId)].slice(0, 3);
          this.store.exec("UPDATE messages SET reply_count = reply_count + 1, last_reply_at = ?, reply_users = ? WHERE seq = ?", m.at, JSON.stringify(users), parent);
        }
        const fts = await this.workspace.env.DB.prepare("INSERT INTO chat_fts (page_id, seq, body) VALUES (?, ?, ?)").bind(this.workspace.pageId, row.seq, m.body).run();
        this.store.exec("UPDATE messages SET fts_rid = ? WHERE seq = ?", fts.meta.last_row_id, row.seq);
      }
      const top = this.rows("SELECT seq, created_at FROM messages WHERE parent_seq IS NULL ORDER BY seq DESC LIMIT 1")[0];
      if (top) {
        await this.workspace.env.DB.prepare(
          "INSERT INTO chat_heads (page_id, last_seq, last_at, top_count) VALUES (?, ?, ?, ?) ON CONFLICT(page_id) DO UPDATE SET last_seq = excluded.last_seq, last_at = excluded.last_at, top_count = excluded.top_count",
        )
          .bind(this.workspace.pageId, top.seq, top.created_at, this.topCount())
          .run();
      }
      return Response.json({ seqs });
    }
    if (url.pathname === "/message" && req.method === "GET") {
      // 保存（あとで読む）用: メッセージ 1 件を読みやすい文字で
      const row = this.one(Number(url.searchParams.get("seq")));
      if (!row || row.deleted_at) return Response.json({ error: "not found" }, { status: 404 });
      const names = await this.textNames([row.body]);
      return Response.json({
        seq: row.seq,
        parent: row.parent_seq,
        userId: row.user_id,
        at: row.created_at,
        text: names.text(row.body) || fileNames(row),
        replyCount: row.reply_count,
        lastReplyAt: row.last_reply_at,
      });
    }
    if (url.pathname === "/kick" && req.method === "POST") {
      // この人たちの接続をすぐ切る（外部ゲストを外したときなど。Worker の中からだけ呼ぶ）
      const { userIds } = await req.json<{ userIds: string[] }>();
      const ids = new Set(userIds);
      for (const conn of this.getConnections()) {
        const s = conn.state as ConnState | null;
        if (s?.user && ids.has(s.user.id)) conn.close(4003, "forbidden");
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/purge" && req.method === "POST") {
      for (const conn of this.getConnections()) conn.close(4004, "deleted");
      await this.ctx.storage.deleteAll();
      this.ready = false;
      return Response.json({ ok: true });
    }
    if (url.pathname === "/mcp/text" && req.method === "GET") {
      // AI 連携の fetch 用: 新しいメッセージから（返信も含めて）読みやすい文字にする
      const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
      const rows = this.rows("SELECT * FROM messages WHERE deleted_at IS NULL ORDER BY seq DESC LIMIT 200 OFFSET ?", offset).reverse();
      const names = await this.textNames(rows.map((r) => r.body), rows.map((r) => r.user_id));
      const text = rows
        .map((r) => `[${new Date(r.created_at).toISOString().slice(0, 16).replace("T", " ")}] ${r.parent_seq ? "  ↳ " : ""}${names.users.get(r.user_id) ?? r.user_id}: ${names.text(r.body)}`)
        .join("\n");
      return Response.json({ text, nextOffset: rows.length === 200 ? offset + 200 : null });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }
}

/** 読んだところ（チャンネル直下のメッセージの数も。未読の件数に使う） */
function readStatement(env: Env, userId: string, pageId: string, seq: number, count: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO chat_reads (user_id, page_id, last_seq, read_count) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, page_id) DO UPDATE SET read_count = CASE WHEN excluded.last_seq >= last_seq THEN excluded.read_count ELSE read_count END, last_seq = max(last_seq, excluded.last_seq)`,
  ).bind(userId, pageId, seq, count);
}

/** 本文のないメッセージ（ファイルだけ）の、一覧・検索用の文字 */
function fileNames(row: Row): string {
  return (JSON.parse(row.files) as ChatFile[]).map((f) => f.name).join(", ");
}

/** 添付ファイル: Kumo にアップロードしたものだけ */
function cleanFiles(env: Env, v: unknown): ChatFile[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((f): f is ChatFile => !!f && typeof f === "object" && typeof (f as ChatFile).url === "string" && !!fileKey(env, (f as ChatFile).url))
    .slice(0, CHAT_MAX_FILES)
    .map((f) => ({
      url: f.url.slice(0, 500),
      name: String(f.name ?? "").slice(0, 200),
      size: Number(f.size) || 0,
      type: String(f.type ?? "").slice(0, 100),
    }));
}
