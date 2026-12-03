// 取り込み API（/api/captures）の結合テスト。DEV_LOGIN=true の開発サーバーに対して実行する。
//   BASE_URL=http://localhost:5173 node scripts/capture-test.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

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
  return { data, cookie: cookieOf(response), status: response.status };
}
const login = (email, name) => call("/auth/dev-login", { method: "POST", json: { email, name } });

const admin = await login(process.env.ADMIN_EMAIL ?? "admin@example.com", "管理 者");
const A = admin.cookie;
const memberEmail = `cap-${run}@example.com`;
await call("/api/admin/allowed", { method: "POST", cookie: A, json: { emails: [memberEmail], role: "member" } });
const member = await login(memberEmail, `山田 花子${run}`);
const M = member.cookie;
const memberId = member.data.user.id;

// 取り込み先のデータベース
const db = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "database", title: `取り込みテスト ${run}` } })).data;
const prop = async (name, type, config) => (await call(`/api/databases/${db.id}/properties`, { method: "POST", cookie: A, json: { name, type, config } })).data;
const due = await prop("期限", "date");
const priority = await prop("優先度", "select", { options: [{ id: "p-high", name: "高", color: "red" }] });
const tags = await prop("タグ", "multi_select", { options: [] });
const cost = await prop("費用", "number");
const owner = await prop("担当", "person");
const memo = await prop("メモ", "text");
const schema = (await call(`/api/databases/${db.id}`, { cookie: A })).data;
const status = schema.properties.find((p) => p.type === "status");

const capture = (cookie, body, expect) =>
  call("/api/captures", { method: "POST", cookie, expect, json: { requestId: randomUUID(), source: { kind: "chat", ref: `chat:room-${run}:1`, label: "#テスト · 田中", url: "/p/room" }, ...body } });

// 1. 新しい行（タイトル = 選んだ文章の 1 行目、本文 = 引用 + 出典）
const token = `capture${run}`;
const first = (await capture(A, { text: `ログイン画面が真っ白になる ${token}\n再現: Safari で開く`, target: { databaseId: db.id, propertyId: "title" } })).data;
assert.equal(first.createdRow, true);
assert.equal(first.title, `ログイン画面が真っ白になる ${token} 再現: Safari で開く`);
const row = first.rowId;
const found = (await call(`/api/search?q=${encodeURIComponent("再現: Safari")}`, { cookie: A })).data;
assert(found.some((r) => r.id === row), "the quoted body should be searchable");

// 2. 同じ requestId は二重にならない
const rid = randomUUID();
const once = (await capture(A, { requestId: rid, text: "二重確認", target: { databaseId: db.id, propertyId: "title" } })).data;
const twice = (await capture(A, { requestId: rid, text: "二重確認", target: { databaseId: db.id, propertyId: "title" } })).data;
assert.equal(once.id, twice.id);
assert.equal(once.rowId, twice.rowId);

// 3. 既存の行の項目（日付・選択肢・複数選択・数値・人・テキスト）
const get = async () => (await call(`/api/pages/${row}`, { cookie: A })).data.page;
const year = new Date().getFullYear();
await capture(A, { text: "12/25 15時までに直す", target: { databaseId: db.id, rowId: row, propertyId: due.id } });
let p = await get();
const dueStart = p.properties[due.id].start;
assert(dueStart === `${year}-12-25` || dueStart === `${year + 1}-12-25`, dueStart);
await capture(A, { text: "高", target: { databaseId: db.id, rowId: row, propertyId: priority.id } });
await capture(A, { text: "中", target: { databaseId: db.id, rowId: row, propertyId: priority.id } });
p = await get();
const opts = (await call(`/api/databases/${db.id}`, { cookie: A })).data.properties.find((x) => x.id === priority.id).config.options;
assert.equal(opts.find((o) => o.id === p.properties[priority.id])?.name, "中", "a new option is added for an unknown name");
await capture(A, { text: "UI, バグ", target: { databaseId: db.id, rowId: row, propertyId: tags.id } });
await capture(A, { text: "iOS、バグ", target: { databaseId: db.id, rowId: row, propertyId: tags.id, mode: "append" } });
p = await get();
const tagOpts = (await call(`/api/databases/${db.id}`, { cookie: A })).data.properties.find((x) => x.id === tags.id).config.options;
assert.deepEqual(p.properties[tags.id].map((id) => tagOpts.find((o) => o.id === id).name), ["UI", "バグ", "iOS"]);
await capture(A, { text: "見積もりは 1.5万円 です", target: { databaseId: db.id, rowId: row, propertyId: cost.id } });
await capture(A, { text: `@山田 花子${run} さんお願いします`, target: { databaseId: db.id, rowId: row, propertyId: owner.id } });
await capture(A, { text: "一行目", target: { databaseId: db.id, rowId: row, propertyId: memo.id } });
await capture(A, { text: "二行目", target: { databaseId: db.id, rowId: row, propertyId: memo.id, mode: "append" } });
p = await get();
assert.equal(p.properties[cost.id], 15000);
assert.deepEqual(p.properties[owner.id], [memberId]);
assert.equal(p.properties[memo.id], "一行目\n二行目");

// 4. 読めない値は分かる言葉で断る
const bad = await capture(A, { text: "そのうち", target: { databaseId: db.id, rowId: row, propertyId: due.id } }, 400);
assert.equal(bad.data.error, "日付として読めません");
const badStatus = await capture(A, { text: "存在しない状態", target: { databaseId: db.id, rowId: row, propertyId: status.id } }, 400);
assert.match(badStatus.data.error, /ステータス/);

// 5. 取り消し: 書き換えた値を戻す。そのあと書き換えられていたら戻さない
const setDone = (await capture(A, { text: "完了", target: { databaseId: db.id, rowId: row, propertyId: status.id } })).data;
p = await get();
assert.equal(status.config.options.find((o) => o.id === p.properties[status.id]).name, "完了");
await call(`/api/captures/${setDone.id}/undo`, { method: "POST", cookie: A });
p = await get();
assert.equal(p.properties[status.id], undefined);
const memoSet = (await capture(A, { text: "上書き", target: { databaseId: db.id, rowId: row, propertyId: memo.id } })).data;
await call(`/api/pages/${row}`, { method: "PATCH", cookie: A, json: { properties: { [memo.id]: "手で直した" } } });
assert.equal((await call(`/api/captures/${memoSet.id}/undo`, { method: "POST", cookie: A, expect: 409 })).status, 409);

// 6. 本文への追記と、その取り消し
const bodyToken = `body${run}`;
const appended = (await capture(A, { text: `追記した文 ${bodyToken}`, target: { databaseId: db.id, rowId: row, propertyId: "body" } })).data;
assert((await call(`/api/search?q=${bodyToken}`, { cookie: A })).data.some((r) => r.id === row));
await call(`/api/captures/${appended.id}/undo`, { method: "POST", cookie: A });
assert(!(await call(`/api/search?q=${bodyToken}`, { cookie: A })).data.some((r) => r.id === row), "undo removes the appended blocks");
await call(`/api/captures/${appended.id}/undo`, { method: "POST", cookie: A, expect: 409 });

// 7. 作った行の取り消しはゴミ箱へ
const made = (await capture(A, { text: "あとで消す行", target: { databaseId: db.id, propertyId: "title" } })).data;
await call(`/api/captures/${made.id}/undo`, { method: "POST", cookie: A });
assert((await call(`/api/pages/${made.rowId}`, { cookie: A })).data.page.archivedAt);

// 8. 出典の一覧（行ごと・出どころごと）
const byRow = (await call(`/api/captures?pageId=${row}`, { cookie: A })).data;
assert(byRow.length >= 8 && byRow.every((c) => c.rowId === row));
assert.equal(byRow.at(-1).sourceLabel, "#テスト · 田中");

// 9. 保存先の候補・行の検索・プリセット
const dbs = (await call(`/api/captures/databases?q=${encodeURIComponent(run)}`, { cookie: A })).data;
assert.equal(dbs.length, 1);
assert(dbs[0].properties.some((x) => x.id === due.id));
const rows = (await call(`/api/captures/rows?databaseId=${db.id}&q=${encodeURIComponent("ログイン")}`, { cookie: A })).data;
assert.equal(rows[0].id, row);
const preset = (await call("/api/captures/presets", { method: "POST", cookie: A, json: { name: "バグ報告", shared: true, databaseId: db.id, propertyId: "title", defaults: { [priority.id]: "p-high" } } })).data;
const presets = (await call("/api/captures/presets", { cookie: M })).data;
assert(presets.some((x) => x.id === preset.id && x.shared && !x.mine), "shared presets are visible to members");
const withDefaults = (await capture(M, { text: "プリセットから", target: { databaseId: db.id, propertyId: "title" }, values: { [priority.id]: "p-high" } })).data;
assert.equal((await call(`/api/pages/${withDefaults.rowId}`, { cookie: A })).data.page.properties[priority.id], "p-high");
await call(`/api/captures/presets/${preset.id}`, { method: "DELETE", cookie: M, expect: 403 });
await call(`/api/captures/presets/${preset.id}`, { method: "DELETE", cookie: A });

// 10. 権限: 閲覧だけのデータベースには入れられない
await call(`/api/pages/${db.id}/permissions`, { method: "PUT", cookie: A, json: { restricted: true, defaultAccess: "view", permissions: [] } });
const denied = await capture(M, { text: "見るだけ", target: { databaseId: db.id, propertyId: "title" } }, 403);
assert.match(denied.data.error, /権限/);
assert.equal((await call(`/api/captures/databases?q=${encodeURIComponent(run)}`, { cookie: M })).data.length, 0);

// 後片付け
await call(`/api/pages/${db.id}`, { method: "DELETE", cookie: A });
console.log("capture-test: ok");
