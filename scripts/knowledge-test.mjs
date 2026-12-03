// ナレッジの自動まとめ・会議メモの受け取り・MCP の出典キーの結合テスト。
// 開発サーバーの .dev.vars に KNOWLEDGE_LLM=fake を入れて起動しておく（Anthropic の API は呼ばない）。
//   BASE_URL=http://localhost:5173 node scripts/knowledge-test.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const run = randomUUID().slice(0, 8);
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", cookie = "", json, expect, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { cookie, "content-type": "application/json", "x-kumo-locale": "ja", origin: base, ...headers },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const data = await response.json().catch(() => null);
  if (expect !== undefined) assert.equal(response.status, expect, `${method} ${path}: ${JSON.stringify(data)}`);
  else assert(response.ok, `${method} ${path} returned ${response.status}: ${JSON.stringify(data)}`);
  return { data, cookie: cookieOf(response) };
}

async function connect(pageId, cookie) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/parties/chat-room/${pageId}`, { headers: { cookie } });
  const inbox = [];
  ws.addEventListener("message", (ev) => inbox.push(JSON.parse(ev.data)));
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const next = async (pred) => {
    for (let i = 0; i < 100; i++) {
      const at = inbox.findIndex(pred);
      if (at >= 0) return inbox.splice(at, 1)[0];
      await sleep(50);
    }
    throw new Error("timed out");
  };
  const send = async (body, parent = null) => {
    const id = randomUUID();
    ws.send(JSON.stringify({ t: "send", id, body, parent }));
    return (await next((x) => x.t === "msg" && x.message.id === id)).message;
  };
  return { ws, next, send, raw: (m) => ws.send(JSON.stringify(m)) };
}

const admin = await call("/auth/dev-login", { method: "POST", json: { email: "admin@example.com", name: "管理 者" } });
const A = admin.cookie;
const status = (await call("/api/admin/knowledge", { cookie: A })).data;
assert.equal(status.fake, true, "run the dev server with KNOWLEDGE_LLM=fake");
const settings = (summarizer) => call("/api/admin/knowledge", { method: "PUT", cookie: A, json: { ...status.settings, summarizer, timezone: status.settings.timezone || "Asia/Tokyo" } });
await settings("builtin");

// 1. ナレッジベースのテンプレート
const kb = (await call("/api/templates/knowledge", { method: "POST", cookie: A, json: { title: `ナレッジ ${run}` } })).data;
const schema = (await call(`/api/databases/${kb.id}`, { cookie: A })).data;
const prop = (name) => schema.properties.find((p) => p.name === name);
for (const name of ["種別", "ステータス", "タグ", "出典", "出典元", "日付", "関係者", "確認者"]) assert(prop(name), name);
const tasksDb = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "database", title: `タスク ${run}` } })).data;

// 2. チャンネルの会話（返信のあるスレッドだけを拾う）
const channel = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "chat", title: `仕様-${run}` } })).data;
const c = await connect(channel.id, A);
await c.next((x) => x.t === "init");
const q = await c.send(`Safari でログインできない ${run}`);
await c.send("キャッシュを消すと直ります", q.seq);
await c.send("手順書に追記しておきます", q.seq);
const chatter = await c.send("おつかれさまです");
const source = (await call("/api/admin/knowledge/sources", { method: "POST", cookie: A, json: { kind: "chat", ref: channel.id, databaseId: kb.id, mode: "threads" } })).data;
const r1 = (await call(`/api/admin/knowledge/sources/${source.id}/run`, { method: "POST", cookie: A })).data;
assert.equal(r1.error, undefined, r1.error);
assert.deepEqual({ units: r1.units, created: r1.created }, { units: 1, created: 1 });
const rows = (await call(`/api/databases/${kb.id}`, { cookie: A })).data.rows;
const row = rows.find((x) => x.title.includes(run));
assert(row, "a knowledge row was created");
const opt = (name, id) => prop(name).config.options.find((o) => o.id === id)?.name;
assert.equal(opt("種別", row.properties[prop("種別").id]), "FAQ");
assert.equal(opt("ステータス", row.properties[prop("ステータス").id]), "要確認");
assert.equal(opt("出典元", row.properties[prop("出典元").id]), "チャンネル");
assert.match(row.properties[prop("出典").id], new RegExp(`/p/${channel.id}\\?m=${q.seq}$`));
assert(row.properties[prop("タグ").id].length === 1);
const sources = (await call(`/api/captures?pageId=${row.id}`, { cookie: A })).data;
assert.equal(sources[0].sourceKind, "ai");
assert.equal(sources[0].sourceLabel, `#仕様-${run}`);
assert((await call(`/api/search?q=${encodeURIComponent("キャッシュを消すと直ります")}`, { cookie: A })).data.some((h) => h.id === row.id), "the quoted evidence is in the body");
assert(!rows.some((x) => x.title.includes("おつかれさま")), "small talk without a thread is skipped");
const notes = (await call("/api/notifications", { cookie: A })).data;
assert(notes.some((n) => n.kind === "knowledge" && n.pageId === kb.id), "the owner is told");

// 3. 二度目は続きから（同じものは作らない）
const r2 = (await call(`/api/admin/knowledge/sources/${source.id}/run`, { method: "POST", cookie: A })).data;
assert.equal(r2.units, 0);

// 4. 目印のリアクションを付けたものだけを拾う元
c.raw({ t: "react", seq: chatter.seq, emoji: "📝" });
await c.next((x) => x.t === "msg" && x.message.seq === chatter.seq && x.message.reactions.length);
const flagged = (await call("/api/admin/knowledge/sources", { method: "POST", cookie: A, json: { kind: "chat", ref: channel.id, databaseId: kb.id, mode: "flagged" } })).data;
const r3 = (await call(`/api/admin/knowledge/sources/${flagged.id}/run`, { method: "POST", cookie: A })).data;
assert.deepEqual({ units: r3.units, created: r3.created }, { units: 1, created: 1 });
c.ws.close();

// 5. 会議メモ（Apps Script から）→ ナレッジと次のステップ
const token = (await call("/api/knowledge/tokens", { method: "POST", cookie: A })).data;
assert(token.token.startsWith("kumo_ing_"));
const ingest = (json, tok = token.token, expect) => call("/api/knowledge/ingest", { method: "POST", json, expect, headers: { authorization: `Bearer ${tok}` } });
await ingest({ key: "x" }, "kumo_ing_wrong", 401);
await ingest({ key: `doc-${run}`, title: `定例 ${run} - Gemini によるメモ`, url: "https://docs.google.com/document/d/abc", text: `概要\nリリース日を 12/20 に決定 ${run}\nTODO 管理 者 さんがリリースノートを書く`, at: Date.now() });
// 送信用のトークンでは AI 連携（MCP）は使えない
const mcpWithIngest = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
assert.equal(mcpWithIngest.status, 401);
const meet = (await call("/api/admin/knowledge/sources", { method: "POST", cookie: A, json: { kind: "meet", databaseId: kb.id, taskDatabaseId: tasksDb.id } })).data;
const r4 = (await call(`/api/admin/knowledge/sources/${meet.id}/run`, { method: "POST", cookie: A })).data;
assert.equal(r4.error, undefined, r4.error);
assert.equal(r4.units, 1);
assert.equal(r4.created, 1);
assert.equal(r4.tasks, 1);
const taskRows = (await call(`/api/databases/${tasksDb.id}`, { cookie: A })).data.rows;
assert(taskRows.some((x) => x.title.includes("リリースノート")), JSON.stringify(taskRows.map((x) => x.title)));
// まとめ終えた会議メモは、送り直しても二度はまとめない
await ingest({ key: `doc-${run}`, title: "again", text: "again", at: Date.now() });
assert.equal((await call(`/api/admin/knowledge/sources/${meet.id}/run`, { method: "POST", cookie: A })).data.units, 0);

// 6. MCP の create_page: 同じ sourceKey なら作らずに前の行を返す
const mcpToken = (await call("/api/ai/connections/tokens", { method: "POST", cookie: A, json: { name: `test ${run}`, canWrite: true } })).data.token;
async function mcp(name, args, token = mcpToken) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  assert(!body.result?.isError, JSON.stringify(body));
  return body.result.structuredContent;
}
const key = `https://example.slack.com/archives/C1/p${run}`;
const m1 = await mcp("create_page", { requestId: randomUUID(), title: `AI のまとめ ${run}`, parentId: kb.id, sourceKey: key, sourceUrl: key, sourceLabel: "#dev · 田中", content: "要点" });
const m2 = await mcp("create_page", { requestId: randomUUID(), title: "別のタイトル", parentId: kb.id, sourceKey: key });
assert.equal(m1.created, true);
assert.equal(m2.created, false);
assert.equal(m2.id, m1.id);
const aiSources = (await call(`/api/captures?pageId=${encodeURIComponent(m1.id)}`, { cookie: A })).data;
assert.equal(aiSources[0].sourceUrl, key);
assert.equal(aiSources[0].sourceLabel, "#dev · 田中");

// 7. Muse など MCP でつないだ AI がまとめる（knowledge_backlog → create_page → finish_knowledge_batch）
await settings("external");
const ch2 = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "chat", title: `設計-${run}` } })).data;
const c2 = await connect(ch2.id, A);
await c2.next((x) => x.t === "init");
const root = await c2.send(`API の命名規則 ${run}`);
await c2.send("動詞から始めて camelCase にします", root.seq);
c2.ws.close();
const ext = (await call("/api/admin/knowledge/sources", { method: "POST", cookie: A, json: { kind: "chat", ref: ch2.id, databaseId: kb.id, mode: "threads" } })).data;
await ingest({ key: `doc2-${run}`, title: `週次 ${run} - Gemini によるメモ`, text: `決定: 毎週水曜にリリース ${run}`, at: Date.now() });
const backlog = await mcp("knowledge_backlog", {});
assert(backlog.guidance.includes("finish_knowledge_batch"));
const chatBatch = backlog.batches.find((b) => b.sourceId === ext.id);
assert(chatBatch, JSON.stringify(backlog));
assert.equal(chatBatch.database.id, kb.id);
assert.equal(chatBatch.values.status.value, "要確認");
assert(chatBatch.values.kind.options.includes("FAQ"));
assert.equal(chatBatch.values.origin.value, "チャンネル");
assert.equal(chatBatch.conversations.length, 1);
const conv = chatBatch.conversations[0];
assert.deepEqual(conv.messages.map((m) => m.text), [`API の命名規則 ${run}`, "動詞から始めて camelCase にします"]);
assert.match(conv.url, new RegExp(`/p/${ch2.id}\\?m=${root.seq}$`));
const meetBatch = backlog.batches.find((b) => b.sourceId === meet.id);
assert(meetBatch && meetBatch.taskDatabase.id === tasksDb.id && meetBatch.conversations[0].messages.some((m) => m.text.includes("毎週水曜")));
// AI（ここではテスト）が記事を書いて、束を終える
const article = await mcp("create_page", {
  requestId: randomUUID(), title: `API の命名規則 ${run}`, parentId: kb.id, sourceKey: conv.key, sourceUrl: conv.url, sourceLabel: conv.label,
  content: `# 要点\n- 動詞から始めて camelCase\n> 動詞から始めて camelCase にします`,
  fields: [{ property: chatBatch.values.status.property, value: chatBatch.values.status.value }, { property: chatBatch.values.kind.property, value: "仕様" }],
});
assert.equal(article.created, true);
// 同じ会話からもう一度作ろうとしても二重にならない
assert.equal((await mcp("create_page", { requestId: randomUUID(), title: "dup", parentId: kb.id, sourceKey: conv.key })).created, false);
await mcp("finish_knowledge_batch", { batchId: chatBatch.batchId, created: 1 });
await mcp("finish_knowledge_batch", { batchId: meetBatch.batchId });
assert.equal((await mcp("finish_knowledge_batch", { batchId: chatBatch.batchId })).alreadyFinished, true);
const again = await mcp("knowledge_backlog", {});
assert(!again.batches.some((b) => b.sourceId === ext.id || b.sourceId === meet.id), "finished batches are not returned again");
const articleRow = (await call(`/api/pages/${encodeURIComponent(article.id)}`, { cookie: A })).data.page;
assert.equal(opt("ステータス", articleRow.properties[prop("ステータス").id]), "要確認");
assert((await call("/api/notifications", { cookie: A })).data.some((n) => n.kind === "knowledge" && n.body.includes("1")), "the owner is told");
// まとめる元を持たない人には何も渡さない
const memberEmail = `kn-${run}@example.com`;
await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: [memberEmail], role: "member" } });
const member = await call("/auth/dev-login", { method: "POST", json: { email: memberEmail, name: "メンバー" } });
const memberToken = (await call("/api/ai/connections/tokens", { method: "POST", cookie: member.cookie, json: { name: "m", canWrite: true } })).data.token;
const theirs = await mcp("knowledge_backlog", {}, memberToken);
assert.equal(theirs.batches.length, 0);
assert(theirs.note);
// 設定を元に戻す
await settings(status.settings.summarizer);

// 後片付け
for (const id of [kb.id, tasksDb.id, channel.id, ch2.id]) await call(`/api/pages/${id}`, { method: "DELETE", cookie: A });
for (const id of [source.id, flagged.id, meet.id, ext.id]) await call(`/api/admin/knowledge/sources/${id}`, { method: "DELETE", cookie: A });
console.log("knowledge-test: ok");
