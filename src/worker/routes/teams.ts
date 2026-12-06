import { Hono, type Context } from "hono";
import type { AppEnv, Env } from "../env";
import { createSession, memberRole, readSession, upsertUser } from "../auth";
import { isWorkspaceId } from "../../shared/workspace";
import { clearTeamSource, teamAccountHash, teamOrigin, teamSource } from "../lib/teams";
import { createWorkspace, findWorkspace, listWorkspaces, primaryEnv, workspaceEnv, workspacePath } from "../lib/workspaces";

export const teamRoutes = new Hono<AppEnv>();

teamRoutes.use("*", async (c, next) => {
  // ブラウザのオリジンを、この Kumo のオリジンと照合する。
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "forbidden" }, 403);
  c.header("Cache-Control", "private, no-store");
  await next();
});

teamRoutes.get("/", async (c) => {
  const { id: userId, email } = c.get("user");
  const root = primaryEnv(c.env);
  const origin = new URL(c.req.url).origin;
  const [links, workspaces, primaryRole] = await Promise.all([
    c.env.DB.prepare("SELECT origin, name FROM team_links WHERE user_id = ? ORDER BY name COLLATE NOCASE, origin")
    .bind(userId)
    .all<{ origin: string; name: string }>(),
    listWorkspaces(c.env, email),
    c.env.workspaceId ? memberRole(root, email) : null,
  ]);
  const local: { id: string | null; name: string }[] = workspaces.filter((team) => team.id !== c.env.workspaceId);
  if (primaryRole) local.unshift({ id: null, name: root.TEAM_NAME?.trim().slice(0, 80) || new URL(origin).host });
  const teams = links.results;
  const source = teamSource(c, userId);
  return c.json({ teams, workspaces: local, source: source && new URL(source).origin !== origin && !teams.some((team) => team.origin === source) ? source : null });
});

teamRoutes.put("/", async (c) => {
  const body = await c.req.json<{ origin?: unknown; name?: unknown }>().catch(() => null);
  const origin = teamOrigin(body?.origin);
  const t = c.get("t");
  if (!origin) return c.json({ error: t("チームの Kumo の URL を入力してください。") }, 400);
  if (new URL(origin).origin === new URL(c.req.url).origin || origin === teamOrigin(c.env.APP_URL)) return c.json({ error: t("現在のチームは登録済みです。") }, 400);
  const name = (typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "") || new URL(origin).host;
  const userId = c.get("user").id;
  await c.env.DB.prepare(
    "INSERT INTO team_links (user_id, origin, name) VALUES (?, ?, ?) ON CONFLICT(user_id, origin) DO UPDATE SET name = excluded.name",
  ).bind(userId, origin, name).run();
  clearTeamSource(c, userId, origin);
  return c.json({ origin, name });
});

teamRoutes.delete("/", async (c) => {
  const origin = teamOrigin(c.req.query("origin"));
  if (!origin) return c.json({ error: "invalid_team" }, 400);
  const userId = c.get("user").id;
  await c.env.DB.prepare("DELETE FROM team_links WHERE user_id = ? AND origin = ?").bind(userId, origin).run();
  clearTeamSource(c, userId, origin);
  return c.json({ ok: true });
});

teamRoutes.post("/switch", async (c) => {
  const body = await c.req.json<{ origin?: unknown }>().catch(() => null);
  const origin = teamOrigin(body?.origin);
  const me = c.get("user");
  const saved = origin && await c.env.DB.prepare("SELECT 1 FROM team_links WHERE user_id = ? AND origin = ?").bind(me.id, origin).first();
  if (!origin || !saved) return c.json({ error: "team_not_found" }, 404);
  const destination = new URL(`${origin}/auth/team-switch`);
  const from = new URL(c.req.url).origin + workspacePath(c.env, "");
  destination.hash = new URLSearchParams({ account: await teamAccountHash(me.email), from }).toString();
  return c.json({ url: destination.href });
});

async function enterWorkspace(c: Context<AppEnv>, env: Env, role: "admin" | "member") {
  const me = c.get("user");
  const session = await readSession(env, c.req.header("cookie"));
  if (session?.user.email !== me.email || session.user.role !== role) {
    const user = await upsertUser(env, { email: me.email, name: me.name, picture: me.avatarUrl ?? undefined }, role);
    await createSession(c, user, env);
  }
  return workspacePath(env, "/");
}

teamRoutes.post("/", async (c) => {
  const t = c.get("t");
  const body = await c.req.json<{ name?: unknown; requestId?: unknown }>().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) return c.json({ error: t("チーム名を80文字以内で入力してください。") }, 400);
  const requestId = body?.requestId;
  if (typeof requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)) return c.json({ error: "invalid_request" }, 400);
  const team = await createWorkspace(c.env, c.get("user").email, name, requestId);
  await c.env.WorkspaceData.getByName(team.id).startMaintenance();
  return c.json({ id: team.id, name: team.name, url: await enterWorkspace(c, workspaceEnv(c.env, team.id), "admin") }, 201);
});

teamRoutes.post("/enter", async (c) => {
  const body = await c.req.json<{ id?: unknown }>().catch(() => null);
  const id = body?.id;
  if (id !== null && (typeof id !== "string" || !isWorkspaceId(id))) return c.json({ error: "invalid_team" }, 400);
  if (id && !await findWorkspace(c.env, id)) return c.json({ error: "team_not_found" }, 404);
  const env = id ? workspaceEnv(c.env, id) : primaryEnv(c.env);
  const role = await memberRole(env, c.get("user").email);
  if (!role) return c.json({ error: "forbidden" }, 403);
  return c.json({ url: await enterWorkspace(c, env, role) });
});
