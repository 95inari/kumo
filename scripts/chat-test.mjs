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
  return { ws, inbox, next, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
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

// 作った人は参加者。相手はあとから参加する（参加すると一覧に出る）
const conv = async (cookie, id) => (await call("/api/chat/overview", { cookie })).data.conversations.find((c) => c.id === id);
assert((await conv(A, channel.id)), "the creator is a member");
assert.equal(await conv(M, channel.id), undefined);
await call(`/api/chat/channels/${channel.id}/join`, { method: "POST", cookie: M });
assert((await conv(M, channel.id)), "joined");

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
const unreadM = await conv(M, channel.id);
assert.deepEqual({ unread: unreadM.unread, mentions: unreadM.mentions, count: unreadM.unreadCount }, { unread: true, mentions: 1, count: 1 });
assert.equal((await conv(A, channel.id)).unread, false);
m.send({ t: "read", seq: first.seq });
await sleep(400);
const afterRead = await conv(M, channel.id);
assert.deepEqual({ unread: afterRead.unread, mentions: afterRead.mentions, count: afterRead.unreadCount }, { unread: false, mentions: 0, count: 0 });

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
// スレッドの一覧: 親を書いた人には未読、返信した人には既読。開くと既読になる
const threadOf = async (cookie) => (await call("/api/chat/threads", { cookie })).data.find((x) => x.pageId === channel.id && x.root === first.seq);
assert.deepEqual(await threadOf(A).then((x) => [x?.unread, x?.lastText, x?.lastUserId]), [true, "確認します", memberId]);
assert.equal((await threadOf(M))?.unread, false);
assert.equal((await call("/api/chat/overview", { cookie: A })).data.threadsUnread >= 1, true);
a.send({ t: "read", seq: 0, parent: first.seq });
await sleep(400);
assert.equal((await threadOf(A)).unread, false);
assert(!(await call("/api/notifications", { cookie: A })).data.some((n) => n.pageId === channel.id && n.kind === "reply" && !n.readAt), "reading the thread clears its reply notifications");
assert((await call("/api/chat/activity", { cookie: A })).data.some((x) => x.pageId === channel.id && x.kind === "reply" && x.anchor === `${first.seq}/${reply.seq}`));
// スレッドのお気に入り: 参加していない人も一覧に出せて、新しい返信が届く（返信を選んでも親になる）。外すと消える
const V = viewer.cookie;
const threadFor = async (cookie) => (await call("/api/chat/threads", { cookie })).data.find((x) => x.pageId === channel.id && x.root === first.seq);
assert.equal((await call("/api/chat/threads/star", { method: "POST", cookie: V, json: { pageId: channel.id, root: reply.seq, starred: true } })).data.root, first.seq);
assert.deepEqual(await threadFor(V).then((x) => [x?.starred, x?.unread]), [true, false]);
a.send({ t: "send", id: "r2", body: "追加の返信", parent: first.seq });
await a.next((x) => x.t === "msg" && x.message.id === "r2", "r2");
await sleep(400);
assert.deepEqual(await threadFor(V).then((x) => [x?.unread, x?.lastText]), [true, "追加の返信"]);
await call("/api/chat/threads/star", { method: "POST", cookie: A, json: { pageId: channel.id, root: first.seq, starred: true } });
assert.equal((await threadFor(A))?.starred, true);
await call("/api/chat/threads/star", { method: "POST", cookie: A, json: { pageId: channel.id, root: first.seq, starred: false } });
assert.equal((await threadFor(A))?.starred, false, "participants keep the thread after unstarring");
await call("/api/chat/threads/star", { method: "POST", cookie: V, json: { pageId: channel.id, root: first.seq, starred: false } });
assert.equal(await threadFor(V), undefined, "a starred-only thread leaves the list");

// 共有ブックマーク: メンバーが編集でき、フォルダを削除してもリンクは残る
const bookmarksPath = `/api/chat/channels/${channel.id}/bookmarks`;
assert.deepEqual((await call(bookmarksPath, { cookie: V })).data, []);
const folder = { kind: "folder", name: "資料" };
await call(bookmarksPath, { method: "POST", cookie: V, json: folder, expect: 403 });
const folderId = (await call(bookmarksPath, { method: "POST", cookie: A, json: folder, expect: 201 })).data.id;
await m.next((x) => x.t === "bookmarks", "shared bookmark update");
await call(`${bookmarksPath}/${folderId}`, { method: "PATCH", cookie: M, json: { name: "会議資料", folderId: null } });
const bookmark = { kind: "thread", name: "確認事項", root: first.seq, reply: reply.seq, folderId };
await call(bookmarksPath, { method: "POST", cookie: M, json: { ...bookmark, root: reply.seq }, expect: 404 });
const bookmarkId = (await call(bookmarksPath, { method: "POST", cookie: M, json: bookmark, expect: 201 })).data.id;
const listBookmarks = async (cookie) => (await call(bookmarksPath, { cookie })).data;
assert.deepEqual(await listBookmarks(A), [{ ...folder, id: folderId, name: "会議資料" }, { ...bookmark, id: bookmarkId }]);

// バーとフォルダの並び順はチャンネルで共有し、移動先が変わった古いドロップは拒否する
const otherFolderId = (await call(bookmarksPath, { method: "POST", cookie: A, json: { ...folder, name: "参考資料" } })).data.id;
const otherLinkId = (await call(bookmarksPath, { method: "POST", cookie: A, json: { ...bookmark, name: "手順", folderId: null, reply: null } })).data.id;
const orderedBookmarkIds = async (folderId) => (await listBookmarks(M))
  .filter((item) => (item.kind === "folder" ? null : item.folderId) === folderId).map((item) => item.id);
const placeBookmark = (id, json, expect = 200, cookie = A) => call(`${bookmarksPath}/${id}/position`, { method: "PATCH", json, cookie, expect });
assert.deepEqual(await orderedBookmarkIds(null), [folderId, otherFolderId, otherLinkId]);
await placeBookmark(otherFolderId, { side: "before", folderId: null, anchorId: folderId }, 403, V);
await placeBookmark(otherFolderId, { side: "before", folderId: null, anchorId: folderId });
await placeBookmark(otherLinkId, { side: "after", folderId: null, anchorId: otherFolderId });
assert.deepEqual(await orderedBookmarkIds(null), [otherFolderId, otherLinkId, folderId]);
await placeBookmark(otherFolderId, { side: "end", folderId }, 404);
await placeBookmark(otherLinkId, { side: "end", folderId });
assert.deepEqual(await orderedBookmarkIds(folderId), [bookmarkId, otherLinkId]);
await placeBookmark(otherLinkId, { side: "before", folderId, anchorId: bookmarkId });
assert.deepEqual(await orderedBookmarkIds(folderId), [otherLinkId, bookmarkId]);
await placeBookmark(bookmarkId, { side: "after", folderId: null, anchorId: otherFolderId });
await placeBookmark(otherLinkId, { side: "before", folderId, anchorId: bookmarkId }, 404);
assert.deepEqual(await orderedBookmarkIds(null), [otherFolderId, bookmarkId, folderId]);
await call(`${bookmarksPath}/${bookmarkId}`, { method: "PATCH", cookie: A, json: { name: "議事録", folderId } });
await call(`${bookmarksPath}/${folderId}`, { method: "DELETE", cookie: A });
assert.deepEqual(await orderedBookmarkIds(null), [otherFolderId, otherLinkId, bookmarkId]);
assert.deepEqual((await listBookmarks(M)).find((item) => item.id === bookmarkId), { ...bookmark, id: bookmarkId, name: "議事録", folderId: null });
await call(`${bookmarksPath}/${otherFolderId}`, { method: "DELETE", cookie: A });
await call(`${bookmarksPath}/${otherLinkId}`, { method: "DELETE", cookie: A });
await call(`${bookmarksPath}/${bookmarkId}`, { method: "DELETE", cookie: A });
assert.deepEqual(await listBookmarks(M), []);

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
await call(`/api/chat/channels/${channel.id}/join`, { method: "POST", cookie: V });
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

// 10. 入力中（ほかの人にだけ届く）・ピン留め・保存
const a2 = await connect(channel.id, A);
await a2.next((x) => x.t === "init", "a2 init");
const m2 = await connect(channel.id, M);
await m2.next((x) => x.t === "init", "m2 init");
m2.send({ t: "typing", parent: null });
assert.equal((await a2.next((x) => x.t === "typing", "typing")).userId, memberId);
await sleep(200);
assert(!m2.inbox.some((x) => x.t === "typing"), "the typist does not get their own typing");
a2.send({ t: "pin", seq: first.seq });
const pinned = (await m2.next((x) => x.t === "msg" && x.message.seq === first.seq && x.message.pinnedAt, "pinned")).message;
assert.equal(pinned.pinnedBy, adminId);
m2.send({ t: "pins" });
assert.deepEqual((await m2.next((x) => x.t === "pins", "pins")).messages.map((x) => x.seq), [first.seq]);
a2.send({ t: "pin", seq: first.seq });
await m2.next((x) => x.t === "msg" && x.message.seq === first.seq && !x.message.pinnedAt, "unpinned");
await call("/api/chat/saved", { method: "POST", cookie: M, json: { pageId: channel.id, seq: reply.seq } });
const saved = (await call("/api/chat/saved", { cookie: M })).data;
assert.deepEqual(saved.map((x) => [x.pageId, x.seq, x.parent, x.text]), [[channel.id, reply.seq, first.seq, "確認します"]]);
await call(`/api/chat/saved/${channel.id}/${reply.seq}`, { method: "DELETE", cookie: M });
assert.equal((await call("/api/chat/saved", { cookie: M })).data.length, 0);
a2.close();
m2.close();

// 11. DM: 参加者だけ（管理者でも見られない）。同じ顔ぶれなら同じ DM。ページの一覧・検索・AI 連携には出ない
const dm = (await call("/api/chat/dms", { method: "POST", cookie: M, json: { userIds: [viewer.data.user.id] } })).data;
assert.equal((await call("/api/chat/dms", { method: "POST", cookie: viewer.cookie, json: { userIds: [memberId] } })).data.id, dm.id);
assert.equal(await canConnect(`/parties/chat-room/${dm.id}`, A), false, "admins cannot open other people's DMs");
await call(`/api/pages/${dm.id}`, { cookie: A, expect: 404 });
const dmM = await connect(dm.id, M);
assert.equal((await dmM.next((x) => x.t === "init", "dm init")).access, "edit");
const dmWord = `内緒${run}`;
dmM.send({ t: "send", id: "d1", body: `${dmWord} の話です` });
dmM.send({ t: "send", id: "d2", body: "2 通目" });
await dmM.next((x) => x.t === "msg" && x.message.id === "d2", "dm sent");
await sleep(400);
const dmView = (await call("/api/chat/overview", { cookie: viewer.cookie })).data.conversations.find((c) => c.id === dm.id);
assert.deepEqual([dmView?.dm, dmView?.unreadCount, [...dmView.members].sort()], [true, 2, [memberId, viewer.data.user.id].sort()]);
assert(!(await call("/api/chat/overview", { cookie: A })).data.conversations.some((c) => c.id === dm.id));
assert(!(await call("/api/chat/browse", { cookie: A })).data.some((c) => c.id === dm.id), "the channel directory does not list DMs");
await call(`/api/chat/channels/${dm.id}/bookmarks`, { cookie: M, expect: 404 });
assert(!(await call("/api/pages", { cookie: M })).data.pages.some((p) => p.id === dm.id), "DMs are not pages in the tree");
assert((await call(`/api/search?q=${encodeURIComponent(dmWord)}`, { cookie: viewer.cookie })).data.some((h) => h.id === dm.id && h.dm));
assert(!(await call(`/api/search?q=${encodeURIComponent(dmWord)}`, { cookie: A })).data.some((h) => h.id === dm.id), "admins cannot search other people's DMs");
await call(`/api/chat/channels/${dm.id}/members`, { method: "POST", cookie: M, json: { userIds: [adminId] }, expect: 400 });
dmM.close();

// 12. チャンネルを作る: 名前は重ねられない。非公開は招待した人だけ
await call("/api/chat/channels", { method: "POST", cookie: A, json: { name: ` #開発-${run} ` }, expect: 409 });
const priv = (await call("/api/chat/channels", { method: "POST", cookie: M, json: { name: `秘密 ${run}`, private: true, topic: "非公開の話", members: [viewer.data.user.id] } })).data;
assert.equal(priv.name, `秘密-${run}`);
const privView = (await call("/api/chat/overview", { cookie: viewer.cookie })).data.conversations.find((c) => c.id === priv.id);
assert.deepEqual([privView?.private, privView?.topic], [true, "非公開の話"]);
assert.equal(await canConnect(`/parties/chat-room/${priv.id}`, outsider.cookie), false, "uninvited people cannot open a private channel");
assert.equal(await canConnect(`/parties/chat-room/${priv.id}`, A), false, "an admin must be a member of a private channel");
await call(`/api/pages/${priv.id}`, { cookie: A, expect: 404 });
await call(`/api/chat/channels/${priv.id}`, { cookie: A, expect: 404 });
await call(`/api/chat/channels/${priv.id}/bookmarks`, { method: "POST", cookie: M, json: folder, expect: 201 });
await call(`/api/chat/channels/${priv.id}/bookmarks`, { cookie: A, expect: 404 });
await call(`/api/chat/channels/${priv.id}/members`, { cookie: outsider.cookie, expect: 404 });
const listedPrivate = async (cookie) => (await call("/api/chat/browse", { cookie })).data.find((c) => c.id === priv.id);
const unjoinedPrivate = { id: priv.id, name: priv.name, private: true, everyone: false, canView: false, topic: "", memberCount: null, joined: false };
assert.deepEqual(await listedPrivate(outsider.cookie), unjoinedPrivate, "unjoined private channels reveal their names only");
assert.deepEqual(await listedPrivate(A), unjoinedPrivate);
assert.deepEqual(await listedPrivate(V).then((c) => [c.canView, c.joined, c.topic, c.memberCount]), [true, true, "非公開の話", 2]);
assert(!(await call("/api/chat/overview", { cookie: outsider.cookie })).data.conversations.some((c) => c.id === priv.id), "directory entries do not count as joined");
await call(`/api/chat/channels/${priv.id}/join`, { method: "POST", cookie: outsider.cookie, expect: 404 });
// 招待すると見られる。抜けると見られなくなる
const invited = (await call(`/api/chat/channels/${priv.id}/members`, { method: "POST", cookie: M, json: { userIds: [outsider.data.user.id] } })).data;
assert.deepEqual(invited.added, [outsider.data.user.id]);
assert.equal((await listedPrivate(outsider.cookie)).joined, true);
const invitedConnection = await connect(priv.id, outsider.cookie);
await invitedConnection.next((x) => x.t === "init", "invited member sees history");
await call(`/api/chat/channels/${priv.id}/leave`, { method: "POST", cookie: outsider.cookie });
assert.equal(await canConnect(`/parties/chat-room/${priv.id}`, outsider.cookie), false, "leaving a private channel removes access");
assert.deepEqual(await listedPrivate(outsider.cookie), unjoinedPrivate);
// 通知を止める・スター
await call(`/api/chat/channels/${priv.id}/me`, { method: "PATCH", cookie: viewer.cookie, json: { muted: true, starred: true } });
const muted = (await call("/api/chat/overview", { cookie: viewer.cookie })).data.conversations.find((c) => c.id === priv.id);
assert.deepEqual([muted.muted, muted.starred], [true, true]);

// グループの通知は、非公開チャンネルを見られるメンバーにだけ 1 件ずつ届く。
const group = (await call("/api/admin/groups", { method: "POST", cookie: A, json: { name: `デザイン 班 ${run}` }, expect: 201 })).data;
for (const id of [memberId, viewer.data.user.id, outsider.data.user.id, adminId]) {
  await call(`/api/admin/groups/${group.id}/members/${id}`, { method: "PUT", cookie: A });
}
assert.deepEqual((await call("/api/chat/groups", { cookie: M })).data.find((g) => g.id === group.id), { id: group.id, name: group.name });
const privateRoom = await connect(priv.id, M);
await privateRoom.next((x) => x.t === "init", "private room");
const privateWord = `非公開連絡${run}`;
const groupToken = `<@&${group.id}>`;
if (invitedConnection.ws.readyState === WebSocket.OPEN) invitedConnection.send({ t: "history", before: 10 });
privateRoom.send({ t: "send", id: "group-parent", body: `${groupToken} ${privateWord}` });
const groupParent = (await privateRoom.next((x) => x.t === "msg" && x.message.id === "group-parent", "thread parent")).message;
privateRoom.send({ t: "send", id: "group-reply", parent: groupParent.seq, body: `${groupToken} ${groupToken} <@${viewer.data.user.id}> 確認お願いします` });
const groupReply = (await privateRoom.next((x) => x.t === "msg" && x.message.id === "group-reply", "group reply")).message;
const anchor = `${groupParent.seq}/${groupReply.seq}`;
await sleep(400);
assert(!invitedConnection.inbox.some((x) => x.t === "msg" || x.t === "history"), "an old connection cannot receive private content after leaving");
invitedConnection.close();
const privateActivity = (await call("/api/chat/activity", { cookie: V })).data.filter((n) => n.pageId === priv.id);
assert(privateActivity.some((n) => n.anchor === String(groupParent.seq) && n.kind === "mention" && n.body.includes(`@${group.name}`)), "a group-only mention reaches the recipient");
const groupNotes = privateActivity.filter((n) => n.anchor === anchor);
assert.equal(groupNotes.length, 1, "repeated group and individual mentions are deduplicated");
assert.equal(groupNotes[0].kind, "mention");
assert(groupNotes[0].body.includes(`@${group.name}`));
assert((await call("/api/chat/threads", { cookie: V })).data.some((t) => t.pageId === priv.id && t.root === groupParent.seq && t.unread));
assert((await call(`/api/search?q=${encodeURIComponent(privateWord)}`, { cookie: V })).data.some((r) => r.id === priv.id));
for (const auth of [A, outsider.cookie]) {
  assert(!(await call(`/api/search?q=${encodeURIComponent(privateWord)}`, { cookie: auth })).data.some((r) => r.id === priv.id));
  assert(!(await call("/api/notifications", { cookie: auth })).data.some((n) => n.pageId === priv.id));
}
assert(!(await call("/api/notifications", { cookie: M })).data.some((n) => n.pageId === priv.id && n.anchor === anchor), "the sender does not receive a notification");
await call(`/api/chat/channels/${priv.id}/leave`, { method: "POST", cookie: V });
assert(!(await call("/api/notifications", { cookie: V })).data.some((n) => n.pageId === priv.id), "leaving hides old private notifications");
privateRoom.close();
await call(`/api/admin/groups/${group.id}`, { method: "DELETE", cookie: A });

// 13. 全員が参加するチャンネル: 全員の一覧に出て、抜けられない
const all = (await call("/api/chat/channels", { method: "POST", cookie: A, json: { name: `全体-${run}` } })).data;
await call(`/api/chat/channels/${all.id}`, { method: "PATCH", cookie: M, json: { everyone: true }, expect: 403 });
await call(`/api/chat/channels/${all.id}`, { method: "PATCH", cookie: A, json: { everyone: true, topic: "お知らせ" } });
const allView = (await call("/api/chat/overview", { cookie: outsider.cookie })).data.conversations.find((c) => c.id === all.id);
assert.deepEqual([allView?.everyone, allView?.topic], [true, "お知らせ"]);
await call(`/api/chat/channels/${all.id}/leave`, { method: "POST", cookie: outsider.cookie, expect: 400 });
await call(`/api/chat/channels/${all.id}`, { method: "PATCH", cookie: A, json: { private: true }, expect: 400 });
// 名前を変える
await call(`/api/chat/channels/${all.id}`, { method: "PATCH", cookie: A, json: { name: `お知らせ ${run}` } });
assert.equal((await call(`/api/pages/${all.id}`, { cookie: A })).data.page.title, `お知らせ-${run}`);

// 14. 並び順: 自分の一覧にある会話だけを並べる（ほかの ID は無視し、参加もさせない）。名前順に戻せる
const solo = (await call("/api/chat/channels", { method: "POST", cookie: A, json: { name: `ひとり-${run}` } })).data;
const listedPublic = (await call("/api/chat/browse", { cookie: M })).data.find((c) => c.id === solo.id);
assert.deepEqual([listedPublic?.private, listedPublic?.canView, listedPublic?.joined], [false, true, false]);
const order = [all.id, priv.id, channel.id, solo.id];
await call("/api/chat/order", { method: "PUT", cookie: M, json: { ids: order } });
const ordered = (await call("/api/chat/overview", { cookie: M })).data.conversations;
assert.deepEqual([all.id, priv.id, channel.id].map((id) => ordered.find((c) => c.id === id)?.position), [0, 1, 2]);
assert(!ordered.some((c) => c.id === solo.id), "ordering never joins a channel");
await call("/api/chat/order", { method: "PUT", cookie: M, json: { ids: [], reset: true } });
assert((await call("/api/chat/overview", { cookie: M })).data.conversations.every((c) => c.position === null));

// 公開中から開いていた人も、非公開になったら閉じる。公開リンクと添付も閲覧できなくなる。
const share = (await call(`/api/pages/${solo.id}/share`, { method: "POST", cookie: A, json: { enabled: true } })).data.shareToken;
const file = new FormData();
file.append("file", new Blob(["channel attachment"], { type: "text/plain" }), "private.txt");
const assetResponse = await fetch(`${base}/api/files?channel=${solo.id}`, { method: "POST", headers: { cookie: A, origin: base }, body: file });
assert(assetResponse.ok);
const asset = (await assetResponse.json()).url;
assert.equal((await fetch(base + asset, { headers: { cookie: M } })).status, 200);
const watching = await connect(solo.id, M);
await watching.next((x) => x.t === "init", "public channel visitor");
await call(`/api/chat/channels/${solo.id}`, { method: "PATCH", cookie: A, json: { private: true } });
assert.equal(await canConnect(`/parties/chat-room/${solo.id}`, M), false);
const soloOwner = await connect(solo.id, A);
await soloOwner.next((x) => x.t === "init", "private channel owner");
if (watching.ws.readyState === WebSocket.OPEN) watching.send({ t: "history", before: 10 });
soloOwner.send({ t: "send", id: "after-private", body: "非公開にしてからのメッセージ" });
await soloOwner.next((x) => x.t === "msg" && x.message.id === "after-private", "message after switching to private");
await sleep(200);
assert(!watching.inbox.some((x) => x.t === "msg" || x.t === "history"), "a connection opened while public cannot receive private content");
watching.close();
soloOwner.close();
await call(`/api/public/pages/${share}`, { expect: 404 });
assert.equal((await fetch(base + asset, { headers: { cookie: M } })).status, 404);
assert.equal((await fetch(base + asset, { headers: { cookie: A } })).status, 200);

// 後片付け（完全に削除すると部屋も消える）
a.close();
m.close();
await call(`/api/pages/${channel.id}`, { method: "DELETE", cookie: A });
await call(`/api/pages/${channel.id}/permanent`, { method: "DELETE", cookie: A });
await call(`/api/pages/${doc.id}`, { method: "DELETE", cookie: A });
await call(`/api/pages/${priv.id}`, { method: "DELETE", cookie: M });
await call(`/api/pages/${priv.id}/permanent`, { method: "DELETE", cookie: M });
for (const id of [all.id, solo.id]) {
  await call(`/api/pages/${id}`, { method: "DELETE", cookie: A });
  await call(`/api/pages/${id}/permanent`, { method: "DELETE", cookie: A });
}
assert(!(await call(`/api/search?q=${encodeURIComponent(word)}`, { cookie: A })).data.some((h) => h.id === channel.id));
console.log("chat-test: ok");
