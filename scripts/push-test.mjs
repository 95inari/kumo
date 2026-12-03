// 通知（Web Push）のテスト。
//   1. 単体: 中身の暗号化（aes128gcm）と VAPID の署名を、ブラウザと同じ手順で（Node の crypto で）復号・検証する
//   2. 結合: DEV_LOGIN=true の開発サーバーに、このテストが受ける「プッシュの配信元」（http://127.0.0.1）を端末として登録し、
//      メンション・DM・スレッドの返信で届いたものを復号して確かめる（配信元に localhost を使えるのは開発用ログインのときだけ）
//   BASE_URL=http://localhost:5173 [WRANGLER_CWD=<開発サーバーのフォルダ>] node --experimental-strip-types scripts/push-test.mjs
//   単体だけなら --unit。WRANGLER_CWD を指定すると、ログインが切れた端末に送らないことも確かめる（ローカルの D1 を書き換える）
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto, { randomUUID } from "node:crypto";
import http from "node:http";
import { b64url, encryptPayload, generateVapidKeys, vapidAuthorization } from "../src/worker/lib/webpush.ts";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 端末の代わり: P-256 の鍵と auth（ブラウザの PushSubscription と同じもの） */
function newDevice(endpoint) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return { ecdh, endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
}

/** 届いた中身を端末の鍵で復号する（RFC 8291 / RFC 8188） */
function decrypt(device, body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  assert.equal(body.readUInt32BE(16), 4096, "record size");
  assert.equal(idlen, 65, "the sender's public key");
  const hk = (s, ikm, info, len) => Buffer.from(crypto.hkdfSync("sha256", ikm, s, info, len));
  const uaPublic = device.ecdh.getPublicKey();
  const ikm = hk(Buffer.from(device.keys.auth, "base64url"), device.ecdh.computeSecret(asPublic), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hk(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const out = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(out.at(-1), 2, "the last record's delimiter");
  return out.subarray(0, -1).toString("utf8");
}

/** VAPID の Authorization を確かめる（宛先のオリジン・期限・署名） */
function verifyVapid(header, origin, publicKey) {
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header ?? "");
  assert(m, `VAPID header: ${header}`);
  if (publicKey) assert.equal(m[4], publicKey);
  assert.deepEqual(JSON.parse(Buffer.from(m[1], "base64url")), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(m[2], "base64url"));
  assert.equal(claims.aud, origin);
  const sec = Math.floor(Date.now() / 1000);
  assert(claims.exp > sec && claims.exp <= sec + 24 * 3600, "expires within 24 hours (RFC 8292)");
  assert(typeof claims.sub === "string" && claims.sub, "a contact");
  const raw = Buffer.from(m[4], "base64url");
  const key = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
  assert(crypto.verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3], "base64url")), "the VAPID signature verifies");
  return claims;
}

// ---- 1. 単体 ----
{
  const device = newDevice("https://fcm.googleapis.com/fcm/send/abc");
  const text = JSON.stringify({ title: "テスト", body: "こんにちは 👋".repeat(40) });
  const body = await encryptPayload(device.keys.p256dh, device.keys.auth, new TextEncoder().encode(text));
  assert.equal(decrypt(device, Buffer.from(body)), text);
  // 毎回、送り側の鍵と salt が変わる
  const again = Buffer.from(await encryptPayload(device.keys.p256dh, device.keys.auth, new TextEncoder().encode(text)));
  assert.notDeepEqual(again.subarray(0, 86), Buffer.from(body).subarray(0, 86));
  await assert.rejects(encryptPayload("AAAA", device.keys.auth, new Uint8Array(1)), /invalid subscription keys/);
  await assert.rejects(encryptPayload(device.keys.p256dh, device.keys.auth, new Uint8Array(4000)), /payload too large/);
  const keys = await generateVapidKeys();
  assert.match(keys.publicKey, /^[A-Za-z0-9_-]{87}$/);
  assert.equal(Buffer.from(keys.publicKey, "base64url")[0], 4, "an uncompressed P-256 point");
  const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "https://kumo.example");
  assert.equal(verifyVapid(header, "https://fcm.googleapis.com", keys.publicKey).sub, "https://kumo.example");
  assert.equal(b64url(new Uint8Array([251, 255])), "-_8");
  console.log("push unit: ok");
}
if (process.argv.includes("--unit")) process.exit(0);

// ---- 2. 結合 ----
const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const run = randomUUID().slice(0, 8);
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");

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

/** 部屋・WorkspaceHub につなぎ、届いたものをためる */
async function connect(path, cookie) {
  const ws = new WebSocket(`${base.replace("http", "ws")}${path}`, { headers: { cookie } });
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
  return { inbox, next, send: (m) => ws.send(JSON.stringify(m)), close: () => ws.close() };
}

// プッシュの配信元の代わり（届いたものをためる。決めた道には決めた応答を返す）
const received = [];
const replies = new Map();
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const path = new URL(req.url, "http://push").pathname;
    received.push({ path, method: req.method, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(replies.get(path) ?? 201).end();
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const pushOrigin = `http://127.0.0.1:${server.address().port}`;
const device = (name) => newDevice(`${pushOrigin}/${name}-${run}`);
let vapidPublicKey = "";

/** この端末に届いたプッシュ（届き方を確かめて、復号した中身を返す） */
async function nextPush(dev, label, ms = 8000) {
  const path = new URL(dev.endpoint).pathname;
  for (let i = 0; i < ms / 50; i++) {
    const at = received.findIndex((r) => r.path === path);
    if (at >= 0) {
      const r = received.splice(at, 1)[0];
      assert.equal(r.method, "POST");
      assert.equal(r.headers["content-encoding"], "aes128gcm");
      assert.equal(r.headers["content-type"], "application/octet-stream");
      assert.equal(r.headers.urgency, "high");
      assert(Number(r.headers.ttl) > 0, "ttl");
      verifyVapid(r.headers.authorization, pushOrigin, vapidPublicKey);
      return JSON.parse(decrypt(dev, r.body));
    }
    await sleep(50);
  }
  throw new Error(`timed out waiting for the push: ${label}`);
}
/** この端末に届かない（届くなら、少し待てば来るはずのところまで待つ） */
async function noPush(dev, label, ms = 1500) {
  await sleep(ms);
  const path = new URL(dev.endpoint).pathname;
  assert(!received.some((r) => r.path === path), label);
}

try {
  // ---- 準備: 送る人・受ける人・スレッドをお気に入りにする人 ----
  const admin = await login("admin@example.com", "管理 者");
  const A = admin.cookie;
  const emails = { alice: `push-a-${run}@example.com`, bob: `push-b-${run}@example.com`, carol: `push-c-${run}@example.com` };
  await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: Object.values(emails), role: "member" } });
  const aliceName = `送る人 ${run}`;
  const bobName = `受ける人 ${run}`;
  const alice = await login(emails.alice, aliceName);
  let bob = await login(emails.bob, bobName);
  const carol = await login(emails.carol, `見守る人 ${run}`);
  const [AL, CA] = [alice.cookie, carol.cookie];
  let B = bob.cookie;
  const bobId = bob.data.user.id;
  // 通知しない時間帯はその人のタイムゾーン。通知の言葉はその人の言語
  await call("/api/me", { method: "PATCH", cookie: B, json: { locale: "ja", timezone: "Asia/Tokyo" } });
  await call("/api/me", { method: "PATCH", cookie: CA, json: { locale: "ja" } });

  // ---- 1. 設定と端末の登録: 受け付ける配信元だけ ----
  const first = (await call("/api/notify", { cookie: B })).data;
  vapidPublicKey = first.vapidPublicKey;
  assert.match(vapidPublicKey, /^[A-Za-z0-9_-]{87}$/);
  assert.deepEqual(first.settings, { preview: true, quietStart: null, quietEnd: null });
  assert.equal(first.devices, 0);
  assert.equal((await call("/api/notify", { cookie: CA })).data.vapidPublicKey, vapidPublicKey, "one key for the workspace");
  const bobDev = device("bob");
  for (const endpoint of ["https://push.evil.example/x", "http://example.com/x", "https://user:pw@fcm.googleapis.com/x", "http://169.254.169.254/x", "ftp://127.0.0.1/x", "not a url"]) {
    await call("/api/notify/subscriptions", { method: "POST", cookie: B, json: { endpoint, keys: bobDev.keys }, expect: 400 });
  }
  await call("/api/notify/subscriptions", { method: "POST", cookie: B, json: { endpoint: bobDev.endpoint, keys: { ...bobDev.keys, p256dh: "short" } }, expect: 400 });
  await call("/api/notify/subscriptions", { method: "POST", json: { endpoint: bobDev.endpoint, keys: bobDev.keys }, expect: 401 });
  await call("/api/notify/subscriptions", { method: "POST", cookie: B, json: { endpoint: bobDev.endpoint, keys: bobDev.keys }, expect: 201 });
  assert.equal((await call("/api/notify", { cookie: B })).data.devices, 1);

  // ---- 2. テストの通知: 署名つき・暗号化して届く ----
  assert.equal((await call("/api/notify/test", { method: "POST", cookie: B })).data.devices, 1);
  assert.deepEqual(await nextPush(bobDev, "test"), { title: "Kumo", body: "テストの通知です。届いていれば設定は完了です。", url: "/chat", tag: "kumo:test" });

  // ---- 3. メンション: チャンネル名・送った人・本文・その場所 ----
  const channel = (await call("/api/chat/channels", { method: "POST", cookie: AL, json: { name: `通知-${run}` } })).data;
  await call(`/api/chat/channels/${channel.id}/join`, { method: "POST", cookie: B });
  const hub = await connect("/parties/workspace-hub/main", B);
  const room = await connect(`/parties/chat-room/${channel.id}`, AL);
  await room.next((x) => x.t === "init", "init");
  const sent = async (r, id, body, parent) => {
    r.send({ t: "send", id, body, ...(parent ? { parent } : {}) });
    return (await r.next((x) => x.t === "msg" && x.message.id === id, id)).message;
  };
  const m1 = await sent(room, "m1", `<@${bobId}> 見積もりの件 ${run}`);
  const p1 = await nextPush(bobDev, "mention");
  assert.deepEqual(p1, { title: `#${channel.name}`, body: `${aliceName}: @${bobName} 見積もりの件 ${run}`, url: `/chat/${channel.id}?m=${m1.seq}`, tag: `chat:${channel.id}` });
  const notice = await hub.next((x) => x.type === "notice", "in-tab notice");
  assert.deepEqual({ ...notice, type: undefined }, { ...p1, type: undefined }, "the open tab gets the same notice");

  // ---- 4. その会話を開いている間は、プッシュを送らない（開いている画面だけ） ----
  hub.send({ type: "presence", pageId: channel.id });
  await sleep(300);
  await sent(room, "m2", `<@${bobId}> 見ている間 ${run}`);
  await hub.next((x) => x.type === "notice" && x.body.includes(`見ている間 ${run}`), "in-tab notice while viewing");
  await noPush(bobDev, "no push while viewing the conversation");
  hub.send({ type: "presence", pageId: null });
  await sleep(300);

  // ---- 5. 自分のスレッドへの返信・お気に入りにしたスレッドへの返信 ----
  const bobRoom = await connect(`/parties/chat-room/${channel.id}`, B);
  await bobRoom.next((x) => x.t === "init", "init (bob)");
  await sent(bobRoom, "r1", "了解です", m1.seq);
  const carolDev = device("carol");
  await call("/api/notify/subscriptions", { method: "POST", cookie: CA, json: { endpoint: carolDev.endpoint, keys: carolDev.keys }, expect: 201 });
  await call("/api/chat/threads/star", { method: "POST", cookie: CA, json: { pageId: channel.id, root: m1.seq, starred: true } });
  const r2 = await sent(room, "r2", `ありがとう ${run}`, m1.seq);
  const thread = { title: `#${channel.name} のスレッド`, body: `${aliceName}: ありがとう ${run}`, url: `/chat/${channel.id}?m=${m1.seq}/${r2.seq}`, tag: `chat:${channel.id}` };
  assert.deepEqual(await nextPush(bobDev, "reply to my thread"), thread);
  assert.deepEqual(await nextPush(carolDev, "reply to a starred thread"), thread);
  // 自分の送ったものは、自分には届かない
  await sent(bobRoom, "r3", "自分の返信", m1.seq);
  await nextPush(carolDev, "carol still follows");
  await noPush(bobDev, "no push for my own message", 500);

  // ---- 6. 通知をオフにした会話: メンションだけ ----
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { muted: true } });
  await sent(room, "r4", "ミュート中の返信", m1.seq);
  await nextPush(carolDev, "carol is not muted");
  await noPush(bobDev, "muted conversations skip replies");
  await sent(room, "m3", `<@${bobId}> ミュート中のメンション`);
  assert.equal((await nextPush(bobDev, "mentions get through a mute")).body, `${aliceName}: @${bobName} ミュート中のメンション`);
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { muted: false } });

  // ---- 6b. 通知の段階「すべてのメッセージ」: チャンネルの新しいメッセージを全部。スレッドの返信は自分のスレッドだけ ----
  const level = async () => {
    const c = (await call("/api/chat/overview", { cookie: B })).data.conversations.find((x) => x.id === channel.id);
    return c.notifyAll ? "all" : c.muted ? "off" : "default";
  };
  assert.equal(await level(), "default");
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { notify: "loud" }, expect: 400 });
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { notify: "all" } });
  assert.equal(await level(), "all");
  const a1 = await sent(room, "a1", `全員への連絡 ${run}`);
  assert.deepEqual(await nextPush(bobDev, "all messages"), { title: `#${channel.name}`, body: `${aliceName}: 全員への連絡 ${run}`, url: `/chat/${channel.id}?m=${a1.seq}`, tag: `chat:${channel.id}` });
  await sent(room, "a2", "ほかの人のスレッドへの返信", a1.seq);
  await noPush(bobDev, "thread replies only reach people in the thread");
  // オフにすると「すべて」もやめる（メンションだけ）。ミュート（muted）でも同じ
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { notify: "off" } });
  assert.equal(await level(), "off");
  await sent(room, "a3", "オフの間の連絡");
  await noPush(bobDev, "off means mentions only");
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { notify: "all" } });
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { muted: true } });
  assert.equal(await level(), "off", "muting turns all-messages off");
  await call(`/api/chat/channels/${channel.id}/me`, { method: "PATCH", cookie: B, json: { notify: "default" } });
  assert.equal(await level(), "default");
  await sent(room, "a4", "標準に戻したあとの連絡");
  await noPush(bobDev, "default does not notify every message");

  // ---- 7. DM: 送った人の名前と本文。見られない会話のメンションは届かない ----
  const dm = (await call("/api/chat/dms", { method: "POST", cookie: AL, json: { userIds: [bobId] } })).data;
  const dmRoom = await connect(`/parties/chat-room/${dm.id}`, AL);
  await dmRoom.next((x) => x.t === "init", "dm init");
  const d1 = await sent(dmRoom, "d1", `DM の本文 ${run}`);
  assert.deepEqual(await nextPush(bobDev, "dm"), { title: aliceName, body: `DM の本文 ${run}`, url: `/chat/${dm.id}?m=${d1.seq}`, tag: `chat:${dm.id}` });
  const priv = (await call("/api/chat/channels", { method: "POST", cookie: AL, json: { name: `内緒-${run}`, private: true } })).data;
  const privRoom = await connect(`/parties/chat-room/${priv.id}`, AL);
  await privRoom.next((x) => x.t === "init", "private init");
  await sent(privRoom, "s1", `<@${bobId}> 見られない場所 ${run}`);
  await noPush(bobDev, "no push from a conversation the person cannot open");
  privRoom.close();

  // ---- 8. 内容を出さない設定: だれから・何をは出さない ----
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: false, quietStart: null, quietEnd: null } });
  assert.equal((await call("/api/notify", { cookie: B })).data.settings.preview, false);
  const d2 = await sent(dmRoom, "d2", `秘密の中身 ${run}`);
  const hidden = await nextPush(bobDev, "dm without preview");
  assert.deepEqual(hidden, { title: "Kumo", body: "新しいメッセージがあります", url: `/chat/${dm.id}?m=${d2.seq}`, tag: `chat:${dm.id}` });
  assert(!JSON.stringify(hidden).includes("秘密") && !JSON.stringify(hidden).includes(aliceName));
  const hiddenNotice = await hub.next((x) => x.type === "notice" && x.title === "Kumo", "in-tab notice without preview");
  assert(!JSON.stringify(hiddenNotice).includes("秘密"), "the open tab does not get the text either");

  // ---- 9. 通知しない時間帯（その人のタイムゾーン）: プッシュも画面への知らせも送らない ----
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: true, quietStart: 24, quietEnd: 7 }, expect: 400 });
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: true, quietStart: 22, quietEnd: null } });
  assert.deepEqual((await call("/api/notify", { cookie: B })).data.settings, { preview: true, quietStart: null, quietEnd: null }, "a half range means none");
  const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Tokyo" }).format(new Date()));
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: true, quietStart: (hour + 23) % 24, quietEnd: (hour + 2) % 24 } });
  hub.inbox.length = 0;
  await sent(dmRoom, "d3", "夜中の DM");
  await noPush(bobDev, "no push during quiet hours");
  assert(!hub.inbox.some((x) => x.type === "notice"), "no in-tab notice during quiet hours");
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: true, quietStart: (hour + 3) % 24, quietEnd: (hour + 5) % 24 } });
  await sent(dmRoom, "d4", "昼間の DM");
  assert.equal((await nextPush(bobDev, "outside quiet hours")).body, "昼間の DM");
  await call("/api/notify/settings", { method: "PUT", cookie: B, json: { preview: true, quietStart: null, quietEnd: null } });

  // ---- 10. 配信元が「もう無い」（410）と返した端末は消す。ほかの端末には届く ----
  const goneDev = device("gone");
  replies.set(new URL(goneDev.endpoint).pathname, 410);
  await call("/api/notify/subscriptions", { method: "POST", cookie: B, json: { endpoint: goneDev.endpoint, keys: goneDev.keys }, expect: 201 });
  assert.equal((await call("/api/notify", { cookie: B })).data.devices, 2);
  await call("/api/notify/test", { method: "POST", cookie: B });
  await nextPush(bobDev, "test (still delivered)");
  await nextPush(goneDev, "test (gone)");
  assert.equal((await call("/api/notify", { cookie: B })).data.devices, 1, "a gone device is forgotten");

  // ---- 11. 端末の登録は本人だけが消せる ----
  await call("/api/notify/subscriptions", { method: "DELETE", cookie: CA, json: { endpoint: bobDev.endpoint } });
  assert.equal((await call("/api/notify", { cookie: B })).data.devices, 1, "other people cannot remove my device");
  await call("/api/notify/subscriptions", { method: "DELETE", cookie: CA, json: { endpoint: carolDev.endpoint } });
  assert.equal((await call("/api/notify", { cookie: CA })).data.devices, 0);

  // ---- 12. ログアウトしたら、そのログインの端末には送らない ----
  await call("/auth/logout", { method: "POST", cookie: B });
  bob = await login(emails.bob, bobName);
  B = bob.cookie;
  assert.equal((await call("/api/notify", { cookie: B })).data.devices, 0, "logging out forgets the device");
  await sent(dmRoom, "d5", "ログアウトのあと");
  await noPush(bobDev, "no push after logging out");

  // ---- 13. ログインが切れた端末には送らない（WRANGLER_CWD を指定したときだけ） ----
  if (process.env.WRANGLER_CWD) {
    const sql = (command) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--json", "--command", command], { cwd: process.env.WRANGLER_CWD, stdio: "pipe" }))[0].results;
    const staleDev = device("stale");
    await call("/api/notify/subscriptions", { method: "POST", cookie: B, json: { endpoint: staleDev.endpoint, keys: staleDev.keys }, expect: 201 });
    await sent(dmRoom, "d6", "切れる前");
    await nextPush(staleDev, "before the login expires");
    sql(`UPDATE sessions SET expires_at = 1 WHERE user_id = '${bobId}'`);
    await sent(dmRoom, "d7", "切れたあと");
    await noPush(staleDev, "no push to a device whose login expired");
    assert.deepEqual(sql(`SELECT count(*) AS n FROM push_subscriptions WHERE endpoint = '${staleDev.endpoint}'`), [{ n: 0 }], "and the device is forgotten");
  }

  hub.close();
  room.close();
  bobRoom.close();
  dmRoom.close();
  console.log("push test: ok");
} finally {
  server.close();
}
