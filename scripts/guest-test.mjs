// 外部ゲストの結合テスト（招待・受け取り・「脱出テスト」・外す）。DEV_LOGIN=true の開発サーバーに対して実行する。
//   BASE_URL=http://localhost:5173 [WRANGLER_CWD=<開発サーバーのフォルダ>] node scripts/guest-test.mjs
// WRANGLER_CWD を指定すると、期限切れ（ローカルの D1 の時刻を書き換える）も確かめる。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const run = randomUUID().slice(0, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
const ws = base.replace("http", "ws");

async function call(path, { method = "GET", cookie = "", json, expect, form } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { cookie, ...(form ? {} : { "content-type": "application/json" }), "x-kumo-locale": "ja", origin: base },
    body: form ?? (json === undefined ? undefined : JSON.stringify(json)),
    redirect: "manual",
  });
  const data = await response.json().catch(() => null);
  if (expect !== undefined) assert.equal(response.status, expect, `${method} ${path}: ${JSON.stringify(data)}`);
  else assert(response.ok, `${method} ${path} returned ${response.status}: ${JSON.stringify(data)}`);
  return { data, cookie: cookieOf(response), response };
}
const login = (email, name) => call("/auth/dev-login", { method: "POST", json: { email, name } });

/** 部屋につなぐ（拒否されたら null）。届いたメッセージと、切られたときのコードをためる */
function connect(path, cookie) {
  return new Promise((resolve) => {
    const sock = new WebSocket(`${ws}${path}`, { headers: { cookie } });
    const inbox = [];
    const state = { closed: null };
    sock.addEventListener("message", (ev) => inbox.push(JSON.parse(ev.data)));
    sock.addEventListener("close", (ev) => (state.closed = ev.code));
    sock.addEventListener("open", () => resolve({ sock, inbox, state, send: (m) => sock.send(JSON.stringify(m)) }), { once: true });
    sock.addEventListener("error", () => resolve(null), { once: true });
  });
}
async function waitFor(pred, label, ms = 5000) {
  for (let i = 0; i < ms / 50; i++) {
    if (pred()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---- 準備: 管理者・チャンネルを作るメンバー・ほかのメンバー ----
const admin = await login("admin@example.com", "管理 者");
const A = admin.cookie;
const ownerEmail = `owner-${run}@example.com`;
const otherEmail = `other-${run}@example.com`;
await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: [ownerEmail, otherEmail], role: "member" } });
const owner = await login(ownerEmail, `持ち主 ${run}`);
const O = owner.cookie;
const other = await login(otherEmail, `ほか ${run}`);
const X = other.cookie;
const saved = (await call("/api/admin/guests", { cookie: A })).data.settings;
const settings = { enabled: true, inviters: "owners", maxGuests: 100, allowDomains: [], denyDomains: ["blocked.example"] };
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: settings });

const priv = (await call("/api/chat/channels", { method: "POST", cookie: O, json: { name: `社外-${run}`, private: true, members: [other.data.user.id] } })).data;
const pub = (await call("/api/chat/channels", { method: "POST", cookie: O, json: { name: `社内-${run}` } })).data;
const secretWord = `機密${run}`;
const doc = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "doc", title: `${secretWord} 計画` } })).data;

// ---- 1. チャンネルの「外部ゲスト可」: 非公開だけ・持ち主だけ ----
await call(`/api/chat/channels/${pub.id}`, { method: "PATCH", cookie: O, json: { guests: true }, expect: 400 });
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: X, json: { guests: true }, expect: 403 });
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: `g-${run}@outside.example`, days: 30 }, expect: 400 });
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: O, json: { guests: true } });
assert.equal((await call(`/api/chat/channels/${priv.id}`, { cookie: O })).data.canInviteGuests, true);
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: O, json: { private: false }, expect: 400 });
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: O, json: { everyone: true }, expect: 400 });

// ---- 2. 招待を作る: 持ち主だけ・メンバーや拒否したドメインは不可 ----
const guestEmail = `g-${run}@outside.example`;
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: X, json: { email: guestEmail, days: 30 }, expect: 403 });
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: otherEmail, days: 30 }, expect: 400 });
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: `x@blocked.example`, days: 30 }, expect: 400 });
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: "not-an-email", days: 30 }, expect: 400 });
const inv = (await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: guestEmail.toUpperCase(), days: 30 } })).data;
const token = inv.url.split("/auth/invite/")[1];
assert.match(token, /^[A-Za-z0-9_-]{43}$/);
const list = (await call(`/api/chat/channels/${priv.id}/invites`, { cookie: O })).data;
assert.equal(list[0].email, guestEmail);
assert(!JSON.stringify(list).includes(token), "the token is shown only once");

// ---- 3. 招待のリンク: URL からクッキーへ・違うアカウントでは受け取れない・1 回だけ ----
const bad = await fetch(`${base}/auth/invite/${"x".repeat(43)}`, { redirect: "manual" });
assert.equal(bad.headers.get("location"), "/login?error=invite_invalid");
const open = await fetch(`${base}/auth/invite/${token}`, { redirect: "manual" });
assert.equal(open.headers.get("location"), "/login?invite=1");
assert.equal(open.headers.get("referrer-policy"), "no-referrer");
const setCookie = open.headers.getSetCookie().find((c) => c.startsWith("kumo_invite="));
assert(setCookie && /HttpOnly/i.test(setCookie) && /Path=\/auth/i.test(setCookie), setCookie);
const IC = setCookie.split(";")[0];
const info = (await call("/auth/invite-info", { cookie: IC })).data.invite;
assert.equal(info.channel, priv.name);
assert(!info.email.includes(`g-${run}`), "the invited address is masked");
await call("/auth/dev-login", { method: "POST", cookie: IC, json: { email: `someone-${run}@outside.example` }, expect: 403 });
const accepted = await call("/auth/dev-login", { method: "POST", cookie: IC, json: { email: guestEmail, name: `ゲスト ${run}` } });
assert.equal(accepted.data.user.role, "guest");
assert.equal(accepted.data.pageId, priv.id);
const G = accepted.cookie.split("; ").filter((c) => c.startsWith("kumo_session=")).join("; ");
const guestId = accepted.data.user.id;
assert.equal((await fetch(`${base}/auth/invite/${token}`, { redirect: "manual" })).headers.get("location"), "/login?error=invite_invalid");
await call("/auth/dev-login", { method: "POST", cookie: IC, json: { email: guestEmail }, expect: 403 });

// ---- 4. 脱出テスト: ゲストは許可した API だけ ----
assert.equal((await call("/api/me", { cookie: G })).data.role, "guest");
const overview = (await call("/api/chat/overview", { cookie: G })).data;
assert.deepEqual(overview.conversations.map((c) => c.id), [priv.id]);
const detail = (await call(`/api/chat/channels/${priv.id}`, { cookie: G })).data;
assert.deepEqual([detail.owner, detail.canInviteGuests, detail.access], [false, false, "edit"]);
await call(`/api/chat/channels/${pub.id}`, { cookie: G, expect: 404 });
await call(`/api/chat/channels/${doc.id}`, { cookie: G, expect: 404 });
const users = (await call("/api/users", { cookie: G })).data;
assert.deepEqual(users.map((u) => u.id).sort(), [owner.data.user.id, other.data.user.id, guestId].sort(), "only people in the guest's channels");
assert(users.every((u) => u.id === guestId || u.email === ""), "no other people's email addresses");
const forbidden = [
  ["GET", "/api/pages"],
  ["GET", `/api/pages/${doc.id}`],
  ["GET", `/api/pages/${priv.id}`],
  ["POST", "/api/pages"],
  ["GET", `/api/search?q=${encodeURIComponent(secretWord)}`],
  ["GET", "/api/recents"],
  ["GET", "/api/templates"],
  ["GET", "/api/chat/browse"],
  ["POST", "/api/chat/channels"],
  ["POST", "/api/chat/dms"],
  ["PATCH", `/api/chat/channels/${priv.id}`],
  ["POST", `/api/chat/channels/${priv.id}/members`],
  ["DELETE", `/api/chat/channels/${priv.id}/members/${other.data.user.id}`],
  ["POST", `/api/chat/channels/${priv.id}/leave`],
  ["POST", `/api/chat/channels/${pub.id}/join`],
  ["GET", `/api/chat/channels/${priv.id}/invites`],
  ["POST", `/api/chat/channels/${priv.id}/invites`],
  ["GET", "/api/captures?source=chat"],
  ["POST", "/api/captures"],
  ["GET", "/api/admin/guests"],
  ["GET", "/api/admin/allowed"],
  ["GET", "/api/teams"],
  ["POST", "/api/teams/switch"],
  ["GET", "/api/ai/connections"],
  ["POST", "/api/knowledge/tokens"],
  ["GET", "/api/tasks/mine"],
  ["GET", "/api/api/me"],
  ["GET", "/api//pages"],
  ["GET", "/api/chat/channels/x%2F..%2F..%2Fpages"],
];
for (const [method, path] of forbidden) {
  const r = await fetch(base + path, { method, headers: { cookie: G, "content-type": "application/json", origin: base }, body: method === "GET" ? undefined : "{}" });
  assert(r.status === 403 || r.status === 404, `${method} ${path} must be closed to guests (got ${r.status})`);
}
assert.equal((await fetch(`${base}/oauth/authorize`, { headers: { cookie: G }, redirect: "manual" })).status, 403, "guests cannot connect AI tools");
await call("/api/notifications", { cookie: G });

// ---- 5. WebSocket: 参加しているチャンネルだけ。ピン留めはできない ----
const g = await connect(`/parties/chat-room/${priv.id}`, G);
assert(g, "the guest can open the channel");
await waitFor(() => g.inbox.some((m) => m.t === "init"), "guest init");
assert.equal(await connect(`/parties/chat-room/${pub.id}`, G), null, "no other channels");
assert.equal(await connect(`/parties/doc-room/${doc.id}`, G), null, "no documents");
const o = await connect(`/parties/chat-room/${priv.id}`, O);
await waitFor(() => o.inbox.some((m) => m.t === "init"), "owner init");
g.send({ t: "send", id: "g1", body: "はじめまして" });
await waitFor(() => o.inbox.some((m) => m.t === "msg" && m.message.id === "g1"), "guest message reaches members");
const gSeq = o.inbox.find((m) => m.t === "msg" && m.message.id === "g1").message.seq;
g.send({ t: "pin", seq: gSeq });
await waitFor(() => g.inbox.some((m) => m.t === "error" && m.message === "forbidden"), "guests cannot pin");
o.send({ t: "send", id: "o1", body: `<@${guestId}> ようこそ` });
await waitFor(() => g.inbox.some((m) => m.t === "msg" && m.message.id === "o1"), "members' messages reach the guest");
await sleep(500);
const gNotes = (await call("/api/notifications", { cookie: G })).data;
const mention = gNotes.find((n) => n.pageId === priv.id && n.kind === "mention");
assert(mention, "the guest gets mentions");
assert.equal(mention.actor.email, "", "no member email in the guest's notifications");

// ---- 6. ハブ: ゲストにはワークスペース全体の知らせ・閲覧中のページを送らない ----
const hub = await connect("/parties/workspace-hub/main", G);
assert(hub, "the guest can use the hub");
await waitFor(() => hub.inbox.some((m) => m.type === "presence"), "presence");
const presence = hub.inbox.filter((m) => m.type === "presence").at(-1);
assert.deepEqual(Object.keys(presence.viewers), ["__online__"], "guests never see who views which page");
const ownerHub = await connect("/parties/workspace-hub/main", O);
ownerHub.send({ type: "presence", pageId: doc.id });
await call("/api/pages", { method: "POST", cookie: A, json: { type: "doc", title: `hub-${run}` } });
await sleep(800);
assert(!hub.inbox.some((m) => m.type === "pages"), "workspace-wide events never reach guests");
assert(hub.inbox.filter((m) => m.type === "presence").every((m) => Object.keys(m.viewers).length === 1));

// ---- 7. ファイル: チャットの添付はチャンネルを見られる人にだけ ----
const upload = async (cookie, channel, expect) => {
  const form = new FormData();
  form.append("file", new Blob([`secret-${run}`], { type: "text/plain" }), "memo.txt");
  return (await call(`/api/files${channel ? `?channel=${channel}` : ""}`, { method: "POST", cookie, form, expect })).data;
};
const pubFile = await upload(O, pub.id);
const privFile = await upload(O, priv.id);
assert.equal((await fetch(base + pubFile.url, { headers: { cookie: G } })).status, 404, "files of other channels are hidden");
assert.equal((await fetch(base + privFile.url, { headers: { cookie: G } })).status, 200);
assert.equal((await fetch(base + privFile.url)).status, 404, "channel files need a login");
await upload(G, null, 403);
await upload(G, pub.id, 403);
await upload(G, priv.id);

// ---- 8. メンバーの側: ゲストとは DM できず、ほかのチャンネルに足せない ----
await call("/api/chat/dms", { method: "POST", cookie: O, json: { userIds: [guestId] }, expect: 400 });
const add = (await call(`/api/chat/channels/${pub.id}/members`, { method: "POST", cookie: O, json: { userIds: [guestId] } })).data;
assert.deepEqual(add.skipped, [guestId]);
assert(!(await call("/api/admin/guests", { cookie: A })).data.guests.some((x) => x.id === guestId));
await call(`/api/chat/channels/${priv.id}/members`, { method: "POST", cookie: O, json: { userIds: [admin.data.user.id] } });
assert.equal((await call("/api/admin/guests", { cookie: A })).data.guests.find((x) => x.id === guestId)?.channels[0]?.id, priv.id);

// ---- 9. 人数の上限 ----
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: { ...settings, maxGuests: 1 } });
await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email: `g2-${run}@outside.example`, days: 7 }, expect: 400 });
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: settings });

// ---- 10. 外す: 接続はすぐ切れ、ログインも添付も使えなくなる ----
await call(`/api/chat/channels/${priv.id}/members/${guestId}`, { method: "DELETE", cookie: O });
await waitFor(() => g.state.closed !== null, "the guest's channel connection closes at once", 3000);
await waitFor(() => hub.state.closed !== null, "the guest's hub connection closes at once", 3000);
await call("/api/me", { cookie: G, expect: 401 });
assert.equal((await fetch(base + privFile.url, { headers: { cookie: G } })).status, 404);
assert(!(await call(`/api/chat/channels/${priv.id}/members`, { cookie: O })).data.members.includes(guestId));

// ---- 11. もう一度招待 → ゲスト可をやめると全員外れ、使われていない招待も取り消される ----
const again = async (email) => {
  const r = (await call(`/api/chat/channels/${priv.id}/invites`, { method: "POST", cookie: O, json: { email, days: null } })).data;
  const t = r.url.split("/auth/invite/")[1];
  const c = (await fetch(`${base}/auth/invite/${t}`, { redirect: "manual" })).headers.getSetCookie().find((x) => x.startsWith("kumo_invite=")).split(";")[0];
  return { token: t, cookie: c };
};
const second = await again(guestEmail);
const back = await call("/auth/dev-login", { method: "POST", cookie: second.cookie, json: { email: guestEmail } });
const G2 = back.cookie.split("; ").filter((c) => c.startsWith("kumo_session=")).join("; ");
assert.equal((await call("/api/me", { cookie: G2 })).data.role, "guest");
const pending = await again(`g3-${run}@outside.example`);
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: O, json: { guests: false } });
await call("/api/me", { cookie: G2, expect: 401 });
assert.equal((await fetch(`${base}/auth/invite/${pending.token}`, { redirect: "manual" })).headers.get("location"), "/login?error=invite_invalid");

// ---- 12. 機能をオフにすると、ゲストは使えない ----
await call(`/api/chat/channels/${priv.id}`, { method: "PATCH", cookie: O, json: { guests: true } });
const third = await again(guestEmail);
const back3 = await call("/auth/dev-login", { method: "POST", cookie: third.cookie, json: { email: guestEmail } });
const G3 = back3.cookie.split("; ").filter((c) => c.startsWith("kumo_session=")).join("; ");
await call("/api/me", { cookie: G3 });
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: { ...settings, enabled: false } });
await call("/api/me", { cookie: G3, expect: 401 });
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: settings });
await call("/api/me", { cookie: G3 });

// ---- 13. 期限切れ（WRANGLER_CWD を指定したときだけ。ローカルの D1 を書き換える） ----
if (process.env.WRANGLER_CWD) {
  const sql = (command) => execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--command", command], { cwd: process.env.WRANGLER_CWD, stdio: "pipe" });
  sql(`UPDATE guest_channels SET expires_at = 1 WHERE user_id = '${guestId}'`);
  await call("/api/me", { cookie: G3, expect: 401 });
  const late = await again(`g4-${run}@outside.example`);
  sql(`UPDATE guest_invites SET expires_at = 1 WHERE token_hash IS NOT NULL AND email = 'g4-${run}@outside.example'`);
  assert.equal((await fetch(`${base}/auth/invite/${late.token}`, { redirect: "manual" })).headers.get("location"), "/login?error=invite_invalid");
}

// 後片付け
for (const s of [o, ownerHub]) s?.sock.close();
await call("/api/admin/guests/settings", { method: "PUT", cookie: A, json: saved });
for (const id of [priv.id, pub.id, doc.id]) {
  await call(`/api/pages/${id}`, { method: "DELETE", cookie: A });
  await call(`/api/pages/${id}/permanent`, { method: "DELETE", cookie: A });
}
console.log("guest-test: ok");
