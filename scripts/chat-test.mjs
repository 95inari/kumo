// チャンネル（ChatRoom）の結合テスト。DEV_LOGIN=true の開発サーバーに対して実行する。
//   BASE_URL=http://localhost:5173 node scripts/chat-test.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const run = randomUUID().slice(0, 8);
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", cookie = "", json, expect } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { cookie, "content-type": "application/json", "x-kumo-locale": "ja", origin: base },
    body: json === undefined ? undefined : JSON.stringify(json),
    redirect: "manual",
  });
  const data = await response.json().catch(() => null);
  if (expect !== undefined) assert.equal(response.status, expect, `${method} ${path}: ${JSON.stringify(data)}`);
  else assert(response.ok, `${method} ${path} returned ${response.status}: ${JSON.stringify(data)}`);
  return { data, cookie: cookieOf(response) };
}
const login = (email, name) => call("/auth/dev-login", { method: "POST", json: { email, name } });

/** つなげるかどうか（拒否されたら false） */
function canConnect(path, cookie) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}${path}`, { headers: { cookie } });
    ws.addEventListener("open", () => (ws.close(), resolve(true)), { once: true });
    ws.addEventListener("error", () => resolve(false), { once: true });
  });
}

/** 部屋につなぎ、届いたメッセージを順にためる */
async function connect(pageId, cookie) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/parties/chat-room/${pageId}`, { headers: { cookie } });
  const inbox = [];
  ws.addEventListener("message", (ev) => inbox.push(JSON.parse(ev.data)));
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const next = async (pred, label) => {
    for (let i = 0; i < 100; i++) {
      const at = inbox.findIndex(pred);
      if (at >= 0) return inbox.splice(at, 1)[0];
      await sleep(50);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  return { ws, next, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
}

const admin = await login("admin@example.com", "管理 者");
const A = admin.cookie;
const adminId = admin.data.user.id;
const memberEmail = `chat-${run}@example.com`;
const viewerEmail = `chatview-${run}@example.com`;
await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: [memberEmail, viewerEmail], role: "member" } });
const member = await login(memberEmail, `佐藤 ${run}`);
const M = member.cookie;
const memberId = member.data.user.id;
const viewer = await login(viewerEmail, `閲覧 ${run}`);

const channel = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "chat", title: `開発-${run}` } })).data;
assert.equal(channel.type, "chat");

// 1. つなぐと最初の状態が届く
const a = await connect(channel.id, A);
const m = await connect(channel.id, M);
const initA = await a.next((x) => x.t === "init", "init");
assert.equal(initA.access, "full");
assert.deepEqual(initA.messages, []);
await m.next((x) => x.t === "init", "init (member)");

// 2. 送ると全員に届く。メンションは通知になる
const word = `検索語${run}`;
a.send({ t: "send", id: "c1", body: `<@${memberId}> ログイン画面の件、${word} を見てください` });
const first = (await m.next((x) => x.t === "msg" && x.message.id === "c1", "first message")).message;
assert.equal(first.userId, adminId);
assert.equal(first.parent, null);
await a.next((x) => x.t === "msg" && x.message.id === "c1", "echo");
// 同じ ID で送り直しても増えない
a.send({ t: "send", id: "c1", body: "dup" });
const dup = (await a.next((x) => x.t === "msg" && x.message.id === "c1", "dup echo")).message;
assert.equal(dup.seq, first.seq);
await sleep(400);
const memberInbox = (await call("/api/notifications", { cookie: M })).data;
const mention = memberInbox.find((n) => n.pageId === channel.id && n.kind === "mention");
assert(mention, "the mentioned member gets a notification");
assert.equal(mention.anchor, String(first.seq));
assert.match(mention.body, new RegExp(`@佐藤 ${run}`));

// 3. 未読（相手には未読・メンション 1、送った本人は既読）
const unreadM = (await call("/api/chat/unread", { cookie: M })).data.find((u) => u.pageId === channel.id);
assert.deepEqual({ unread: unreadM.unread, mentions: unreadM.mentions }, { unread: true, mentions: 1 });
const unreadA = (await call("/api/chat/unread", { cookie: A })).data.find((u) => u.pageId === channel.id);
assert.equal(unreadA.unread, false);
m.send({ t: "read", seq: first.seq });
await sleep(400);
const afterRead = (await call("/api/chat/unread", { cookie: M })).data.find((u) => u.pageId === channel.id);
assert.deepEqual({ unread: afterRead.unread, mentions: afterRead.mentions }, { unread: false, mentions: 0 });

// 4. スレッドの返信（親の返信数が増え、親の投稿者に通知）
m.send({ t: "send", id: "r1", body: "確認します", parent: first.seq });
const reply = (await a.next((x) => x.t === "msg" && x.message.id === "r1", "reply")).message;
assert.equal(reply.parent, first.seq);
const parentUpdate = (await a.next((x) => x.t === "msg" && x.message.seq === first.seq && x.message.replyCount === 1, "parent update")).message;
assert.deepEqual(parentUpdate.replyUsers, [memberId]);
await sleep(400);
const replyNote = (await call("/api/notifications", { cookie: A })).data.find((n) => n.pageId === channel.id && n.kind === "reply");
assert.equal(replyNote?.anchor, `${first.seq}/${reply.seq}`);
a.send({ t: "history", parent: first.seq });
const thread = await a.next((x) => x.t === "history" && x.parent === first.seq, "thread");
assert.deepEqual(thread.messages.map((x) => x.seq), [first.seq, reply.seq]);

// 5. リアクション（もう一度押すと外れる）・編集・削除
m.send({ t: "react", seq: first.seq, emoji: "👍" });
const reacted = (await a.next((x) => x.t === "msg" && x.message.seq === first.seq && x.message.reactions.length === 1, "reaction")).message;
assert.deepEqual(reacted.reactions, [{ emoji: "👍", users: [memberId] }]);
m.send({ t: "react", seq: first.seq, emoji: "👍" });
await a.next((x) => x.t === "msg" && x.message.seq === first.seq && x.message.reactions.length === 0, "reaction removed");
m.send({ t: "edit", seq: first.seq, body: "人のメッセージは直せない" });
assert.equal((await m.next((x) => x.t === "error", "edit forbidden")).message, "forbidden");
a.send({ t: "edit", seq: first.seq, body: `<@${memberId}> ${word} を見てください（修正）` });
const edited = (await m.next((x) => x.t === "msg" && x.message.seq === first.seq && x.message.editedAt, "edit")).message;
assert.match(edited.body, /修正/);
a.send({ t: "send", id: "c2", body: "消すメッセージ" });
const doomed = (await a.next((x) => x.t === "msg" && x.message.id === "c2", "c2")).message;
a.send({ t: "delete", seq: doomed.seq });
const deleted = (await m.next((x) => x.t === "msg" && x.message.seq === doomed.seq && x.message.deleted, "delete")).message;
assert.equal(deleted.body, "");

// 6. 検索（メッセージに飛べる番号つき）
await sleep(300);
const hits = (await call(`/api/search?q=${encodeURIComponent(word)}`, { cookie: M })).data;
const hit = hits.find((h) => h.id === channel.id);
assert.equal(hit?.anchor, String(first.seq));
assert.equal(hit.type, "chat");
assert(!(await call(`/api/search?q=${encodeURIComponent("消すメッセージ")}`, { cookie: M })).data.some((h) => h.id === channel.id), "deleted messages leave the index");

// 7. 古い順の読み込み・前後の読み込み
for (let i = 0; i < 55; i++) a.send({ t: "send", id: `bulk${i}`, body: `bulk ${i}` });
await a.next((x) => x.t === "msg" && x.message.id === "bulk54", "bulk");
const late = await connect(channel.id, M);
const init2 = await late.next((x) => x.t === "init", "init 2");
assert.equal(init2.messages.length, 50);
assert.equal(init2.hasMore, true);
late.send({ t: "history", before: init2.messages[0].seq });
const older = await late.next((x) => x.t === "history" && x.parent === null, "older");
assert(older.messages.some((x) => x.seq === first.seq));
late.send({ t: "history", around: first.seq });
const around = await late.next((x) => x.t === "history" && x.around === first.seq, "around");
assert(around.messages.some((x) => x.seq === first.seq));
late.close();

// 8. 権限: 閲覧だけの人は送れない。見られない人はつなげない。公開リンクではつなげない
await call(`/api/pages/${channel.id}/permissions`, { method: "PUT", cookie: A, json: { restricted: true, defaultAccess: "none", permissions: [{ email: viewerEmail, access: "view" }, { email: memberEmail, access: "edit" }] } });
const v = await connect(channel.id, viewer.cookie);
assert.equal((await v.next((x) => x.t === "init", "viewer init")).access, "view");
v.send({ t: "send", id: "v1", body: "見るだけの人" });
assert.equal((await v.next((x) => x.t === "error", "viewer cannot send")).message, "read_only");
v.close();
const outsiderEmail = `chatout-${run}@example.com`;
await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: [outsiderEmail], role: "member" } });
const outsider = await login(outsiderEmail, "外部");
assert.equal(await canConnect(`/parties/chat-room/${channel.id}`, outsider.cookie), false, "outsiders cannot connect");
assert.equal(await canConnect(`/parties/chat-room/${channel.id}?share=x`, A), false, "share links never open a channel");
assert.equal(await canConnect(`/parties/chat-room/${channel.id}`, A), true);
assert(!(await call(`/api/search?q=${encodeURIComponent(word)}`, { cookie: outsider.cookie })).data.some((h) => h.id === channel.id), "search hides channels you cannot see");

// 9. ほかの種類のページの部屋には、チャンネルの道からつなげない
const doc = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "doc", title: "doc" } })).data;
assert.equal(await canConnect(`/parties/chat-room/${doc.id}`, A), false);

// 後片付け（完全に削除すると部屋も消える）
a.close();
m.close();
await call(`/api/pages/${channel.id}`, { method: "DELETE", cookie: A });
await call(`/api/pages/${channel.id}/permanent`, { method: "DELETE", cookie: A });
await call(`/api/pages/${doc.id}`, { method: "DELETE", cookie: A });
assert(!(await call(`/api/search?q=${encodeURIComponent(word)}`, { cookie: A })).data.some((h) => h.id === channel.id));
console.log("chat-test: ok");
