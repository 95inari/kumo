import { YServer } from "y-partyserver";
import type { Connection, ConnectionContext } from "partyserver";
import * as Y from "yjs";
import type { Env } from "../env";
import { H_ACCESS, H_SESSION, H_SHARE, H_USER } from "../env";
import type { Access, User } from "../../shared/types";
import { BOARD_ELEMENTS, BOARD_FILES, boardText, type BoardElement, type BoardFile } from "../../shared/board";
import { getPageAccess } from "../access";
import { isSessionStillValid } from "../auth";
import { canViewWithShareToken } from "../lib/share";
import { newId, now } from "../lib/util";
import { ftsUpsert } from "../lib/fts";
import { convertTldrawRecords } from "../lib/tldraw-convert";
import { withTrustedPresence, type PresenceUser } from "../lib/awareness";

interface ConnState {
  user: User | null; // 公開リンク経由なら null
  access: Access;
  sessionId: string | null;
  /** 公開リンク経由ならそのトークン */
  share: string | null;
}

const REVALIDATE_MS = 60 * 1000;
/** 更新日時は 1 分に 1 回まで書く（D1 の書き込みを抑える） */
const TOUCH_INTERVAL = 60 * 1000;
/**
 * ボードの中身は board_ydoc に分けて入れる（id = 1, 2, 3 … の順につなげる）。
 * Durable Object の SQLite は1行 2MB までなので、1行にまとめると大きいボードが保存できなくなる
 */
const CHUNK_BYTES = 1_000_000;
/** 消してからこの期間が過ぎた要素はデータから取り除く（消した要素も中身ごと残るので、放っておくと増え続ける） */
const PRUNE_DELETED_AFTER = 30 * 24 * 60 * 60 * 1000;
/**
 * 版の履歴。編集中は10分に1回まで自動で残し、開いた時点の状態も残す（中身が変わっていなければ残さない）。
 * 中身は消していない要素と使っている画像の JSON を gzip して、board_ydoc と同じく分けて入れる
 */
const SNAPSHOT_INTERVAL = 10 * 60 * 1000;
const MAX_AUTO_SNAPSHOTS = 50;
const MAX_NAMED_SNAPSHOTS = 50;
/** 公開リンクで見ている人のカーソルに出す名前 */
const GUEST: PresenceUser = { id: "guest", name: "ゲスト", color: "#888", avatarUrl: null };

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

function joinChunks(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** 文字列の簡単なハッシュ（検索インデックスを書き直すかどうかの判定用） */
function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + ":" + s.length;
}

/**
 * ボード（Excalidraw）の同期ルーム。ボード1枚 = 1 Durable Object。
 * ドキュメントと同じく Yjs で同期し、要素は elements（Y.Map）、画像は files（Y.Map、本体は R2）に入れる。
 */
export class BoardRoom extends YServer {
  static callbackOptions = { debounceWait: 2000, debounceMaxWait: 10000, timeout: 5000 };

  private tablesReady = false;
  private lastEditor: string | null = null;
  private lastTouch = 0;
  /** 前回の版から編集した人 */
  private editors = new Set<string>();

  private get e(): Env {
    return (this as unknown as { env: Env }).env;
  }
  private get store(): SqlStorage {
    return this.ctx.storage.sql;
  }

  private ensureTables() {
    if (this.tablesReady) return;
    this.store.exec(`CREATE TABLE IF NOT EXISTS board_ydoc (id INTEGER PRIMARY KEY, state BLOB NOT NULL, updated_at INTEGER NOT NULL)`);
    this.store.exec(`CREATE TABLE IF NOT EXISTS board_meta (key TEXT PRIMARY KEY, value TEXT)`);
    this.store.exec(`CREATE TABLE IF NOT EXISTS board_snapshots (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, name TEXT, by TEXT, size INTEGER, hash TEXT)`);
    this.store.exec(
      `CREATE TABLE IF NOT EXISTS board_snapshot_chunks (snapshot_id TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (snapshot_id, seq))`,
    );
    this.tablesReady = true;
  }
  private getMeta(key: string): string | null {
    const r = this.store.exec("SELECT value FROM board_meta WHERE key = ?", key).toArray()[0];
    return (r?.value as string) ?? null;
  }
  private setMeta(key: string, value: string) {
    this.store.exec("INSERT INTO board_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  async onLoad() {
    this.ensureTables();
    // 以前は id = 1 の1行だけだったので、そのまま読める
    const rows = this.store.exec("SELECT state FROM board_ydoc ORDER BY id").toArray();
    if (rows.length) {
      Y.applyUpdate(this.document, joinChunks(rows.map((r) => new Uint8Array(r.state as ArrayBuffer))));
      this.pruneDeleted();
    } else this.migrateFromTldraw();
    // 開いた時点の状態を版として残す（このあと誰かが大きく消しても、ここまでは戻せる）
    try {
      await this.snapshotIfChanged(true);
    } catch (e) {
      console.error("版の保存に失敗しました", e);
    }
  }

  /** 版の中身（消していない要素と、それが使っている画像） */
  private snapshotJson(): { json: string; count: number } {
    const elements: BoardElement[] = [];
    const fileIds = new Set<string>();
    this.document.getMap<BoardElement>(BOARD_ELEMENTS).forEach((el) => {
      if (!el || el.isDeleted) return;
      elements.push(el);
      if (typeof el.fileId === "string") fileIds.add(el.fileId);
    });
    const files: Record<string, BoardFile> = {};
    const yFiles = this.document.getMap<BoardFile>(BOARD_FILES);
    for (const id of fileIds) {
      const f = yFiles.get(id);
      if (f) files[id] = f;
    }
    return { json: JSON.stringify({ elements, files }), count: elements.length };
  }

  /** 前の自動保存から時間が経っていて、中身が変わっていれば版を残す（force: 時間の条件を見ない） */
  private async snapshotIfChanged(force = false) {
    this.ensureTables();
    const last = this.store.exec("SELECT created_at, hash FROM board_snapshots WHERE name IS NULL ORDER BY created_at DESC LIMIT 1").toArray()[0];
    if (!force && last && now() - (last.created_at as number) < SNAPSHOT_INTERVAL) return;
    const { json, count } = this.snapshotJson();
    if (last ? last.hash === hash(json) : count === 0) return;
    await this.insertSnapshot(json, null, [...this.editors]);
    this.editors.clear();
  }

  private async insertSnapshot(json: string, name: string | null, by: string[]): Promise<string> {
    const id = newId();
    const data = await gzip(json);
    this.ctx.storage.transactionSync(() => {
      this.store.exec(
        "INSERT INTO board_snapshots (id, created_at, name, by, size, hash) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        now(),
        name,
        JSON.stringify(by),
        json.length,
        hash(json),
      );
      for (let at = 0, seq = 0; at < data.byteLength; at += CHUNK_BYTES, seq++) {
        this.store.exec("INSERT INTO board_snapshot_chunks (snapshot_id, seq, data) VALUES (?, ?, ?)", id, seq, data.slice(at, at + CHUNK_BYTES));
      }
      // 古い版を消す（自動と名前付きは別々に数える）
      const old = [
        ...this.store.exec("SELECT id FROM board_snapshots WHERE name IS NULL ORDER BY created_at DESC LIMIT -1 OFFSET ?", MAX_AUTO_SNAPSHOTS).toArray(),
        ...this.store.exec("SELECT id FROM board_snapshots WHERE name IS NOT NULL ORDER BY created_at DESC LIMIT -1 OFFSET ?", MAX_NAMED_SNAPSHOTS).toArray(),
      ].map((r) => r.id as string);
      for (const oldId of old) {
        this.store.exec("DELETE FROM board_snapshot_chunks WHERE snapshot_id = ?", oldId);
        this.store.exec("DELETE FROM board_snapshots WHERE id = ?", oldId);
      }
    });
    return id;
  }

  /** 消してから日数が経った要素を取り除く（誰もつないでいない読み込み直後に行う） */
  private pruneDeleted() {
    const elements = this.document.getMap<BoardElement>(BOARD_ELEMENTS);
    const before = Date.now() - PRUNE_DELETED_AFTER;
    const old: string[] = [];
    elements.forEach((el, id) => {
      if (el?.isDeleted && typeof el.updated === "number" && el.updated < before) old.push(id);
    });
    if (!old.length) return;
    this.document.transact(() => {
      for (const id of old) elements.delete(id);
    });
    this.persist();
  }

  /** 以前の tldraw のボードのデータが残っていれば、一度だけ Excalidraw の要素に変換する（元のデータは消さない） */
  private migrateFromTldraw() {
    if (this.getMeta("migrated") !== null) return;
    const tables = this.store
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('objects', 'documents')")
      .toArray()
      .map((r) => String(r.name));
    let converted = 0;
    if (tables.length) {
      const dec = new TextDecoder();
      const byId = new Map<string, Record<string, unknown>>();
      // objects（新しい形式）を優先
      for (const table of [...tables].sort((a) => (a === "objects" ? 1 : -1))) {
        for (const r of this.store.exec(`SELECT state FROM ${table}`).toArray()) {
          try {
            const raw = r.state;
            const rec = JSON.parse(typeof raw === "string" ? raw : dec.decode(new Uint8Array(raw as ArrayBuffer))) as Record<string, unknown>;
            if (rec && typeof rec.id === "string") byId.set(rec.id, rec);
          } catch {
            /* 壊れたレコードは飛ばす */
          }
        }
      }
      const { elements, files } = convertTldrawRecords([...byId.values()] as never);
      if (elements.length) {
        this.document.transact(() => {
          const ye = this.document.getMap<BoardElement>(BOARD_ELEMENTS);
          for (const el of elements) ye.set(el.id, el);
          const yf = this.document.getMap<BoardFile>(BOARD_FILES);
          for (const f of files) yf.set(f.id, f);
        });
        this.persist();
        converted = elements.length;
      }
    }
    this.setMeta("migrated", String(converted));
  }

  private persist() {
    this.ensureTables();
    const state = Y.encodeStateAsUpdate(this.document);
    const t = now();
    // 途中で失敗しても前の内容が残るように、入れ替えは1つのトランザクションで行う
    this.ctx.storage.transactionSync(() => {
      this.store.exec("DELETE FROM board_ydoc");
      for (let at = 0, id = 1; at < state.byteLength; at += CHUNK_BYTES, id++) {
        this.store.exec("INSERT INTO board_ydoc (id, state, updated_at) VALUES (?, ?, ?)", id, state.slice(at, at + CHUNK_BYTES), t);
      }
    });
  }

  async onSave() {
    this.persist();
    try {
      await this.snapshotIfChanged();
    } catch (e) {
      console.error("版の保存に失敗しました", e);
    }
    await this.writeIndex();
  }

  /** ボード上の文字を検索インデックスに入れ、編集した人・日時を記録する */
  private async writeIndex() {
    const env = this.e;
    const pageId = this.name;
    const text = boardText(this.document.getMap<BoardElement>(BOARD_ELEMENTS).values()).slice(0, 200_000);
    const h = hash(text);
    const textChanged = h !== this.getMeta("indexed");
    const touch = !!this.lastEditor && Date.now() - this.lastTouch > TOUCH_INTERVAL;
    if (!textChanged && !touch) return;
    const page = await env.DB.prepare("SELECT title FROM pages WHERE id = ?").bind(pageId).first<{ title: string }>();
    if (!page) return;
    const stmts: D1PreparedStatement[] = [];
    if (textChanged) stmts.push(...ftsUpsert(env, pageId, page.title, text));
    if (touch) {
      stmts.push(env.DB.prepare("UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?").bind(now(), this.lastEditor, pageId));
      this.lastTouch = Date.now();
      this.lastEditor = null;
    }
    await env.DB.batch(stmts);
    if (textChanged) this.setMeta("indexed", h);
  }

  // ---- 接続管理（ドキュメントと同じ） ----
  onConnect(conn: Connection, ctx: ConnectionContext) {
    const h = ctx.request.headers;
    const userRaw = h.get(H_USER);
    const state: ConnState = {
      user: userRaw ? (JSON.parse(userRaw) as User) : null,
      access: (h.get(H_ACCESS) as Access) ?? "view",
      sessionId: h.get(H_SESSION),
      share: h.get(H_SHARE) || null,
    };
    conn.setState(state);
    void this.scheduleRevalidate();
    return super.onConnect(conn, ctx);
  }

  isReadOnly(conn: Connection): boolean {
    const s = conn.state as ConnState | null;
    return !s || (s.access !== "edit" && s.access !== "full");
  }

  handleMessage(conn: Connection, message: string | ArrayBuffer | ArrayBufferView) {
    if (typeof message === "string") return super.handleMessage(conn, message as never);
    const s = conn.state as ConnState | null;
    const u8 = message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    // カーソル・選択の共有（awareness）は、名前・アイコンをサーバーが知っている本人の情報に差し替える
    const user: PresenceUser = s?.user ? { id: s.user.id, name: s.user.name, color: s.user.color, avatarUrl: s.user.avatarUrl ?? null } : GUEST;
    const msg = withTrustedPresence(u8, user);
    if (!msg) return;
    // 0 = sync, 2 = update のときだけ「編集した」とみなす（カーソル移動などの awareness は除外）
    if (s?.user && !this.isReadOnly(conn) && msg[0] === 0 && msg[1] === 2) {
      this.lastEditor = s.user.id;
      this.editors.add(s.user.id);
    }
    return super.handleMessage(conn, msg as never);
  }

  private async scheduleRevalidate() {
    const cur = await this.ctx.storage.getAlarm();
    if (!cur) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  /** 定期的にセッション・権限を確認し、無効になった接続を切る */
  async onAlarm() {
    let any = false;
    const shareOk = new Map<string, Promise<boolean>>();
    for (const conn of this.getConnections()) {
      any = true;
      const s = conn.state as ConnState | null;
      if (!s) continue;
      if (!s.user) {
        // 公開リンク: 公開が止められていたら切る（同じリンクで見ている人の分はまとめて1回だけ調べる）
        if (!s.share) continue;
        if (!shareOk.has(s.share)) shareOk.set(s.share, canViewWithShareToken(this.e, s.share, this.name));
        if (!(await shareOk.get(s.share))) conn.close(4003, "share revoked");
        continue;
      }
      if (!s.sessionId) continue;
      const ok = await isSessionStillValid(this.e, s.sessionId);
      if (!ok) {
        conn.close(4001, "session revoked");
        continue;
      }
      const { access, archived } = await getPageAccess(this.e, s.user, this.name);
      // ゴミ箱のページは閲覧のみ（接続したときと同じ扱い）
      const next: Access = archived && access !== "none" ? "view" : access;
      if (next === "none") conn.close(4003, "forbidden");
      else if (next !== s.access) {
        conn.setState({ ...s, access: next });
        // 画面にも伝える（伝えないと、編集できなくなった人の画面で編集できてしまい、その変更は保存されずに消える）
        this.sendCustomMessage(conn, JSON.stringify({ kind: "access", access: next }));
      }
    }
    if (any) await this.ctx.storage.setAlarm(Date.now() + REVALIDATE_MS);
  }

  // ---- Worker からの内部 HTTP API ----
  async onRequest(req: Request): Promise<Response> {
    this.ensureTables();
    const url = new URL(req.url);
    const path = url.pathname;
    // ---- 版の履歴（/api/pages/:id/versions から中継。戻すのは画面側で行い、元に戻すで取り消せるようにする） ----
    if (path === "/versions" && req.method === "GET") {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 100);
      const before = Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER;
      const rows = this.store
        .exec("SELECT id, created_at, name, by FROM board_snapshots WHERE created_at < ? ORDER BY created_at DESC LIMIT ?", before, limit + 1)
        .toArray();
      const more = rows.length > limit;
      const page = rows.slice(0, limit).map((r) => ({
        id: r.id as string,
        createdAt: r.created_at as number,
        name: (r.name as string | null) ?? undefined,
        by: JSON.parse((r.by as string) ?? "[]") as string[],
      }));
      return Response.json({ snapshots: page, nextCursor: more ? String(page[page.length - 1].createdAt) : undefined });
    }
    if (path === "/versions" && req.method === "POST") {
      // 名前付きの版（戻す前の「復元前の自動保存」など）。中身はいまの状態
      const raw = req.headers.get(H_USER);
      const actor = raw ? (JSON.parse(raw) as User) : null;
      const name = (url.searchParams.get("name") ?? "").slice(0, 100) || "名前なし";
      const id = await this.insertSnapshot(this.snapshotJson().json, name, actor ? [actor.id] : []);
      return Response.json({ id });
    }
    const m = path.match(/^\/versions\/([A-Za-z0-9]+)$/);
    if (m && req.method === "GET") {
      const chunks = this.store.exec("SELECT data FROM board_snapshot_chunks WHERE snapshot_id = ? ORDER BY seq", m[1]).toArray();
      if (!chunks.length) return Response.json({ error: "not found" }, { status: 404 });
      const json = await gunzip(joinChunks(chunks.map((r) => new Uint8Array(r.data as ArrayBuffer))));
      return new Response(json, { headers: { "content-type": "application/json" } });
    }
    if (path === "/state" && req.method === "GET") {
      return new Response(Y.encodeStateAsUpdate(this.document), { headers: { "content-type": "application/octet-stream" } });
    }
    if (path === "/init" && req.method === "POST") {
      // 複製・テンプレート: 空のボードにだけ、別のボードの要素をコピー（履歴は引き継がない）
      const elements = this.document.getMap<BoardElement>(BOARD_ELEMENTS);
      if (elements.size === 0) {
        const src = new Y.Doc();
        Y.applyUpdate(src, new Uint8Array(await req.arrayBuffer()));
        this.document.transact(() => {
          src.getMap<BoardElement>(BOARD_ELEMENTS).forEach((el, id) => {
            if (!el.isDeleted) elements.set(id, el);
          });
          const files = this.document.getMap<BoardFile>(BOARD_FILES);
          src.getMap<BoardFile>(BOARD_FILES).forEach((f, id) => files.set(id, f));
        });
        this.setMeta("migrated", "0");
        await this.onSave();
      }
      return Response.json({ ok: true });
    }
    if (path === "/purge" && req.method === "POST") {
      for (const conn of this.getConnections()) conn.close(4004, "deleted");
      await this.ctx.storage.deleteAll();
      this.tablesReady = false;
      return Response.json({ ok: true });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }
}
