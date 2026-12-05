import { Hono } from "hono";
import type { AppEnv } from "../env";
import { clearTeamSource, teamAccountHash, teamOrigin, teamSource } from "../lib/teams";

export const teamRoutes = new Hono<AppEnv>();

teamRoutes.use("*", async (c, next) => {
  // ブラウザのオリジンを、この Kumo のオリジンと照合する。
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "forbidden" }, 403);
  c.header("Cache-Control", "private, no-store");
  await next();
});

teamRoutes.get("/", async (c) => {
  const userId = c.get("user").id;
  const { results: teams } = await c.env.DB.prepare("SELECT origin, name FROM team_links WHERE user_id = ? ORDER BY name COLLATE NOCASE, origin")
    .bind(userId)
    .all<{ origin: string; name: string }>();
  const source = teamSource(c, userId);
  const currentOrigin = new URL(c.req.url).origin;
  return c.json({ teams, source: source !== currentOrigin && source !== teamOrigin(c.env.APP_URL) && !teams.some((team) => team.origin === source) ? source : null });
});

teamRoutes.put("/", async (c) => {
  const body = await c.req.json<{ origin?: unknown; name?: unknown }>().catch(() => null);
  const origin = teamOrigin(body?.origin);
  const t = c.get("t");
  if (!origin) return c.json({ error: t("チームの Kumo の URL を入力してください。") }, 400);
  if (origin === new URL(c.req.url).origin || origin === teamOrigin(c.env.APP_URL)) return c.json({ error: t("現在のチームは登録済みです。") }, 400);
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
  const destination = new URL("/auth/team-switch", origin);
  destination.hash = new URLSearchParams({ account: await teamAccountHash(me.email), from: new URL(c.req.url).origin }).toString();
  return c.json({ url: destination.href });
});
