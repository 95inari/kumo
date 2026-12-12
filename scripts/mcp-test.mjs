// End-to-end against a local Worker with DEV_LOGIN=true, using the SDK's actual HTTP transport.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
assert.equal((await (await fetch(base + "/auth/config")).json()).devLogin, true);
const run = randomUUID();
const memberEmail = `mcp-${run}@example.com`;
const accept = "application/json, text/event-stream";
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
async function api(path, { method = "GET", cookie = "", json } = {}) {
  const response = await fetch(base + path, { method, headers: { cookie, "content-type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json), redirect: "manual" });
  assert(response.ok, `${method} ${path} returned ${response.status}`);
  return { data: await response.json(), cookie: cookieOf(response) };
}
const login = (email) => api("/auth/dev-login", { method: "POST", json: { email } });
const admin = await login(process.env.ADMIN_EMAIL ?? "admin@example.com");
await api("/api/admin/allowed", { method: "POST", cookie: admin.cookie, json: { emails: [memberEmail], role: "member" } });
const member = await login(memberEmail);
const endpoint = base + "/mcp";
const challenge = await fetch(endpoint, { method: "POST", headers: { accept } });
assert.equal(challenge.status, 401);
assert(challenge.headers.get("www-authenticate").includes("oauth-protected-resource"));
const resource = (await api("/.well-known/oauth-protected-resource/mcp")).data;
assert.equal(resource.resource, endpoint);
const as = (await api("/.well-known/oauth-authorization-server")).data;
const callback = "http://127.0.0.1:49152/kumo-callback";
const clientName = "Kumo integration test " + run;
const registration = await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ client_name: clientName, redirect_uris: [callback], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" }) });
assert.equal(registration.status, 201);
const { client_id } = await registration.json();
const verifier = randomBytes(32).toString("base64url");
const params = new URLSearchParams({ client_id, resource: endpoint, redirect_uri: callback, response_type: "code", state: run,
  scope: "kumo:pages offline_access", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
const authorizeUrl = as.authorization_endpoint + "?" + params;
const first = await fetch(authorizeUrl, { redirect: "manual" });
assert.equal(first.status, 302);
assert.match(first.headers.get("location"), /login\?return_to=/);
async function consent(action, account = admin, canWrite = true) {
  const start = await fetch(authorizeUrl, { headers: { cookie: account.cookie } });
  assert.equal(start.status, 200);
  assert.equal(start.headers.get("referrer-policy"), "same-origin",
    "The consent page must preserve Origin on browser form submissions");
  const handle = (await start.text()).match(/name="handle" value="([^"]+)"/)?.[1];
  assert(handle, "Consent form should have a browser-bound handle");
  const end = await fetch(as.authorization_endpoint, { method: "POST", redirect: "manual",
    headers: { cookie: account.cookie + "; " + cookieOf(start), origin: base },
    body: new URLSearchParams({ handle, action, subject: account.data.user.id, write: canWrite ? "yes" : "" }) });
  assert.equal(end.status, 303);
  const redirect = new URL(end.headers.get("location"));
  assert.equal(redirect.origin + redirect.pathname, callback);
  assert.equal(redirect.searchParams.get("state"), run);
  return redirect.searchParams;
}
assert.equal((await consent("deny")).get("error"), "access_denied");
async function exchangeCode(params) {
  const code = params.get("code");
  assert(code);
  const exchange = await fetch(as.token_endpoint, { method: "POST",
    body: new URLSearchParams({ client_id, code, code_verifier: verifier, redirect_uri: callback, resource: endpoint, grant_type: "authorization_code" }) });
  assert.equal(exchange.status, 200);
  return exchange.json();
}
const oauth = await exchangeCode(await consent("allow"));
assert(oauth.access_token && oauth.refresh_token);
console.log("✓ OAuth discovery, registration, consent and PKCE");

const connections = "/api/ai/connections";
const createToken = async (cookie, canWrite) => (await api(connections + "/tokens", { method: "POST", cookie, json: { name: "Gemini API test", canWrite } })).data;
const readerToken = await createToken(member.cookie, false);
const editorToken = await createToken(member.cookie, true);
const clients = [];
async function connect(token) {
  const client = new Client({ name: "kumo-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { authorization: "Bearer " + token } } }));
  clients.push(client);
  return client;
}
const call = async (client, name, args) => {
  const value = await client.callTool({ name, arguments: args });
  assert(!value.isError, value.content[0]?.text);
  return value.structuredContent;
};
const denied = async (client, name, args) => {
  const response = await client.callTool({ name, arguments: args }).catch(() => ({ isError: true }));
  assert(response.isError, `Expected ${name} to be unavailable`);
};

try {
  const owner = await connect(oauth.access_token);
  const reader = await connect(readerToken.token);
  const editor = await connect(editorToken.token);
  assert((await owner.listTools()).tools.some((t) => t.name === "create_page"));
  // Some clients validate `pattern` with Go RE2, which rejects \uXXXX escapes.
  const advertised = JSON.stringify((await owner.listTools()).tools.map((t) => t.inputSchema));
  assert(!/"pattern":"[^"]*\\\\u/i.test(advertised), "tool schema pattern must not contain \\u escapes");
  assert((await reader.listTools()).tools.every((t) => t.annotations.readOnlyHint));
  const noteArgs = { title: "Minutes " + run, content: "# Decisions\n- Record the launch date", requestId: randomUUID() };
  const note = await call(owner, "create_page", noteArgs);
  assert.equal((await call(owner, "create_page", noteArgs)).id, note.id);
  const changes = { id: note.id, content: "- [ ] Send invitations", requestId: randomUUID() };
  await Promise.all([call(editor, "append_to_page", changes), call(editor, "append_to_page", changes)]);
  const noteText = (await call(reader, "fetch", { id: note.id })).text;
  assert(noteText.includes("# Decisions") && noteText.includes("- [ ] Send invitations") && noteText.split("Send invitations").length === 2);
  const fix = { id: note.id, requestId: randomUUID(), before: "launch date", after: "release date" };
  await call(editor, "replace_text", fix);
  await call(editor, "replace_text", fix);
  await denied(editor, "replace_text", { ...fix, requestId: randomUUID() });
  assert((await call(reader, "fetch", { id: note.id })).text.includes("- Record the release date"));
  assert((await call(reader, "search", { query: "Send invitations" })).results.some((p) => p.id === note.id));
  await denied(reader, "append_to_page", changes);

  const db = await call(owner, "create_page", { title: "Tasks", parentId: note.id, kind: "task_database", requestId: randomUUID() });
  const cols = (await call(owner, "fetch", { id: db.id })).columns;
  const col = (type) => cols.find((p) => p.type === type);
  const task = await call(owner, "create_page", { title: "Book room", requestId: randomUUID(), parentId: db.id, fields: [
    { property: col("person").id, value: memberEmail }, { property: col("date").id, value: "2026-12-07" },
  ] });
  await call(editor, "update_page", { id: task.id, fields: [{ property: col("status").id, value: col("status").options[1].name }] });
  const fields = (await call(reader, "fetch", { id: task.id })).fields;
  assert.equal(fields.find((f) => f.type === "date").value.start, "2026-12-07");
  assert.deepEqual(fields.find((f) => f.type === "person").value, [member.data.user.id]);
  assert.equal(fields.find((f) => f.type === "status").value, col("status").options[1].id);
  assert((await api("/api/tasks/mine", { cookie: member.cookie })).data.tasks.some((p) => p.id === task.id));
  assert((await call(reader, "list_pages", { parentId: db.id })).results.some((p) => p.id === task.id));
  console.log("✓ Cross-client notes, retry-safe appends, task fields and My tasks");

  await api(`/api/pages/${task.id}/permissions`, { method: "PUT", cookie: admin.cookie,
    json: { restricted: true, defaultAccess: "none", permissions: [] } });
  assert(!(await call(editor, "list_pages", { parentId: db.id })).results.some((p) => p.id === task.id));
  await denied(editor, "fetch", { id: task.id });
  await api(`/api/pages/${note.id}/permissions`, { method: "PUT", cookie: admin.cookie,
    json: { restricted: true, defaultAccess: "view", permissions: [] } });
  await denied(editor, "append_to_page", { ...changes, requestId: randomUUID() });
  await denied(editor, "create_page", { title: "Read-only parent", parentId: db.id, requestId: randomUUID() });
  assert(!(await call(editor, "search", { query: "Book room" })).results.some((p) => p.id === task.id));
  await api(`/api/pages/${note.id}`, { method: "DELETE", cookie: admin.cookie });
  await denied(owner, "fetch", { id: task.id });
  console.log("✓ Per-page access, inheritance, scoped tokens and archived pages");

  await api(`${connections}/token/${readerToken.id}`, { method: "DELETE", cookie: member.cookie });
  const grants = (await api(connections, { cookie: admin.cookie })).data.connections;
  const grant = grants.find((g) => g.kind === "oauth" && g.name === clientName);
  assert(grant);
  await api(`${connections}/oauth/${grant.id}`, { method: "DELETE", cookie: admin.cookie });
  for (const token of [readerToken.token, oauth.access_token]) {
    assert.equal((await fetch(endpoint, { method: "POST", headers: { accept, authorization: "Bearer " + token } })).status, 401);
  }
  console.log("✓ Token and OAuth grant revocation");

  const memberOAuth = await exchangeCode(await consent("allow", member, false));
  const oauthReader = await connect(memberOAuth.access_token);
  assert((await oauthReader.listTools()).tools.every((t) => t.annotations.readOnlyHint));
  await api(`/api/admin/allowed/${encodeURIComponent(memberEmail)}`, { cookie: admin.cookie, method: "DELETE" });
  await api("/api/admin/allowed", { method: "POST", cookie: admin.cookie, json: { emails: [memberEmail], role: "member" } });
  for (const token of [editorToken.token, memberOAuth.access_token]) {
    assert.equal((await fetch(endpoint, { method: "POST", headers: { accept, authorization: "Bearer " + token } })).status, 401);
  }
  console.log("✓ Removing and re-inviting a member keeps old credentials revoked");
} finally {
  await Promise.all(clients.map((client) => client.close()));
}
