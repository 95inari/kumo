// Slack 連携（/slack/*）の結合テスト。本物の Slack にはつながず、Slack からのリクエストを署名つきで送る。
// 開発サーバーの .dev.vars に SLACK_SIGNING_SECRET（下の SECRET と同じ）と SLACK_BOT_TOKEN（何でもよい）を入れて起動しておく。
// Slack のユーザーと Kumo のユーザーの対応は、ローカルの D1 に直接入れる（users.info を呼ばないため）。
//   BASE_URL=http://localhost:5173 [WRANGLER_CWD=<開発サーバーのフォルダ>] node scripts/slack-test.mjs
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

const base = new URL(process.env.BASE_URL ?? "http://localhost:5173").origin;
assert(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const SECRET = process.env.SLACK_SIGNING_SECRET ?? "local-test-signing-secret";
const run = randomUUID().slice(0, 8);
const cookieOf = (response) => response.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");

async function call(path, { method = "GET", cookie = "", json, expect } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { cookie, "content-type": "application/json", "x-kumo-locale": "ja", origin: base },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const data = await response.json().catch(() => null);
  if (expect !== undefined) assert.equal(response.status, expect, `${method} ${path}: ${JSON.stringify(data)}`);
  else assert(response.ok, `${method} ${path} returned ${response.status}: ${JSON.stringify(data)}`);
  return { data, cookie: cookieOf(response) };
}

/** Slack と同じ形で署名して送る */
async function slack(path, body, { ts = Math.floor(Date.now() / 1000), secret = SECRET, form = true } = {}) {
  const raw = form ? new URLSearchParams({ payload: JSON.stringify(body) }).toString() : JSON.stringify(body);
  const sig = "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex");
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", "x-slack-request-timestamp": String(ts), "x-slack-signature": sig },
    body: raw,
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

// 署名のないもの・古いもの・違う秘密で作ったものは断る
assert.equal((await slack("/slack/events", { type: "url_verification", challenge: "x" }, { form: false, secret: "wrong" })).status, 401);
assert.equal((await slack("/slack/events", { type: "url_verification", challenge: "x" }, { form: false, ts: Math.floor(Date.now() / 1000) - 600 })).status, 401);
const challenge = await slack("/slack/events", { type: "url_verification", challenge: `c-${run}` }, { form: false });
assert.equal(challenge.data.challenge, `c-${run}`);

// Kumo 側: データベース・項目・全員で使う保存先
const admin = await call("/auth/dev-login", { method: "POST", json: { email: "admin@example.com", name: "管理 者" } });
const A = admin.cookie;
const db = (await call("/api/pages", { method: "POST", cookie: A, json: { type: "database", title: `Slack から ${run}` } })).data;
const due = (await call(`/api/databases/${db.id}/properties`, { method: "POST", cookie: A, json: { name: "期限", type: "date" } })).data;
const preset = (await call("/api/captures/presets", { method: "POST", cookie: A, json: { name: `バグ報告 ${run}`, shared: true, databaseId: db.id, propertyId: "title" } })).data;

// Slack のユーザー U<run> = 管理者（本来は users.info のメールで照合する）
const slackUser = `U${run.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "DB", "--local", "--command",
    `INSERT OR REPLACE INTO slack_users (slack_user_id, team_id, user_id, email, name, checked_at) VALUES ('${slackUser}', 'T1', '${admin.data.user.id}', 'admin@example.com', '管理', ${Date.now()})`],
  { cwd: process.env.WRANGLER_CWD ?? process.cwd(), stdio: "ignore" },
);

const meta = { team: "T1", channel: "C1", ts: "1733220000.000100", u: admin.data.user.id, label: "#dev · 田中", link: "https://example.slack.com/archives/C1/p1733220000000100", r: null };
const view = (values) => ({ id: `V${randomUUID()}`, hash: "h", callback_id: "kumo_capture_modal", private_metadata: JSON.stringify(meta), state: { values } });

// 保存先の候補（よく使う保存先とデータベース）
const dest = await slack("/slack/options", { type: "block_suggestion", action_id: "dest", value: run, team: { id: "T1" }, user: { id: slackUser }, view: view({}) });
const labels = dest.data.option_groups.flatMap((g) => g.options.map((o) => o.value));
assert(labels.includes(`preset:${preset.id}`) && labels.includes(`db:${db.id}`), JSON.stringify(dest.data));

// 「入れる」: 新しい行（タイトル = 文章の 1 行目）
const token = `slack${run}`;
const submit = await slack("/slack/interactions", {
  type: "view_submission",
  team: { id: "T1" },
  user: { id: slackUser },
  view: view({
    text: { text: { value: `ログインできない ${token}\n手順: …` } },
    dest: { dest: { selected_option: { value: `preset:${preset.id}`, text: { text: "★" } } } },
    prop: { prop: { selected_option: { value: "title" } } },
  }),
});
assert.deepEqual(submit.data, { response_action: "clear" });
const hit = (await call(`/api/search?q=${token}`, { cookie: A })).data.find((h) => h.title.includes(token));
assert(hit, "the captured row exists");
const sources = (await call(`/api/captures?pageId=${hit.id}`, { cookie: A })).data;
assert.equal(sources[0].sourceKind, "slack");
assert.equal(sources[0].sourceLabel, "#dev · 田中");
assert.equal(sources[0].sourceUrl, meta.link);

// 既存の行の日付の項目へ。読めない文章はモーダルの中でエラーになる
const ok = await slack("/slack/interactions", {
  type: "view_submission",
  team: { id: "T1" },
  user: { id: slackUser },
  view: view({
    text: { text: { value: "締め切りは 12/20 です" } },
    dest: { dest: { selected_option: { value: `db:${db.id}`, text: { text: "db" } } } },
    prop: { prop: { selected_option: { value: due.id } } },
    row: { row: { selected_option: { value: hit.id } } },
  }),
});
assert.deepEqual(ok.data, { response_action: "clear" });
const page = (await call(`/api/pages/${hit.id}`, { cookie: A })).data.page;
assert.match(page.properties[due.id].start, /-12-20$/);
const bad = await slack("/slack/interactions", {
  type: "view_submission",
  team: { id: "T1" },
  user: { id: slackUser },
  view: view({
    text: { text: { value: "そのうち" } },
    dest: { dest: { selected_option: { value: `db:${db.id}`, text: { text: "db" } } } },
    prop: { prop: { selected_option: { value: due.id } } },
    row: { row: { selected_option: { value: hit.id } } },
  }),
});
assert.equal(bad.data.response_action, "errors");
assert.equal(bad.data.errors.text, "日付として読めません");

// 行の候補
const rows = await slack("/slack/options", { type: "block_suggestion", action_id: "row", value: token, team: { id: "T1" }, user: { id: slackUser }, view: view({ dest: { dest: { selected_option: { value: `db:${db.id}` } } } }) });
assert.equal(rows.data.options[0].value, hit.id);

// 管理画面の設定
const settings = (await call("/api/admin/slack", { cookie: A })).data;
assert.equal(settings.configured, true);
assert(settings.manifestUrl.startsWith("https://api.slack.com/apps?new_app=1&manifest_json="));
assert(settings.presets.some((p) => p.id === preset.id));
await call("/api/admin/slack", { method: "PUT", cookie: A, json: { reaction: ":memo:", reactionPresetId: preset.id } });
assert.deepEqual((await call("/api/admin/slack", { cookie: A })).data.settings, { reaction: "memo", reactionPresetId: preset.id });
await call("/api/admin/slack", { method: "PUT", cookie: A, json: { reaction: "memo", reactionPresetId: null } });

await call(`/api/captures/presets/${preset.id}`, { method: "DELETE", cookie: A });
await call(`/api/pages/${db.id}`, { method: "DELETE", cookie: A });
console.log("slack-test: ok");
