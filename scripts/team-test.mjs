// 独立したローカル D1 を使う開発サーバー 2 つで実行。どちらも DEV_LOGIN=true にする。
// BASE_URL=http://localhost:5173 TEAM_URL=http://127.0.0.1:5174 node scripts/team-test.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const a = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
const b = new URL(process.env.TEAM_URL ?? "http://127.0.0.1:5174").origin;
const hosts = [new URL(a).hostname, new URL(b).hostname];
assert(hosts.every((host) => ["localhost", "127.0.0.1", "[::1]"].includes(host)));
assert.notEqual(hosts[0], hosts[1], "Use separate hostnames for separate browser sessions");
const id = randomUUID();
const email = `team-${id}@example.com`;
const otherEmail = `other-${id}@example.com`;

async function call(base, path, { method = "GET", cookie = "", json, status = 200, origin = base } = {}) {
  const response = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: { cookie, origin, ...(json === undefined ? {} : { "content-type": "application/json" }) },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const data = await response.json();
  assert.equal(response.status, status, `${method} ${base}${path}: ${JSON.stringify(data)}`);
  return {
    data,
    cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "),
  };
}

const login = (site, address) => call(site, "/auth/dev-login", { method: "POST", json: { email: address } });
const session = (cookies) => cookies.split("; ").find((value) => value.startsWith("kumo_session="));
const adminA = session((await login(a, "admin@example.com")).cookie);
const adminB = session((await login(b, "admin@example.com")).cookie);
await call(a, "/api/admin/allowed", { method: "POST", cookie: adminA, json: { email, role: "admin" } });
await call(a, "/api/admin/allowed", { method: "POST", cookie: adminA, json: { email: otherEmail } });
await call(b, "/api/admin/allowed", { method: "POST", cookie: adminB, json: { emails: [email, otherEmail] } });
const cookieA = session((await login(a, email)).cookie);
const otherA = session((await login(a, otherEmail)).cookie);
const otherB = session((await login(b, otherEmail)).cookie);

await call(a, "/api/teams", { status: 401 });
await call(a, "/api/teams", { method: "PUT", cookie: cookieA, json: { origin: "javascript:alert(1)" }, status: 400 });
await call(a, "/api/teams", { method: "PUT", cookie: cookieA, json: { origin: b }, origin: b, status: 403 });
assert.deepEqual((await call(a, "/api/teams", { method: "PUT", cookie: cookieA, json: { origin: `${b}/chat`, name: "Team B" } })).data, { origin: b, name: "Team B" });
assert.deepEqual((await call(a, "/api/teams", { cookie: otherA })).data.teams, []);
await call(a, "/api/teams/switch", { method: "POST", cookie: otherA, json: { origin: b }, status: 404 });
const { url } = (await call(a, "/api/teams/switch", { method: "POST", cookie: cookieA, json: { origin: b } })).data;
const destination = new URL(url);
assert.equal(destination.origin, b);
assert.equal(destination.pathname, "/auth/team-switch");
assert.equal(destination.search, "");
assert(!url.includes(email) && !url.includes(cookieA));
const handoff = Object.fromEntries(new URLSearchParams(destination.hash.slice(1)));
const landing = await fetch(destination.origin + destination.pathname, { redirect: "manual" });
assert.equal(landing.headers.get("location"), "/team-switch");

// 別チームのセッションは使えず、切り替え先で別のメールアドレスを選んでも入れない。
await call(b, "/api/me", { cookie: cookieA, status: 401 });
const pending = await call(b, "/auth/team-session", { method: "POST", cookie: otherB, json: handoff });
assert(pending.data.login);
const complete = { method: "POST", cookie: pending.cookie, json: { team: pending.data.login, email } };
await call(b, "/auth/dev-login", { ...complete, json: { ...complete.json, email: otherEmail }, status: 403 });
await call(b, "/auth/dev-login", { ...complete, json: { ...complete.json, team: "different-switch" }, status: 400 });
const signedIn = await call(b, "/auth/dev-login", complete);
const cookieB = session(signedIn.cookie);
assert.equal(signedIn.data.user.email, email);
assert.equal(signedIn.data.user.role, "member");
assert.equal((await call(a, "/api/me", { cookie: cookieA })).data.role, "admin");
assert.equal((await call(b, "/api/teams", { cookie: signedIn.cookie })).data.source, a);
assert.deepEqual((await call(b, "/api/teams", { cookie: cookieB })).data.teams, []);

const pageA = (await call(a, "/api/pages", { method: "POST", cookie: cookieA, json: { title: `Team A ${id}` }, status: 201 })).data;
assert(!(await call(b, "/api/pages", { cookie: cookieB })).data.pages.some((page) => page.id === pageA.id));
assert.equal((await call(b, "/auth/team-session", { method: "POST", cookie: cookieB, json: handoff })).data.login, null);
await call(b, "/api/teams", { method: "PUT", cookie: signedIn.cookie, json: { origin: a } });
const back = (await call(b, "/api/teams/switch", { method: "POST", cookie: cookieB, json: { origin: a } })).data.url;
assert.equal(new URL(back).origin, a);
await call(b, `/api/teams?${new URLSearchParams({ origin: a })}`, { method: "DELETE", cookie: cookieB });
assert.deepEqual((await call(b, "/api/teams", { cookie: cookieB })).data.teams, []);

await call(b, `/api/admin/allowed/${encodeURIComponent(email)}`, { method: "DELETE", cookie: adminB });
const revoked = await call(b, "/auth/team-session", { method: "POST", cookie: cookieB, json: handoff });
await call(b, "/auth/dev-login", { method: "POST", cookie: revoked.cookie, json: { email, team: revoked.data.login }, status: 403 });
assert.equal((await call(a, "/api/me", { cookie: cookieA })).data.email, email);
console.log("Team switch checks passed");
