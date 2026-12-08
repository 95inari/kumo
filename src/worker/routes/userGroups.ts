import { Hono } from "hono";
import { USER_GROUP_NAME_LIMIT, type UserGroup } from "../../shared/types";
import type { AppEnv } from "../env";
import { newId } from "../lib/util";
import { notify } from "../hub";

export const userGroupRoutes = new Hono<AppEnv>();

async function readName(req: Request) {
  const body = await req.json<{ name?: unknown }>().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  return name && name.length <= USER_GROUP_NAME_LIMIT ? name : null;
}

userGroupRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT g.id, g.name, (
      SELECT json_group_array(m.user_id)
      FROM user_group_members m JOIN users u ON u.id = m.user_id
      WHERE m.group_id = g.id AND u.disabled = 0 AND u.role <> 'guest'
    ) AS members
    FROM user_groups g ORDER BY g.name, g.id`,
  ).all<{ id: string; name: string; members: string }>();
  return c.json(results.map(({ id, name, members }): UserGroup => ({ id, name, memberIds: JSON.parse(members) })));
});

userGroupRoutes.post("/", async (c) => {
  const t = c.get("t");
  const name = await readName(c.req.raw);
  if (!name) return c.json({ error: t("グループ名は{0}文字以内で入力してください", USER_GROUP_NAME_LIMIT) }, 400);
  const group: UserGroup = { id: newId(), name, memberIds: [] };
  const inserted = await c.env.DB.prepare(
    "INSERT INTO user_groups (id, name) VALUES (?, ?) ON CONFLICT(name) DO NOTHING RETURNING id",
  ).bind(group.id, group.name).first<string>("id");
  if (!inserted) return c.json({ error: t("同じ名前のグループがすでにあります") }, 409);
  await notify(c.env, { type: "users" });
  return c.json(group, 201);
});

userGroupRoutes.patch("/:id", async (c) => {
  const t = c.get("t");
  const name = await readName(c.req.raw);
  if (!name) return c.json({ error: t("グループ名は{0}文字以内で入力してください", USER_GROUP_NAME_LIMIT) }, 400);
  const id = c.req.param("id");
  const { DB } = c.env;
  const [updated, existing] = await DB.batch([
    DB.prepare("UPDATE OR IGNORE user_groups SET name = ? WHERE id = ? RETURNING id").bind(name, id),
    DB.prepare("SELECT id FROM user_groups WHERE id = ?").bind(id),
  ]);
  if (!existing.results.length) return c.json({ error: "not_found" }, 404);
  if (!updated.results.length) return c.json({ error: t("同じ名前のグループがすでにあります") }, 409);
  await notify(c.env, { type: "users" });
  return c.json({ ok: true });
});

userGroupRoutes.delete("/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM user_groups WHERE id = ?").bind(c.req.param("id")).run();
  await notify(c.env, { type: "users" });
  return c.json({ ok: true });
});

userGroupRoutes.put("/:id/members/:userId", async (c) => {
  const { id, userId } = c.req.param();
  const member = await c.env.DB.prepare(
    `INSERT INTO user_group_members (group_id, user_id)
     SELECT g.id, u.id FROM user_groups g JOIN users u ON u.id = ?
     WHERE g.id = ? AND u.disabled = 0 AND u.role <> 'guest'
     ON CONFLICT(group_id, user_id) DO UPDATE SET user_id = excluded.user_id
     RETURNING user_id`,
  ).bind(userId, id).first<string>("user_id");
  if (!member) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true });
});

userGroupRoutes.delete("/:id/members/:userId", async (c) => {
  const { id, userId } = c.req.param();
  await c.env.DB.prepare("DELETE FROM user_group_members WHERE group_id = ? AND user_id = ?").bind(id, userId).run();
  return c.json({ ok: true });
});
