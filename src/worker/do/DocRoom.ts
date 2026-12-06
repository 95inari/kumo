import { roomWorkspace } from "../lib/workspaces";
import { YServer } from "y-partyserver";
import type { Connection, ConnectionContext } from "partyserver";
import * as Y from "yjs";
import type { Env } from "../env";
import { H_USER } from "../env";
import type { User } from "../../shared/types";
import { indexDoc, restoreFragment, copyFragmentInto } from "../lib/yjs-index";
import { appendBlocks, noteBlocks, removeBlocks, replaceUniqueText, type NoteEdit } from "../lib/doc-builder";
import { newId, now } from "../lib/util";
import { ftsUpsert } from "../lib/fts";
import { notify } from "../hub";
import { accessMessage, canWrite, connStateFrom, isRecheckRequest, recheckConnection, type ConnState } from "../lib/room";
import { requestLocale, translator } from "../i18n";

const SNAPSHOT_INTERVAL = 10 * 60 * 1000;
const MAX_SNAPSHOTS = 200;
const REVALIDATE_MS = 60 * 1000;

export class DocRoom extends YServer {
  static callbackOptions = { debounceWait: 1500, debounceMaxWait: 8000, timeout: 5000 };

  private tablesReady = false;
  private editors = new Set<string>();
  private lastEditor: string | null = null;
  /** 「確かめ直して」を最後に受けた時刻（連打を間引く） */
  private rechecked = new WeakMap<Connection, number>();

  private team?: ReturnType<typeof roomWorkspace>;
  private get workspace() {
    return this.team ??= roomWorkspace((this as unknown as { env: Env }).env, this.name);
  }
  private get e(): Env {
    return this.workspace.env;
  }
  private get store(): SqlStorage {
    return this.ctx.storage.sql;
  }

  private ensureTables() {
    if (this.tablesReady) return;
    this.store.exec(`CREATE TABLE IF NOT EXISTS ydoc (id INTEGER PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL)`);
    this.store.exec(
      `CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, name TEXT, by TEXT, restored_from TEXT, size INTEGER, state BLOB NOT NULL)`,
    );
    this.store.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`);
    this.tablesReady = true;
  }

  private getMeta(key: string): string | null {
    const r = this.store.exec("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return (r?.value as string) ?? null;
  }
  private setMeta(key: string, value: string) {
    this.store.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  async onLoad() {
    this.ensureTables();
    const row = this.store.exec("SELECT state FROM ydoc WHERE id = 1").toArray()[0];
    if (row?.state) Y.applyUpdate(this.document, new Uint8Array(row.state as ArrayBuffer));
  }

  async onSave() {
    this.persistDocument();
    await this.writeIndex();
  }

  private persistDocument() {
    this.ensureTables();
    const state = Y.encodeStateAsUpdate(this.document);
    this.store.exec(
      "INSERT INTO ydoc (id, state, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
      state,
      now(),
    );
    this.maybeAutoSnapshot(state);
  }

  private maybeAutoSnapshot(state: Uint8Array) {
    const last = this.store.exec("SELECT created_at, size FROM snapshots WHERE name IS NULL ORDER BY created_at DESC LIMIT 1").toArray()[0];
    const t = now();
    if (last && t - (last.created_at as number) < SNAPSHOT_INTERVAL) return;
    if (last && (last.size as number) === state.byteLength) return;
    this.insertSnapshot(state, null, [...this.editors]);
    this.editors.clear();
  }

  private insertSnapshot(state: Uint8Array, name: string | null, by: string[], restoredFrom: string | null = null) {
    const id = newId();
    this.store.exec(
      "INSERT INTO snapshots (id, created_at, name, by, restored_from, size, state) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      now(),
      name,
      JSON.stringify(by),
      restoredFrom,
      state.byteLength,
      state,
    );
    // 古い自動スナップショットを削除（名前付きは残す）
    this.store.exec(
      `DELETE FROM snapshots WHERE name IS NULL AND id NOT IN (SELECT id FROM snapshots WHERE name IS NULL ORDER BY created_at DESC LIMIT ?)`,
      MAX_SNAPSHOTS,
    );
    return id;
  }

  /** D1 の検索インデックス・リンク・メンション通知を更新 */
  private async writeIndex() {
    const pageId = this.workspace.pageId;
    const env = this.e;
    const idx = indexDoc(this.document);
    const page = await env.DB.prepare("SELECT title, created_by FROM pages WHERE id = ?").bind(pageId).first<{ title: string; created_by: string | null }>();
    if (!page) return;
    const stmts = [
      ...ftsUpsert(env, pageId, page.title, idx.text),
      env.DB.prepare("DELETE FROM page_links WHERE source_id = ?").bind(pageId),
      ...idx.pageLinks.map((t) => env.DB.prepare("INSERT OR IGNORE INTO page_links (source_id, target_id) VALUES (?, ?)").bind(pageId, t)),
    ];
    if (this.lastEditor) {
      stmts.push(env.DB.prepare("UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?").bind(now(), this.lastEditor, pageId));
    }
    // 文字数（空白・改行を除く）
    const chars = idx.charCount;
    stmts.push(env.DB.prepare("UPDATE pages SET char_count = ? WHERE id = ? AND char_count <> ?").bind(chars, pageId, chars));
    // 新しく追加された @メンションに通知
    const prev = new Set<string>(JSON.parse(this.getMeta("mentions") ?? "[]"));
    const added = idx.userMentions.filter((u) => !prev.has(u) && u !== this.lastEditor);
    for (const userId of added) {
      stmts.push(
        env.DB.prepare(
          "INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, ?, ?, 'mention', '', ?)",
        ).bind(newId(), userId, this.lastEditor, pageId, now()),
      );
    }
    this.setMeta("mentions", JSON.stringify(idx.userMentions));

    // 新しいコメント → ページ作成者とスレッドの参加者に通知
    const commentTargets = new Set<string>();
    for (const c of await this.collectNewComments()) {
      const recipients = new Set<string>(c.participants);
      if (page.created_by) recipients.add(page.created_by);
      recipients.delete(c.userId);
      for (const userId of recipients) {
        commentTargets.add(userId);
        stmts.push(
          env.DB.prepare(
            "INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, ?, ?, 'comment', ?, ?)",
          ).bind(newId(), userId, c.userId, pageId, c.text.slice(0, 200), now()),
        );
      }
    }

    await env.DB.batch(stmts);
    for (const userId of new Set([...added, ...commentTargets])) await notify(env, { type: "notifications", userId });
  }

  /** 前回の保存以降に追加されたコメント（BlockNote の YjsThreadStore 形式）を返す */
  private async collectNewComments(): Promise<{ userId: string; participants: string[]; text: string }[]> {
    const raw = this.getMeta("comments");
    const seen = new Set<string>(raw ? JSON.parse(raw) : []);
    const all: string[] = [];
    const out: { userId: string; participants: string[]; text: string }[] = [];
    const textOf = (v: unknown): string => {
      if (typeof v === "string") return "";
      if (Array.isArray(v)) return v.map(textOf).join("");
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        return (typeof o.text === "string" ? o.text : "") + Object.values(o).filter((x) => typeof x === "object").map(textOf).join("");
      }
      return "";
    };
    this.document.getMap("threads").forEach((thread) => {
      if (!(thread instanceof Y.Map)) return;
      const comments = thread.get("comments");
      if (!(comments instanceof Y.Array)) return;
      const participants: string[] = [];
      comments.forEach((c) => {
        if (!(c instanceof Y.Map)) return;
        const id = String(c.get("id"));
        const userId = String(c.get("userId"));
        all.push(id);
        if (raw !== null && !seen.has(id) && !c.get("deletedAt")) out.push({ userId, participants: [...participants], text: textOf(c.get("body")) });
        if (!participants.includes(userId)) participants.push(userId);
      });
    });
    this.setMeta("comments", JSON.stringify(all));
    return out;
  }

  // ---- 接続管理（ボードと同じ。lib/room.ts） ----
  onConnect(conn: Connection, ctx: ConnectionContext) {
    const state = connStateFrom(ctx.request.headers);
    conn.setState(state);
    void this.scheduleRevalidate();
    super.onConnect(conn, ctx);
    // 画面に、この接続で編集できるかを伝える（画面はこれに合わせる）
    this.sendCustomMessage(conn, accessMessage("access-now", state.access));
  }

  isReadOnly(conn: Connection): boolean {
    return !canWrite(conn.state as ConnState | null);
  }

  handleMessage(conn: Connection, message: string | ArrayBuffer | ArrayBufferView) {
    const s = conn.state as ConnState | null;
    if (s?.user && typeof message !== "string" && !this.isReadOnly(conn)) {
      // 0 = sync, 2 = update のときだけ「編集した」とみなす（カーソル移動などの awareness は除外）
      const u8 = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
      if (u8[0] === 0 && u8[1] === 2) {
        this.lastEditor = s.user.id;
        this.editors.add(s.user.id);
      }
    }
    return super.handleMessage(conn, message as never);
  }

  /** 画面から「確かめ直して」（ページの権限が変わったと分かったとき）。すぐに確かめて返事をする */
  onCustomMessage(conn: Connection, message: string) {
    if (!isRecheckRequest(message)) return;
    const t = Date.now();
    if (t - (this.rechecked.get(conn) ?? 0) < 1000) return;
    this.rechecked.set(conn, t);
    void this.recheck(conn, new Map(), true).catch((e) => console.error("Failed to recheck access", e));
  }

  private async scheduleRevalidate() {
    const cur = await this.ctx.storage.getAlarm();
    if (!cur) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  /** 接続のセッション・権限を確かめ直す。無効なら切り、変わっていれば画面にも伝える（reply: 変わっていなくても返事をする） */
  private async recheck(conn: Connection, shareOk: Map<string, Promise<boolean>>, reply: boolean) {
    const s = conn.state as ConnState | null;
    if (!s) return;
    const r = await recheckConnection(this.e, this.workspace.pageId, s, shareOk);
    if ("close" in r) return conn.close(...r.close);
    const changed = r.access !== s.access;
    if (changed) conn.setState({ ...s, access: r.access });
    // 伝えないと、編集できなくなった人の画面で編集できてしまい、その変更は保存されずに消える
    if (changed || reply) this.sendCustomMessage(conn, accessMessage(changed ? "access" : "access-now", r.access, r.archived));
  }

  /** 定期的にセッション・権限を確かめ、無効になった接続を切る（ゴミ箱に入ったページは閲覧のみにする） */
  async onAlarm() {
    let any = false;
    const shareOk = new Map<string, Promise<boolean>>();
    for (const conn of this.getConnections()) {
      any = true;
      await this.recheck(conn, shareOk, false);
    }
    if (any) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  // ---- Worker からの内部 HTTP API ----
  async onRequest(req: Request): Promise<Response> {
    this.ensureTables();
    const url = new URL(req.url);
    const path = url.pathname;
    const actor = req.headers.get(H_USER) ? (JSON.parse(req.headers.get(H_USER)!) as User) : null;

    if (path === "/mcp/text" && req.method === "GET") {
      const text = indexDoc(this.document, "read").text;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const end = offset + 16_000;
      return Response.json({ text: text.slice(offset, end), nextOffset: end < text.length ? end : null });
    }
    if (path === "/mcp/edit" && req.method === "POST" && actor) {
      const edit = await req.json<NoteEdit>();
      const key = `mcp:${actor.id}:${edit.requestId}`;
      const done: unknown = JSON.parse(this.getMeta(key) ?? "null");
      let blockIds: string[] = Array.isArray(done) ? done : [];
      if (!this.getMeta(key)) {
        const applied = this.ctx.storage.transactionSync(() => {
          if (edit.kind === "append") blockIds = appendBlocks(this.document, noteBlocks(edit.content));
          else if (edit.kind === "blocks") blockIds = appendBlocks(this.document, edit.blocks);
          else if (edit.kind === "remove") removeBlocks(this.document, edit.ids);
          else if (!replaceUniqueText(this.document, edit.before, edit.after)) return false;
          this.lastEditor = actor.id;
          this.editors.add(actor.id);
          this.persistDocument();
          // 同じ requestId でやり直されたときに、同じ ID を返せるように残す
          this.setMeta(key, JSON.stringify(blockIds));
          return true;
        });
        if (!applied) return new Response("The passage is missing or occurs more than once. Fetch the page and choose a unique passage within one block.", { status: 409 });
      }
      if ((edit.kind === "append" || edit.kind === "blocks") && edit.initial) {
        // 新規ページの D1 行と検索インデックスは呼び出し側が同時に作る。
        const { text, charCount } = indexDoc(this.document);
        return Response.json({ text, charCount, blockIds });
      }
      await this.writeIndex();
      return Response.json({ ok: true, blockIds });
    }
    if (path === "/state" && req.method === "GET") {
      return new Response(Y.encodeStateAsUpdate(this.document), { headers: { "content-type": "application/octet-stream" } });
    }
    if (path === "/init" && req.method === "POST") {
      // 複製・テンプレート: 空のドキュメントにだけ本文をコピー
      const body = new Uint8Array(await req.arrayBuffer());
      if (this.document.getXmlFragment("document-store").length === 0) copyFragmentInto(this.document, body);
      await this.onSave();
      return Response.json({ ok: true });
    }
    if (path === "/purge" && req.method === "POST") {
      for (const conn of this.getConnections()) conn.close(4004, "deleted");
      await this.ctx.storage.deleteAll();
      this.tablesReady = false;
      return Response.json({ ok: true });
    }
    if (path === "/versions" && req.method === "GET") {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 100);
      const before = Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
      const rows = this.store
        .exec(
          "SELECT id, created_at, name, by, restored_from FROM snapshots WHERE created_at < ? ORDER BY created_at DESC LIMIT ?",
          before,
          limit + 1,
        )
        .toArray();
      const more = rows.length > limit;
      const page = rows.slice(0, limit).map((r) => ({
        id: r.id as string,
        createdAt: r.created_at as number,
        name: (r.name as string) ?? undefined,
        by: JSON.parse((r.by as string) ?? "[]"),
        restoredFrom: r.restored_from ? { id: r.restored_from as string, createdAt: 0 } : undefined,
      }));
      return Response.json({ snapshots: page, nextCursor: more ? String(page[page.length - 1].createdAt) : undefined });
    }
    if (path === "/versions" && req.method === "POST") {
      // 名前付きバージョンを作成（本文はクライアントから、無ければ現在の状態）
      const name = url.searchParams.get("name");
      const buf = new Uint8Array(await req.arrayBuffer());
      const state = buf.byteLength ? buf : Y.encodeStateAsUpdate(this.document);
      const id = this.insertSnapshot(state, name ?? "", actor ? [actor.id] : []);
      return Response.json({ id, createdAt: now(), name: name ?? "", by: actor ? [actor.id] : [] });
    }
    const m = path.match(/^\/versions\/([^/]+)(\/restore)?$/);
    if (m) {
      const id = m[1];
      const row = this.store.exec("SELECT * FROM snapshots WHERE id = ?", id).toArray()[0];
      if (!row) return Response.json({ error: "not found" }, { status: 404 });
      if (m[2] && req.method === "POST") {
        // 復元前の状態も残しておく（名前は戻した人の言語で。言語は Worker が中継のヘッダーで渡す）
        const t = translator(requestLocale(req));
        this.insertSnapshot(Y.encodeStateAsUpdate(this.document), t("復元前の自動保存"), actor ? [actor.id] : []);
        restoreFragment(this.document, new Uint8Array(row.state as ArrayBuffer));
        this.insertSnapshot(Y.encodeStateAsUpdate(this.document), null, actor ? [actor.id] : [], id);
        this.lastEditor = actor?.id ?? this.lastEditor;
        await this.onSave();
        return Response.json({ ok: true });
      }
      if (req.method === "GET") {
        return new Response(row.state as ArrayBuffer, { headers: { "content-type": "application/octet-stream" } });
      }
      if (req.method === "PATCH") {
        const { name } = (await req.json()) as { name?: string };
        this.store.exec("UPDATE snapshots SET name = ? WHERE id = ?", name ?? null, id);
        return Response.json({ ok: true });
      }
      if (req.method === "DELETE") {
        this.store.exec("DELETE FROM snapshots WHERE id = ?", id);
        return Response.json({ ok: true });
      }
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }
}
