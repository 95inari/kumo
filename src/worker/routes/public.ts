import { Hono } from "hono";
import type { AppEnv } from "../env";
import { toPage, type PageRow } from "../lib/pages";
import { loadDatabaseData, loadProperties, loadRows } from "./databases";
import { canViewWithShareToken } from "../lib/share";
import { isInsidePrivateChat } from "../access";

/** Web公開ページ（ログイン不要・閲覧のみ） */
export const publicRoutes = new Hono<AppEnv>();

publicRoutes.get("/pages/:token", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM pages WHERE share_token = ? AND archived_at IS NULL").bind(c.req.param("token")).first<PageRow>();
  if (!row || await isInsidePrivateChat(c.env, row.id)) return c.json({ error: "not_found" }, 404);
  const page = toPage(row, "view");
  page.shareToken = null;
  return c.json({ page });
});

/**
 * 公開データベース（閲覧のみ）。
 * token のページ自身がデータベースならそれを返す。?id= を付けると、token のページ配下にあるデータベース（ドキュメント内の埋め込みなど）を返す。
 * DatabaseData に加えて、リレーション先の行タイトル（related）と表示用ユーザー情報（users）を含む。
 */
publicRoutes.get("/databases/:token", async (c) => {
  const shared = await c.env.DB.prepare("SELECT * FROM pages WHERE share_token = ? AND archived_at IS NULL").bind(c.req.param("token")).first<PageRow>();
  if (!shared) return c.json({ error: "not_found" }, 404);
  const targetId = c.req.query("id") || shared.id;
  if (!(await canViewWithShareToken(c.env, c.req.param("token"), targetId))) return c.json({ error: "not_found" }, 404);
  let row: PageRow | null = shared;
  if (targetId !== shared.id) {
    row = await c.env.DB.prepare("SELECT * FROM pages WHERE id = ? AND archived_at IS NULL").bind(targetId).first<PageRow>();
    if (!row) return c.json({ error: "not_found" }, 404);
  }
  if (row.type !== "database") return c.json({ error: "not_found" }, 404);

  const data = await loadDatabaseData(c.env, row, "view");
  data.database.shareToken = null;

  // リレーション先: タイトルとロールアップ対象の値だけ
  const related: Record<string, { properties: typeof data.properties; rows: typeof data.rows }> = {};
  const relDbIds = [...new Set(data.properties.filter((p) => p.type === "relation" && p.config.relationDatabaseId).map((p) => p.config.relationDatabaseId!))].filter(
    (id) => id !== row.id,
  );
  for (const rid of relDbIds.slice(0, 10)) {
    const db = await c.env.DB.prepare("SELECT id FROM pages WHERE id = ? AND type = 'database' AND archived_at IS NULL").bind(rid).first();
    if (!db || await isInsidePrivateChat(c.env, rid)) continue;
    const relPropIds = new Set(data.properties.filter((p) => p.type === "relation" && p.config.relationDatabaseId === rid).map((p) => p.id));
    const targetIds = new Set(
      data.properties.filter((p) => p.type === "rollup" && p.config.rollupRelationPropertyId && relPropIds.has(p.config.rollupRelationPropertyId)).map((p) => p.config.rollupTargetPropertyId),
    );
    // 公開中の行から実際にリンクされている行だけ
    const linked = new Set<string>();
    for (const r of data.rows)
      for (const pid of relPropIds) {
        const v = r.properties[pid];
        if (Array.isArray(v)) for (const x of v) if (typeof x === "string") linked.add(x);
      }
    const [props, rows] = await Promise.all([loadProperties(c.env, rid), loadRows(c.env, rid)]);
    related[rid] = {
      properties: props.filter((p) => p.type === "title" || targetIds.has(p.id)),
      rows: rows.filter((r) => linked.has(r.id)).map((r) => ({
        ...r,
        cover: null,
        properties: Object.fromEntries(Object.entries(r.properties).filter(([k]) => targetIds.has(k))),
      })),
    };
  }

  // 表示用ユーザー（メールアドレスは含めない）
  const personProps = data.properties.filter((p) => p.type === "person").map((p) => p.id);
  const userIds = new Set<string>();
  for (const r of data.rows) {
    if (r.createdBy) userIds.add(r.createdBy);
    if (r.updatedBy) userIds.add(r.updatedBy);
    for (const pid of personProps) {
      const v = r.properties[pid];
      if (Array.isArray(v)) for (const u of v) if (typeof u === "string") userIds.add(u);
    }
  }
  const ids = [...userIds];
  const users: { id: string; name: string; avatarUrl: string | null; color: string }[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await c.env.DB.prepare(`SELECT id, name, email, avatar_url, color FROM users WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ id: string; name: string; email: string; avatar_url: string | null; color: string }>();
    for (const u of results) users.push({ id: u.id, name: u.name || u.email.split("@")[0], avatarUrl: u.avatar_url, color: u.color });
  }

  return c.json({ ...data, related, users });
});
