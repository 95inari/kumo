// 独立したローカルの開発サーバーで実行する。DEV_LOGIN=true と D1 マイグレーションが必要。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const email = `workspace-${randomUUID()}@example.com`;

function cookie(response, name) {
  return response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))?.split(";")[0];
}

async function request(path, { method = "GET", auth = "", json, form, status = 200, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method, redirect: "manual", headers: { cookie: auth, origin: base, ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: form ?? (json === undefined ? undefined : JSON.stringify(json)),
  });
  const content = await response.text();
  assert.equal(response.status, status, `${method} ${path}: ${content.slice(0, 500)}`);
  return { response, content, data: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(content) : undefined };
}

function connected(path, auth) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace(/^http/, "ws") + path, { headers: { cookie: auth, origin: base } });
    const timer = setTimeout(() => { ws.close(); reject(new Error(`Timeout ${path}`)); }, 5000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(ws); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error(`Connection failed ${path}`)); }, { once: true });
  });
}

const login = (address) => request("/auth/dev-login", { method: "POST", json: { email: address } });
const owner = await login("admin@example.com");
const rootAuth = cookie(owner.response, "kumo_session");
await request("/api/admin/allowed", { method: "POST", auth: rootAuth, json: { email } });
const outsider = cookie((await login(email)).response, "kumo_session");

const creation = { method: "POST", auth: rootAuth, json: { name: "設計チーム", requestId: randomUUID() }, status: 201 };
await request("/api/teams", { ...creation, auth: "", status: 401 });
await request("/api/teams", { ...creation, json: { ...creation.json, name: "   " }, status: 400 });
const team = await request("/api/teams", creation);
const { id, name, url } = team.data;
const mount = `/w/${id}`;
assert.equal(url, `${mount}/`);
const admin = cookie(team.response, `kumo_session_${id}`);
assert(admin);
const retried = await request("/api/teams", { ...creation, auth: `${rootAuth}; ${admin}` });
assert.equal(retried.data.id, id);
assert.equal(cookie(retried.response, `kumo_session_${id}`), undefined);
assert.equal((await request(`${mount}/auth/config`)).data.teamName, name);
assert((await request(url)).content.includes('id="root"'));
assert.equal((await request(`${mount}/api/me`, { auth: admin })).data.role, "admin");
await request(`${mount}/api/me`, { auth: rootAuth, status: 401 });
await request("/api/me", { auth: admin, status: 401 });
assert.equal((await request(`${mount}/api/teams`, { auth: admin })).data.workspaces[0].id, null);
const back = await request(`${mount}/api/teams/enter`, { method: "POST", auth: `${admin}; ${rootAuth}`, json: { id: null } });
assert.equal(back.data.url, "/");

const otherTeam = await request(`${mount}/api/teams`, { ...creation, auth: admin, json: { name: "制作チーム", requestId: randomUUID() } });
const otherMount = `/w/${otherTeam.data.id}`;
const otherAdmin = cookie(otherTeam.response, `kumo_session_${otherTeam.data.id}`);
assert(otherAdmin);
assert(!(await request("/api/teams", { auth: outsider })).data.workspaces.some((item) => item.id === id));
await request("/api/teams/enter", { method: "POST", auth: outsider, json: { id }, status: 403 });
await request(`${mount}/api/admin/allowed`, { method: "POST", auth: admin, json: { email } });
assert((await request("/api/teams", { auth: outsider })).data.workspaces.some((item) => item.id === id));
const joined = await request("/api/teams/enter", { method: "POST", auth: outsider, json: { id } });
const member = cookie(joined.response, `kumo_session_${id}`);
assert(member);
assert.equal((await request(`${mount}/api/me`, { auth: member })).data.role, "member");
await request(`${mount}/api/admin/allowed`, { auth: member, status: 403 });

const groups = `${mount}/api/admin/groups`;
const memberId = (await request(`${mount}/api/me`, { auth: member })).data.id;
const groupName = `Design-${id}`;
await request(groups, { auth: member, status: 403 });
await request(groups, { method: "POST", auth: admin, json: { name: "   " }, status: 400 });
const group = (await request(groups, { method: "POST", auth: admin, json: { name: groupName }, status: 201 })).data;
await request(groups, { method: "POST", auth: admin, json: { name: groupName.toLowerCase() }, status: 409 });
assert(!(await request("/api/admin/groups", { auth: rootAuth })).data.some((item) => item.id === group.id));
assert(!(await request(`${otherMount}/api/admin/groups`, { auth: otherAdmin })).data.some((item) => item.id === group.id));
const memberPath = `${groups}/${group.id}/members/${memberId}`;
await request(memberPath, { method: "PUT", auth: member, status: 403 });
await request(`${groups}/${group.id}/members/unknown`, { method: "PUT", auth: admin, status: 404 });
await request(memberPath, { method: "PUT", auth: admin });
await request(memberPath, { method: "PUT", auth: admin });
await request(`${groups}/${group.id}`, { method: "PATCH", auth: admin, json: { name: "アート" } });
assert.deepEqual((await request(groups, { auth: admin })).data, [{ id: group.id, name: "アート", memberIds: [memberId] }]);
await request(memberPath, { method: "DELETE", auth: admin });
assert.deepEqual((await request(groups, { auth: admin })).data[0].memberIds, []);
await request(`${groups}/${group.id}`, { method: "DELETE", auth: admin });
assert.deepEqual((await request(groups, { auth: admin })).data, []);

const doc = (await request(`${mount}/api/pages`, { method: "POST", auth: admin, json: { title: `設計資料 ${id}` }, status: 201 })).data;
for (const [prefix, auth] of [["", rootAuth], [otherMount, otherAdmin]]) {
  const pages = await request(`${prefix}/api/pages`, { auth });
  assert(!pages.data.pages.some((page) => page.id === doc.id));
  await request(`${prefix}/api/pages/${doc.id}`, { auth, status: 404 });
}
await request(`${mount}/api/pages/${doc.id}/versions`, { auth: admin });

const upload = new FormData();
upload.append("file", new Blob(["workspace test"], { type: "text/plain" }), "sample.txt");
const asset = (await request(`${mount}/api/files`, { method: "POST", auth: admin, form: upload })).data;
assert(asset.url.startsWith(`${mount}/files/`));
assert.equal((await request(asset.url)).content, "workspace test");
const key = asset.url.slice(`${mount}/files/`.length);
await request(`/files/workspaces/${id}/${key}`, { status: 404 });
await request(`${otherMount}/files/${key}`, { status: 404 });

const channel = (await request(`${mount}/api/chat/channels`, { method: "POST", auth: admin, json: { name: "設計連絡" }, status: 201 })).data;
const ws = await connected(`${mount}/parties/chat-room/${channel.id}`, admin);
try {
  const saved = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Message not received")), 5000);
    ws.addEventListener("message", (event) => {
      const result = JSON.parse(event.data);
      if (result.t === "msg") { clearTimeout(timer); resolve(result.message); }
    });
  });
  ws.send(JSON.stringify({ t: "send", id: randomUUID(), body: `設計連絡 ${id}` }));
  assert.equal((await saved).body, `設計連絡 ${id}`);
} finally {
  ws.close();
}

const resource = (await request(`/.well-known/oauth-protected-resource${mount}/mcp`)).data;
assert.equal(resource.resource, `${base}${mount}/mcp`);
assert.equal(resource.authorization_servers[0], `${base}${mount}`);
const authorization = (await request(`/.well-known/oauth-authorization-server${mount}`)).data;
assert.equal(authorization.authorization_endpoint, `${base}${mount}/oauth/authorize`);
const token = (await request(`${mount}/api/ai/connections/tokens`, { method: "POST", auth: admin, json: { name: "Workspace test", canWrite: false }, status: 201 })).data.token;
const rpc = { jsonrpc: "2.0", method: "initialize", id: 1, params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
const authHeaders = { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" };
assert((await request(`${mount}/mcp`, { method: "POST", json: rpc, headers: authHeaders })).data.result);
await request(`${otherMount}/mcp`, { method: "POST", json: rpc, headers: authHeaders, status: 401 });

await request(`${mount}/api/admin/domains`, { method: "POST", auth: admin, json: { domain: "example.com", role: "member" } });
const hub = await connected(`${mount}/parties/workspace-hub/main`, member);
try {
  const closed = new Promise((resolve) => hub.addEventListener("close", (event) => resolve(event.code), { once: true }));
  await request(`${mount}/api/admin/allowed/${encodeURIComponent(email)}`, { method: "DELETE", auth: admin });
  const code = await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2500, null))]);
  assert.equal(code, 4003);
} finally {
  hub.close();
}
await request(`${mount}/api/me`, { auth: member, status: 401 });
await request("/api/teams/enter", { method: "POST", auth: outsider, json: { id }, status: 403 });
assert.equal((await request("/api/me", { auth: outsider })).data.email, email);

console.log("Workspace creation, membership, data and resource isolation verified");
