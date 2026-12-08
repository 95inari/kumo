import { roomName } from "../lib/workspaces";
import { Hono } from "hono";
import { getServerByName } from "partyserver";
import type { AppEnv, Env } from "../env";
import { H_USER } from "../env";
import type { Access, PageType, User, SearchResult, Notification } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { guestPeers } from "../guests";
import { getAccessMap, getPageAccess, isInsidePrivateChat } from "../access";
import { notify } from "../hub";
import { headerJson, newId, normEmail, now, parseJson, randomToken } from "../lib/util";
import { ftsDelete, ftsSetTitle } from "../lib/fts";
import {
  copyContent,
  copyDatabaseSchema,
  docStub,
  boardStub,
  getPageRow,
  insertPage,
  remapProperties,
  sortKeyFor,
  subtreeIds,
  toPage,
  toSummary,
  type PageRow,
} from "../lib/pages";
import { initDatabase } from "../lib/database";
import { LOCALE_HEADER, type Translate } from "../i18n";
import { toUser, type UserRow } from "../auth";
import { isLocale } from "../../shared/i18n";
import { isTimeZone } from "../lib/time";

export const pageRoutes = new Hono<AppEnv>();

const PAGE_TYPES: PageType[] = ["doc", "board", "database", "chat"];

async function requirePage(env: Env, user: User, id: string, min: Access) {
  const row = await getPageRow(env, id);
  if (!row) return { error: "not_found" as const };
  const { access, exists } = await getPageAccess(env, user, id);
  if (!exists) return { error: "not_found" as const };
  if (!atLeast(access, min)) return { error: "forbidden" as const, access };
  return { row, access };
}

// ---------- ユーザー ----------
pageRoutes.get("/me", (c) => c.json(c.get("user")));

// 画面の言語とタイムゾーンを保存する（ブラウザが開いたときと、言語を変えたときに送る）
pageRoutes.patch("/me", async (c) => {
  const body = await c.req.json<{ locale?: unknown; timezone?: unknown }>().catch(() => ({}) as { locale?: unknown; timezone?: unknown });
  const user = c.get("user");
  const locale = isLocale(body.locale) ? body.locale : undefined;
  const timezone = isTimeZone(body.timezone) ? body.timezone : undefined;
  if (locale === undefined && timezone === undefined) return c.json({ error: "nothing to update" }, 400);
  await c.env.DB.prepare("UPDATE users SET locale = COALESCE(?, locale), timezone = COALESCE(?, timezone) WHERE id = ?")
    .bind(locale ?? null, timezone ?? null, user.id)
    .run();
  return c.json({ ...user, locale: locale ?? user.locale ?? null, timezone: timezone ?? user.timezone ?? null });
});

pageRoutes.get("/users", async (c) => {
  const user = c.get("user");
  if (user.role === "guest") {
    // 外部ゲストには、同じチャンネルの人の名前とアイコンだけ（ほかの人のメールアドレスは渡さない）
    const peers = await guestPeers(c.env, user.id);
    const { results } = await c.env.DB.prepare("SELECT * FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?)) ORDER BY name")
      .bind(JSON.stringify(peers))
      .all<UserRow>();
    return c.json(results.map((r) => ({ ...toUser(r), email: r.id === user.id ? r.email : "" })));
  }
  const { results } = await c.env.DB.prepare("SELECT * FROM users WHERE disabled = 0 ORDER BY name").all<UserRow>();
  return c.json(results.map(toUser));
});

// ---------- ページ一覧（サイドバー） ----------
pageRoutes.get("/pages", async (c) => {
  const user = c.get("user");
  const [{ results }, access, favs] = await Promise.all([
    // ダイレクトメッセージはページの一覧には出さない（チャットの画面だけ）
    c.env.DB.prepare("SELECT * FROM pages WHERE archived_at IS NULL AND database_id IS NULL AND dm = 0 ORDER BY sort_key").all<PageRow>(),
    getAccessMap(c.env, user),
    c.env.DB.prepare("SELECT page_id FROM favorites WHERE user_id = ? ORDER BY sort_key").bind(user.id).all<{ page_id: string }>(),
  ]);
  const pages = results.filter((r) => (access.get(r.id) ?? "none") !== "none").map((r) => toSummary(r, access.get(r.id)!));
  const visible = new Set(pages.map((p) => p.id));
  return c.json({ pages, favorites: favs.results.map((f) => f.page_id).filter((id) => visible.has(id)) });
});

pageRoutes.get("/recents", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT p.* FROM recents r JOIN pages p ON p.id = r.page_id WHERE r.user_id = ? AND p.archived_at IS NULL AND p.dm = 0 ORDER BY r.visited_at DESC LIMIT 20`,
  )
    .bind(user.id)
    .all<PageRow>();
  const access = await getAccessMap(c.env, user);
  return c.json(results.filter((r) => (access.get(r.id) ?? "none") !== "none").map((r) => toSummary(r, access.get(r.id)!)));
});

pageRoutes.get("/templates", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare("SELECT * FROM pages WHERE is_template = 1 AND archived_at IS NULL ORDER BY title").all<PageRow>();
  const access = await getAccessMap(c.env, user);
  return c.json(results.filter((r) => (access.get(r.id) ?? "none") !== "none").map((r) => toSummary(r, access.get(r.id)!)));
});

// ---------- 1ページ ----------
pageRoutes.get("/pages/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "view");
  if ("error" in r) return c.json({ error: r.error }, r.error === "not_found" ? 404 : 403);
  // 祖先（パンくず）
  const { results: chain } = await c.env.DB.prepare(
    `WITH RECURSIVE chain(id, parent_id, title, icon, type, depth) AS (
       SELECT id, parent_id, title, icon, type, 0 FROM pages WHERE id = ?
       UNION ALL SELECT p.id, p.parent_id, p.title, p.icon, p.type, c.depth + 1 FROM pages p JOIN chain c ON p.id = c.parent_id WHERE c.depth < 64
     ) SELECT id, title, icon, type FROM chain WHERE depth > 0 ORDER BY depth DESC`,
  )
    .bind(id)
    .all<{ id: string; title: string; icon: string | null; type: PageType }>();
  const fav = await c.env.DB.prepare("SELECT 1 FROM favorites WHERE user_id = ? AND page_id = ?").bind(user.id, id).first();
  c.executionCtx.waitUntil(
    c.env.DB.prepare(
      "INSERT INTO recents (user_id, page_id, visited_at) VALUES (?, ?, ?) ON CONFLICT(user_id, page_id) DO UPDATE SET visited_at = excluded.visited_at",
    )
      .bind(user.id, id, now())
      .run(),
  );
  return c.json({ page: toPage(r.row, r.access), ancestors: chain, isFavorite: !!fav });
});

pageRoutes.post("/pages", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{
    type?: PageType;
    parentId?: string | null;
    databaseId?: string | null;
    title?: string;
    icon?: string | null;
    properties?: Record<string, unknown>;
    afterId?: string | null;
    beforeId?: string | null;
    templateId?: string | null;
    isTemplate?: boolean;
  }>();
  let type: PageType = body.type && PAGE_TYPES.includes(body.type) ? body.type : "doc";
  let databaseId = body.databaseId ?? null;
  const parentId = databaseId ?? body.parentId ?? null;
  if (parentId) {
    const r = await requirePage(c.env, user, parentId, "edit");
    if ("error" in r) return c.json({ error: r.error }, r.error === "not_found" ? 404 : 403);
    if (databaseId && r.row.type !== "database") return c.json({ error: "not a database" }, 400);
    // データベースの中に作るページは、そのデータベースの行として扱う
    if (!databaseId && r.row.type === "database") databaseId = parentId;
  }
  let template: PageRow | null = null;
  if (body.templateId) {
    const tr = await requirePage(c.env, user, body.templateId, "view");
    if ("error" in tr) return c.json({ error: tr.error }, 403);
    template = tr.row;
    type = template.type;
  }
  if (databaseId) type = "doc";
  const sortKey = await sortKeyFor(c.env, parentId, { afterId: body.afterId, beforeId: body.beforeId, databaseId });
  let id: string;
  if (template) {
    id = await duplicateTree(c.env, c.get("t"), user, template.id, parentId, { sortKey, asTemplate: false, keepTitle: true, databaseId });
    if (body.title) await c.env.DB.prepare("UPDATE pages SET title = ? WHERE id = ?").bind(body.title, id).run();
  } else {
    id = await insertPage(c.env, user, {
      type,
      parentId,
      databaseId,
      title: body.title ?? "",
      icon: body.icon ?? null,
      properties: body.properties,
      sortKey,
      isTemplate: body.isTemplate,
    });
    if (type === "database") await initDatabase(c.env, id, c.get("t"));
  }
  // チャンネルは作った人を参加者にする（チャットの画面の一覧に出す）
  if (type === "chat") await c.env.DB.prepare("INSERT OR IGNORE INTO chat_members (page_id, user_id, joined_at) VALUES (?, ?, ?)").bind(id, user.id, now()).run();
  await notify(c.env, databaseId ? { type: "database", databaseId } : { type: "pages", ids: [id] });
  const row = (await getPageRow(c.env, id))!;
  const { access } = await getPageAccess(c.env, user, id);
  return c.json(toPage(row, access), 201);
});

pageRoutes.patch("/pages/:id", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.error === "not_found" ? 404 : 403);
  const body = await c.req.json<{
    title?: string;
    icon?: string | null;
    cover?: string | null;
    fullWidth?: boolean;
    isTemplate?: boolean;
    parentId?: string | null;
    afterId?: string | null;
    beforeId?: string | null;
    properties?: Record<string, unknown>;
  }>();
  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    args.push(v);
  };
  if (body.title !== undefined) set("title", String(body.title).slice(0, 500));
  if (body.icon !== undefined) set("icon", body.icon);
  if (body.cover !== undefined) set("cover", body.cover);
  if (body.fullWidth !== undefined) set("full_width", body.fullWidth ? 1 : 0);
  if (body.isTemplate !== undefined) set("is_template", body.isTemplate ? 1 : 0);
  if (body.properties !== undefined) {
    const merged = { ...parseJson<Record<string, unknown>>(r.row.properties, {}), ...body.properties };
    for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
    set("properties", JSON.stringify(merged));
  }
  // 移動（親の変更・並べ替え）
  const moving = body.parentId !== undefined || body.afterId !== undefined || body.beforeId !== undefined;
  if (moving && !r.row.database_id) {
    const newParent = body.parentId !== undefined ? body.parentId : r.row.parent_id;
    if (newParent) {
      if (newParent === id) return c.json({ error: "invalid parent" }, 400);
      const desc = await subtreeIds(c.env, id);
      if (desc.includes(newParent)) return c.json({ error: "cannot move into descendant" }, 400);
      const pr = await requirePage(c.env, user, newParent, "edit");
      if ("error" in pr) return c.json({ error: pr.error }, 403);
      if (pr.row.type === "database") return c.json({ error: t("データベースの中には移動できません") }, 400);
    }
    set("parent_id", newParent);
    set("sort_key", await sortKeyFor(c.env, newParent, { afterId: body.afterId, beforeId: body.beforeId }));
  } else if (moving && r.row.database_id) {
    // データベース行の並べ替え
    set("sort_key", await sortKeyFor(c.env, r.row.database_id, { afterId: body.afterId, beforeId: body.beforeId, databaseId: r.row.database_id }));
  }
  if (!sets.length) return c.json(toPage(r.row, r.access));
  set("updated_at", now());
  set("updated_by", user.id);
  await c.env.DB.prepare(`UPDATE pages SET ${sets.join(", ")} WHERE id = ?`).bind(...args, id).run();
  if (body.title !== undefined) {
    await ftsSetTitle(c.env, id, body.title).run();
  }
  await notify(c.env, r.row.database_id ? { type: "database", databaseId: r.row.database_id } : { type: "pages", ids: [id] });
  if (r.row.database_id && body.title !== undefined) await notify(c.env, { type: "pages", ids: [id] });
  const row = (await getPageRow(c.env, id))!;
  return c.json(toPage(row, r.access));
});

// ---------- 複製 ----------
async function duplicateTree(
  env: Env,
  t: Translate,
  user: User,
  rootId: string,
  newParentId: string | null,
  opts: { sortKey?: string; asTemplate?: boolean; keepTitle?: boolean; databaseId?: string | null } = {},
): Promise<string> {
  const ids = (await subtreeIds(env, rootId)).slice(0, 300);
  const rows = new Map<string, PageRow>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT * FROM pages WHERE id IN (${chunk.map(() => "?").join(",")}) AND +archived_at IS NULL`)
      .bind(...chunk)
      .all<PageRow>();
    for (const r of results) rows.set(r.id, r);
  }
  const idMap = new Map<string, string>();
  const propMaps = new Map<string, Map<string, string>>();
  let newRoot = "";
  for (const oldId of ids) {
    const row = rows.get(oldId);
    if (!row) continue;
    const isRoot = oldId === rootId;
    if (!isRoot && (!row.parent_id || !idMap.has(row.parent_id))) continue;
    const parent = isRoot ? newParentId : idMap.get(row.parent_id!)!;
    const databaseId = isRoot ? (opts.databaseId !== undefined ? opts.databaseId : row.database_id) : row.database_id ? (idMap.get(row.database_id) ?? null) : null;
    const pm = row.database_id ? propMaps.get(row.database_id) : undefined;
    const properties = pm ? remapProperties(row.properties, pm) : parseJson(row.properties, {});
    const nid = await insertPage(env, user, {
      type: row.type,
      parentId: databaseId ?? parent,
      databaseId,
      title: isRoot && !opts.keepTitle ? t("{0} のコピー", row.title || t("無題")) : row.title,
      icon: row.icon,
      cover: row.cover,
      properties,
      sortKey: isRoot ? opts.sortKey : row.sort_key,
      isTemplate: isRoot ? !!opts.asTemplate : false,
      fullWidth: !!row.full_width,
    });
    idMap.set(oldId, nid);
    if (isRoot) newRoot = nid;
    if (row.type === "database") propMaps.set(oldId, await copyDatabaseSchema(env, oldId, nid));
    await copyContent(env, row, nid, user);
  }
  return newRoot;
}

pageRoutes.post("/pages/:id/duplicate", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "view");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const body = await c.req.json<{ asTemplate?: boolean }>().catch(() => ({}) as { asTemplate?: boolean });
  const parent = r.row.database_id ?? r.row.parent_id;
  if (parent) {
    const pr = await requirePage(c.env, user, parent, "edit");
    if ("error" in pr) return c.json({ error: pr.error }, 403);
  }
  const sortKey = await sortKeyFor(c.env, parent, { afterId: id, databaseId: r.row.database_id });
  const nid = await duplicateTree(c.env, c.get("t"), user, id, parent, { sortKey, asTemplate: body.asTemplate });
  await notify(c.env, r.row.database_id ? { type: "database", databaseId: r.row.database_id } : { type: "pages", ids: [nid] });
  return c.json({ id: nid });
});

// ---------- ゴミ箱 ----------
pageRoutes.delete("/pages/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.error === "not_found" ? 404 : 403);
  const ids = await subtreeIds(c.env, id);
  const t = now();
  const stmts = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    stmts.push(
      c.env.DB.prepare(`UPDATE pages SET archived_at = ?, archived_by = ? WHERE +archived_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`).bind(
        t,
        user.id,
        ...chunk,
      ),
    );
  }
  await c.env.DB.batch(stmts);
  await notify(c.env, r.row.database_id ? { type: "database", databaseId: r.row.database_id } : { type: "pages", ids });
  return c.json({ ok: true });
});

pageRoutes.get("/trash", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT p.* FROM pages p LEFT JOIN pages parent ON parent.id = p.parent_id
     WHERE p.archived_at IS NOT NULL AND (parent.id IS NULL OR parent.archived_at IS NULL OR parent.archived_at <> p.archived_at)
     ORDER BY p.archived_at DESC LIMIT 200`,
  ).all<PageRow>();
  const access = await getAccessMap(c.env, user);
  return c.json(
    results.filter((r) => atLeast(access.get(r.id) ?? "none", "edit")).map((r) => ({ ...toSummary(r, access.get(r.id)!), archivedAt: r.archived_at })),
  );
});

pageRoutes.post("/pages/:id/restore", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "edit");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const ids = await subtreeIds(c.env, id);
  const stmts = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    stmts.push(
      c.env.DB.prepare(`UPDATE pages SET archived_at = NULL, archived_by = NULL WHERE archived_at = ? AND id IN (${chunk.map(() => "?").join(",")})`).bind(
        r.row.archived_at,
        ...chunk,
      ),
    );
  }
  // 親がゴミ箱・削除済みならルートに戻す
  if (r.row.parent_id) {
    const parent = await getPageRow(c.env, r.row.parent_id);
    if (!parent || parent.archived_at) {
      stmts.push(
        c.env.DB.prepare("UPDATE pages SET parent_id = NULL, database_id = NULL, sort_key = ? WHERE id = ?").bind(await sortKeyFor(c.env, null), id),
      );
    }
  }
  await c.env.DB.batch(stmts);
  await notify(c.env, { type: "pages", ids });
  if (r.row.database_id) await notify(c.env, { type: "database", databaseId: r.row.database_id });
  return c.json({ ok: true });
});

/**
 * 完全に削除。中のページが多いと 1 回のリクエストの上限（D1 のクエリ数・Durable Object への呼び出し数）を超えるので、
 * 深い階層から PURGE_CHUNK 件ずつ消して残りの件数を返す。クライアントは done になるまで繰り返す。
 */
const PURGE_CHUNK = 30;
pageRoutes.delete("/pages/:id/permanent", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "full");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const t = c.get("t");
  if (!r.row.archived_at) return c.json({ error: t("ゴミ箱にあるページだけ完全に削除できます") }, 400);
  const { results: tree } = await c.env.DB.prepare(
    `WITH RECURSIVE t(id, type, depth) AS (
       SELECT id, type, 0 FROM pages WHERE id = ?
       UNION ALL
       SELECT p.id, p.type, t.depth + 1 FROM pages p JOIN t ON p.parent_id = t.id WHERE t.depth < 64
     ) SELECT id, type, max(depth) AS depth FROM t GROUP BY id ORDER BY depth DESC`,
  )
    .bind(id)
    .all<{ id: string; type: string; depth: number }>();
  const batch = tree.slice(0, PURGE_CHUNK);
  for (const row of batch) {
    try {
      if (row.type === "doc") await (await docStub(c.env, row.id)).fetch("https://do/purge", { method: "POST" });
      if (row.type === "board") await (await boardStub(c.env, row.id)).fetch("https://do/purge", { method: "POST" });
      if (row.type === "chat") await (await getServerByName(c.env.ChatRoom, roomName(c.env, row.id))).fetch("https://do/purge", { method: "POST" });
    } catch (e) {
      console.warn("purge failed", row.id, e);
    }
  }
  const stmts = [];
  for (const { id: pid } of batch) {
    stmts.push(
      c.env.DB.prepare("DELETE FROM pages WHERE id = ?").bind(pid),
      ...ftsDelete(c.env, pid),
      c.env.DB.prepare("DELETE FROM page_links WHERE source_id = ? OR target_id = ?").bind(pid, pid),
      c.env.DB.prepare("DELETE FROM favorites WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM recents WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM page_permissions WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM db_properties WHERE database_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM db_views WHERE database_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM chat_heads WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM chat_reads WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM chat_members WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM chat_threads WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM chat_saved WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM guest_channels WHERE page_id = ?").bind(pid),
      c.env.DB.prepare("DELETE FROM guest_invites WHERE page_id = ?").bind(pid),
    );
    // チャンネルのメッセージの索引（page_id は索引の対象外なので、チャンネルのときだけ消す）
    if (batch.find((b) => b.id === pid)?.type === "chat") stmts.push(c.env.DB.prepare("DELETE FROM chat_fts WHERE page_id = ?").bind(pid));
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  const remaining = tree.length - batch.length;
  return c.json({ ok: true, done: remaining === 0, remaining });
});

// ---------- お気に入り ----------
pageRoutes.put("/favorites/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const last = await c.env.DB.prepare("SELECT sort_key FROM favorites WHERE user_id = ? ORDER BY sort_key DESC LIMIT 1").bind(user.id).first<{ sort_key: string }>();
  const { generateKeyBetween } = await import("fractional-indexing");
  await c.env.DB.prepare("INSERT OR IGNORE INTO favorites (user_id, page_id, sort_key, created_at) VALUES (?, ?, ?, ?)")
    .bind(user.id, id, generateKeyBetween(last?.sort_key ?? null, null), now())
    .run();
  return c.json({ ok: true });
});
pageRoutes.delete("/favorites/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM favorites WHERE user_id = ? AND page_id = ?").bind(c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});

// ---------- バックリンク ----------
pageRoutes.get("/pages/:id/backlinks", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const { results } = await c.env.DB.prepare(
    "SELECT p.* FROM page_links l JOIN pages p ON p.id = l.source_id WHERE l.target_id = ? AND p.archived_at IS NULL AND p.id <> ?",
  )
    .bind(id, id)
    .all<PageRow>();
  const access = await getAccessMap(c.env, user);
  return c.json(results.filter((r) => (access.get(r.id) ?? "none") !== "none").map((r) => toSummary(r, access.get(r.id)!)));
});

// ---------- 権限・共有 ----------
pageRoutes.get("/pages/:id/permissions", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "view");
  if ("error" in r) return c.json({ error: r.error }, 403);
  // 権限の出どころ（最も近い restricted な祖先）
  const { results: chain } = await c.env.DB.prepare(
    `WITH RECURSIVE chain(id, parent_id, title, restricted, depth) AS (
       SELECT id, parent_id, title, restricted, 0 FROM pages WHERE id = ?
       UNION ALL SELECT p.id, p.parent_id, p.title, p.restricted, c.depth + 1 FROM pages p JOIN chain c ON p.id = c.parent_id WHERE c.depth < 64
     ) SELECT id, title, restricted FROM chain ORDER BY depth`,
  )
    .bind(id)
    .all<{ id: string; title: string; restricted: number }>();
  const source = chain.find((x) => x.restricted);
  const { results: perms } = await c.env.DB.prepare("SELECT email, access FROM page_permissions WHERE page_id = ? ORDER BY email")
    .bind(id)
    .all<{ email: string; access: Access }>();
  return c.json({
    restricted: !!r.row.restricted,
    defaultAccess: r.row.default_access,
    permissions: perms,
    inheritedFrom: source && source.id !== id ? { id: source.id, title: source.title } : null,
    myAccess: r.access,
    shareToken: r.access === "full" ? r.row.share_token : null,
  });
});

pageRoutes.put("/pages/:id/permissions", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "full");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const body = await c.req.json<{ restricted: boolean; defaultAccess: Access; permissions: { email: string; access: Access }[] }>();
  const valid: Access[] = ["none", "view", "edit", "full"];
  const stmts = [
    c.env.DB.prepare("UPDATE pages SET restricted = ?, default_access = ? WHERE id = ?").bind(
      body.restricted ? 1 : 0,
      valid.includes(body.defaultAccess) ? body.defaultAccess : "edit",
      id,
    ),
    c.env.DB.prepare("DELETE FROM page_permissions WHERE page_id = ?").bind(id),
  ];
  const before = await c.env.DB.prepare("SELECT email FROM page_permissions WHERE page_id = ?").bind(id).all<{ email: string }>();
  const prevEmails = new Set(before.results.map((x) => x.email));
  for (const p of body.permissions ?? []) {
    if (!p.email || !valid.includes(p.access)) continue;
    stmts.push(c.env.DB.prepare("INSERT OR REPLACE INTO page_permissions (page_id, email, access) VALUES (?, ?, ?)").bind(id, normEmail(p.email), p.access));
  }
  await c.env.DB.batch(stmts);
  if (r.row.type === "chat") {
    const room = await getServerByName(c.env.ChatRoom, roomName(c.env, id));
    await room.recheckConnections();
  }
  // 新しく共有された人へ通知
  for (const p of body.permissions ?? []) {
    const email = normEmail(p.email);
    if (prevEmails.has(email) || p.access === "none") continue;
    const target = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
    if (target && target.id !== user.id) {
      await c.env.DB.prepare("INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, ?, ?, 'share', ?, ?)")
        .bind(newId(), target.id, user.id, id, p.access, now())
        .run();
      await notify(c.env, { type: "notifications", userId: target.id });
    }
  }
  await notify(c.env, { type: "pages" });
  return c.json({ ok: true });
});

pageRoutes.post("/pages/:id/share", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await requirePage(c.env, user, id, "full");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const { enabled } = await c.req.json<{ enabled: boolean }>();
  if (enabled && await isInsidePrivateChat(c.env, id)) return c.json({ error: "forbidden" }, 403);
  const token = enabled ? (r.row.share_token ?? randomToken(18)) : null;
  await c.env.DB.prepare("UPDATE pages SET share_token = ? WHERE id = ?").bind(token, id).run();
  return c.json({ shareToken: token });
});

// ---------- 検索 ----------
/** dms: ダイレクトメッセージも探す（AI 連携からは探さない） */
export async function searchPages(env: Env, user: User, q: string, opts: { dms?: boolean } = {}): Promise<SearchResult[]> {
  const dms = opts.dms ?? true;
  if (!q) return [];
  type Hit = { page_id: string; snip: string };
  let hits: Hit[];
  if ([...q].length >= 3) {
    const fts = `"${q.replace(/"/g, '""')}"`;
    const { results } = await env.DB.prepare(
      `SELECT page_id, snippet(page_fts, 2, '«', '»', '…', 16) AS snip FROM page_fts WHERE page_fts MATCH ? ORDER BY rank LIMIT 80`,
    )
      .bind(fts)
      .all<Hit>();
    hits = results;
  } else {
    const like = `%${q.replace(/[%_]/g, (m) => "\\" + m)}%`;
    const { results } = await env.DB.prepare(
      `SELECT page_id, substr(body, max(1, instr(body, ?) - 20), 80) AS snip FROM page_fts WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' LIMIT 80`,
    )
      .bind(q, like, like)
      .all<Hit>();
    hits = results;
  }
  const chatHits = await searchChat(env, q);
  if (!hits.length && !chatHits.length) return [];
  const ids = [...new Set([...hits.map((h) => h.page_id), ...chatHits.map((h) => h.page_id)])];
  const rows: PageRow[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT * FROM pages WHERE +archived_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<PageRow>();
    rows.push(...results);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const access = await getAccessMap(env, user);
  const out: SearchResult[] = [];
  for (const h of hits) {
    const r = byId.get(h.page_id);
    if (!r || (access.get(r.id) ?? "none") === "none" || (r.dm && !dms)) continue;
    out.push({ id: r.id, title: r.title, icon: r.icon, type: r.type, snippet: h.snip ?? "", ...(r.dm ? { dm: true } : {}) });
  }
  // タイトル一致を先頭に
  out.sort((a, b) => Number(b.title.includes(q)) - Number(a.title.includes(q)));
  // チャンネルのメッセージ（ページの後ろに並べる）
  for (const h of chatHits) {
    const r = byId.get(h.page_id);
    if (!r || (access.get(r.id) ?? "none") === "none" || (r.dm && !dms)) continue;
    out.push({ id: r.id, title: r.title, icon: r.icon, type: r.type, snippet: h.snip ?? "", anchor: String(h.seq), ...(r.dm ? { dm: true } : {}) });
  }
  return out.slice(0, 40);
}

/** チャンネルのメッセージの全文検索（3 文字以上は trigram、それより短いときは部分一致） */
async function searchChat(env: Env, q: string): Promise<{ page_id: string; seq: number; snip: string }[]> {
  if ([...q].length >= 3) {
    const { results } = await env.DB.prepare(
      `SELECT page_id, seq, snippet(chat_fts, 2, '«', '»', '…', 16) AS snip FROM chat_fts WHERE chat_fts MATCH ? ORDER BY rank LIMIT 20`,
    )
      .bind(`"${q.replace(/"/g, '""')}"`)
      .all<{ page_id: string; seq: number; snip: string }>();
    return results;
  }
  const like = `%${q.replace(/[%_]/g, (m) => "\\" + m)}%`;
  const { results } = await env.DB.prepare(`SELECT page_id, seq, substr(body, max(1, instr(body, ?) - 20), 80) AS snip FROM chat_fts WHERE body LIKE ? ESCAPE '\\' LIMIT 20`)
    .bind(q, like)
    .all<{ page_id: string; seq: number; snip: string }>();
  return results;
}

pageRoutes.get("/search", async (c) => c.json(await searchPages(c.env, c.get("user"), (c.req.query("q") ?? "").trim())));

// ---------- 通知 ----------
pageRoutes.get("/notifications", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT n.*, p.title AS page_title, u.id AS a_id, u.email AS a_email, u.name AS a_name, u.avatar_url AS a_avatar, u.role AS a_role, u.color AS a_color
     FROM notifications n LEFT JOIN pages p ON p.id = n.page_id LEFT JOIN users u ON u.id = n.actor_id
     WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50`,
  )
    .bind(user.id)
    .all<Record<string, unknown>>();
  const access = await getAccessMap(c.env, user);
  const out: Notification[] = results.filter((n) => !n.page_id || (n.page_title != null && access.get(n.page_id as string) !== "none")).map((n) => ({
    id: n.id as string,
    kind: n.kind as Notification["kind"],
    pageId: (n.page_id as string) ?? null,
    anchor: (n.anchor as string) ?? null,
    pageTitle: (n.page_title as string) ?? null,
    actor: n.a_id
      ? toUser({
          id: n.a_id as string,
          // 外部ゲストには、ほかの人のメールアドレスを渡さない
          email: user.role === "guest" ? "" : (n.a_email as string),
          name: n.a_name as string,
          avatar_url: n.a_avatar as string,
          role: n.a_role as string,
          color: n.a_color as string,
          disabled: 0,
        })
      : null,
    body: (n.body as string) ?? "",
    readAt: (n.read_at as number) ?? null,
    createdAt: n.created_at as number,
  }));
  return c.json(out);
});

pageRoutes.post("/notifications/read", async (c) => {
  await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").bind(now(), c.get("user").id).run();
  return c.json({ ok: true });
});

/** コメントでのメンションなど、クライアントから通知を作る */
pageRoutes.post("/notifications", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ userIds: string[]; pageId: string; kind: "mention" | "comment"; body?: string }>();
  const r = await requirePage(c.env, user, body.pageId, "view");
  if ("error" in r) return c.json({ error: r.error }, 403);
  const targets = [...new Set(body.userIds)].filter((u) => u !== user.id).slice(0, 50);
  if (targets.length) {
    await c.env.DB.batch(
      targets.map((uid) =>
        c.env.DB.prepare("INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
          newId(),
          uid,
          user.id,
          body.pageId,
          body.kind === "comment" ? "comment" : "mention",
          (body.body ?? "").slice(0, 300),
          now(),
        ),
      ),
    );
    for (const uid of targets) await notify(c.env, { type: "notifications", userId: uid });
  }
  return c.json({ ok: true });
});

// ---------- バージョン履歴（ドキュメントは DocRoom、ボードは BoardRoom へ中継） ----------
pageRoutes.all("/pages/:id/versions/*", versionsProxy);
pageRoutes.all("/pages/:id/versions", versionsProxy);

async function versionsProxy(c: import("hono").Context<AppEnv>) {
  const user = c.get("user");
  const id = c.req.param("id")!;
  const needsEdit = c.req.method !== "GET";
  const r = await requirePage(c.env, user, id, needsEdit ? "edit" : "view");
  if ("error" in r) return c.json({ error: r.error }, 403);
  if (r.row.type !== "doc" && r.row.type !== "board") return c.json({ error: "not a document" }, 400);
  const url = new URL(c.req.url);
  const sub = url.pathname.replace(`/api/pages/${id}`, "");
  // パストラバーサル（%2e%2e など）で内部APIに届かないよう、許可する形だけ通す
  if (!/^\/versions(\/[A-Za-z0-9]+(\/restore)?)?$/.test(sub)) return c.json({ error: "not_found" }, 404);
  const stub = r.row.type === "board" ? await boardStub(c.env, id) : await docStub(c.env, id);
  const res = await stub.fetch(`https://do${sub}${url.search}`, {
    method: c.req.method,
    headers: { [H_USER]: headerJson(user), [LOCALE_HEADER]: c.get("locale"), "content-type": c.req.header("content-type") ?? "application/octet-stream" },
    body: ["GET", "HEAD"].includes(c.req.method) ? undefined : await c.req.arrayBuffer(),
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
}
