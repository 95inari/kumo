// 複数ユーザーの動作確認スクリプト（ローカル開発サーバー + DEV_LOGIN=true が前提）
//   npm run dev   → 別ターミナルで  npm run test:multi
// 環境変数 BASE_URL で接続先を変更可（既定 http://localhost:5173）。BOOTSTRAP_ADMIN_EMAILS の先頭を管理者として使う。
import * as Y from "yjs";
import YProvider from "y-partyserver/provider";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const ADMIN = process.env.ADMIN_EMAIL ?? "admin@example.com";
// テストは日本語の文言（テンプレートの名前など）で確かめるので、サーバーには日本語の画面として頼む（LOCALE で変更可）
const LOCALE = process.env.LOCALE ?? "ja";
const run = Date.now().toString(36);
const BOB = `bob-${run}@example.com`;
const CAROL = `carol-${run}@example.com`;

let failed = 0;
const ok = (cond, msg) => {
  if (cond) console.log(`  ✔ ${msg}`);
  else {
    failed++;
    console.log(`  ✘ ${msg}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000, step = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    await sleep(step);
  }
  return null;
}

class Client {
  constructor(label, ip) {
    this.label = label;
    this.jar = {};
    this.ip = ip; // ローカル開発ではテスト用に接続元 IP を指定できる（本番では Cloudflare が上書きする）
  }
  get cookie() {
    return Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
  async req(path, { method = "GET", json, raw } = {}) {
    const res = await fetch(BASE + path, {
      method,
      headers: { cookie: this.cookie, "x-kumo-locale": LOCALE, ...(this.ip ? { "cf-connecting-ip": this.ip } : {}), ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json !== undefined ? JSON.stringify(json) : raw,
      redirect: "manual",
    });
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const m = sc.match(/^(kumo_[a-z]+)=([^;]*)/);
      if (!m) continue;
      if (m[2] && !/Max-Age=0/i.test(sc)) this.jar[m[1]] = m[2];
      else delete this.jar[m[1]];
    }
    const ct = res.headers.get("content-type") ?? "";
    const body = ct.includes("json") ? await res.json() : await res.text();
    return { status: res.status, body };
  }
  async login(email, name) {
    return this.req("/auth/dev-login", { method: "POST", json: { email, name } });
  }
  /** ドキュメントに Yjs で接続 */
  connectDoc(pageId, party = "doc-room") {
    const cookie = this.cookie;
    class CookieWS extends WebSocket {
      constructor(url, protocols) {
        super(url, { protocols, headers: { cookie } });
      }
    }
    const doc = new Y.Doc();
    const host = new URL(BASE).host;
    const provider = new YProvider(host, pageId, doc, { party, protocol: BASE.startsWith("https") ? "wss" : "ws", WebSocketPolyfill: CookieWS, disableBc: true });
    return { doc, provider };
  }
}

function writeParagraph(doc, text) {
  const frag = doc.getXmlFragment("document-store");
  doc.transact(() => {
    let group = frag.get(0);
    if (!group) {
      group = new Y.XmlElement("blockGroup");
      frag.insert(0, [group]);
    }
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", Math.random().toString(36).slice(2));
    const para = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, text);
    para.insert(0, [t]);
    container.insert(0, [para]);
    group.insert(group.length, [container]);
  });
}
const docText = (doc) => doc.getXmlFragment("document-store").toString();

async function main() {
  console.log(`接続先: ${BASE}`);
  const cfg = await fetch(BASE + "/auth/config").then((r) => r.json());
  if (!cfg.devLogin) throw new Error("DEV_LOGIN=true の開発サーバーで実行してください");

  const admin = new Client("admin");
  const bob = new Client("bob");
  const carol = new Client("carol");
  const stranger = new Client("stranger");

  console.log("\n[1] ログインと許可リスト");
  ok((await admin.login(ADMIN, "管理者")).status === 200, "初期管理者がログインできる");
  ok((await stranger.login(`nobody-${run}@example.com`)).status === 403, "未登録のメールアドレスはログインできない");
  ok((await bob.login(BOB, "ボブ")).status === 403, "招待前のボブはログインできない");
  const add = await admin.req("/api/admin/allowed", { method: "POST", json: { emails: [BOB, CAROL], role: "member" } });
  ok(add.status === 200 && add.body.added.length === 2, "管理者がボブとキャロルを登録できる");
  ok((await bob.login(BOB, "ボブ")).status === 200, "登録後はボブがログインできる");
  ok((await carol.login(CAROL, "キャロル")).status === 200, "キャロルもログインできる");
  ok((await bob.req("/api/admin/allowed")).status === 403, "メンバーは管理APIを使えない");
  const me = await bob.req("/api/me");
  ok(me.body.email === BOB && me.body.role === "member", "ボブの /api/me がメンバーとして返る");

  console.log("\n[2] ページとリアルタイム共同編集");
  const page = await admin.req("/api/pages", { method: "POST", json: { type: "doc", title: `共同編集テスト ${run}` } });
  ok(page.status === 201, "管理者がページを作成できる");
  const pageId = page.body.id;
  const list = await bob.req("/api/pages");
  ok(list.body.pages.some((p) => p.id === pageId), "ボブのサイドバーにも新しいページが出る");

  const a = admin.connectDoc(pageId);
  const b = bob.connectDoc(pageId);
  ok(!!(await waitFor(() => a.provider.synced && b.provider.synced)), "2人とも同じドキュメントに WebSocket 接続できる");
  const word = `ユニーク文字列${run}`;
  writeParagraph(a.doc, `管理者が書いた ${word}`);
  ok(!!(await waitFor(() => docText(b.doc).includes(word))), "管理者の入力がボブにリアルタイムで届く");
  writeParagraph(b.doc, "ボブの返信");
  ok(!!(await waitFor(() => docText(a.doc).includes("ボブの返信"))), "ボブの入力も管理者に届く");

  // 在席（awareness）
  a.provider.awareness.setLocalStateField("user", { name: "管理者", color: "#f00" });
  ok(!!(await waitFor(() => [...b.provider.awareness.getStates().values()].some((s) => s.user?.name === "管理者"))), "カーソル・在席情報（awareness）が共有される");

  console.log("\n[3] 保存・検索・履歴");
  const found = await waitFor(async () => {
    const r = await carol.req(`/api/search?q=${encodeURIComponent(word)}`);
    return r.body.some?.((x) => x.id === pageId);
  }, 15000, 500);
  ok(!!found, "本文が保存され、キャロルの全文検索でヒットする");
  const versions = await waitFor(async () => {
    const r = await admin.req(`/api/pages/${pageId}/versions`);
    return r.body.snapshots?.length ? r.body : null;
  }, 10000, 500);
  ok(!!versions, "ページ履歴（スナップショット）が作られる");

  a.provider.destroy();
  b.provider.destroy();
  await sleep(300);
  const c = carol.connectDoc(pageId);
  ok(!!(await waitFor(() => c.provider.synced && docText(c.doc).includes(word))), "全員切断後に再接続しても内容が残っている（永続化）");
  c.provider.destroy();

  console.log("\n[4] 権限");
  const perm = await admin.req(`/api/pages/${pageId}/permissions`, {
    method: "PUT",
    json: { restricted: true, defaultAccess: "none", permissions: [{ email: CAROL, access: "view" }] },
  });
  ok(perm.status === 200, "管理者がページのアクセスを制限できる");
  ok((await bob.req(`/api/pages/${pageId}`)).status === 403, "権限のないボブはページを開けない");
  ok(!(await bob.req("/api/pages")).body.pages.some((p) => p.id === pageId), "ボブのサイドバーから消える");
  ok((await carol.req(`/api/pages/${pageId}`)).body.page?.access === "view", "キャロルは閲覧のみ");
  ok((await carol.req(`/api/pages/${pageId}`, { method: "PATCH", json: { title: "改ざん" } })).status === 403, "閲覧のみのキャロルはタイトルを変えられない");

  const cv = carol.connectDoc(pageId);
  await waitFor(() => cv.provider.synced);
  writeParagraph(cv.doc, "閲覧者による書き込み");
  await sleep(1500);
  const check = admin.connectDoc(pageId);
  await waitFor(() => check.provider.synced);
  await sleep(500);
  ok(!docText(check.doc).includes("閲覧者による書き込み"), "閲覧のみのユーザーの書き込みはサーバーで拒否される");
  cv.provider.destroy();
  check.provider.destroy();

  console.log("\n[5] 通知・ゴミ箱");
  const shared = await waitFor(async () => (await carol.req("/api/notifications")).body.some?.((n) => n.kind === "share" && n.pageId === pageId));
  ok(!!shared, "共有されたキャロルに通知が届く");
  ok((await admin.req(`/api/pages/${pageId}`, { method: "DELETE" })).status === 200, "ページをゴミ箱に移動できる");
  ok((await admin.req("/api/trash")).body.some((p) => p.id === pageId), "ゴミ箱に表示される");
  ok((await admin.req(`/api/pages/${pageId}/restore`, { method: "POST" })).status === 200, "ゴミ箱から復元できる");

  console.log("\n[5b] 移動・複製・テンプレート・バックリンク・お気に入り");
  const parent = await carol.req("/api/pages", { method: "POST", json: { type: "doc", title: `親ページ ${run}` } });
  const child = await carol.req("/api/pages", { method: "POST", json: { type: "doc", title: `子ページ ${run}` } });
  ok((await carol.req(`/api/pages/${child.body.id}`, { method: "PATCH", json: { parentId: parent.body.id } })).status === 200, "ページを別ページの中へ移動できる");
  ok((await carol.req(`/api/pages/${parent.body.id}`, { method: "PATCH", json: { parentId: child.body.id } })).status === 400, "自分の子孫の中には移動できない");
  const pc = carol.connectDoc(parent.body.id);
  await waitFor(() => pc.provider.synced);
  writeParagraph(pc.doc, "複製される本文");
  // 子ページへのリンク（ページメンション）
  pc.doc.transact(() => {
    const group = pc.doc.getXmlFragment("document-store").get(0);
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", "link-" + run);
    const para = new Y.XmlElement("paragraph");
    const mention = new Y.XmlElement("pageMention");
    mention.setAttribute("pageId", child.body.id);
    mention.setAttribute("title", "子ページ");
    para.insert(0, [mention]);
    container.insert(0, [para]);
    group.insert(group.length, [container]);
  });
  const back = await waitFor(async () => (await carol.req(`/api/pages/${child.body.id}/backlinks`)).body.some?.((p) => p.id === parent.body.id), 10000, 400);
  ok(!!back, "ページへのリンクがバックリンクとして表示される");
  // 管理者がキャロルのページにコメント（BlockNote の YjsThreadStore と同じ形式）
  const ac = admin.connectDoc(parent.body.id);
  await waitFor(() => ac.provider.synced);
  const adminId = (await admin.req("/api/me")).body.id;
  ac.doc.transact(() => {
    const thread = new Y.Map();
    const comments = new Y.Array();
    const comment = new Y.Map();
    comment.set("id", "c-" + run);
    comment.set("userId", adminId);
    comment.set("createdAt", Date.now());
    comment.set("updatedAt", Date.now());
    comment.set("body", [{ type: "paragraph", content: [{ type: "text", text: "ここを直してください", styles: {} }] }]);
    comments.push([comment]);
    thread.set("id", "t-" + run);
    thread.set("comments", comments);
    thread.set("resolved", false);
    ac.doc.getMap("threads").set("t-" + run, thread);
  });
  const commented = await waitFor(async () => (await carol.req("/api/notifications")).body.some?.((n) => n.kind === "comment" && n.pageId === parent.body.id && n.body.includes("直して")), 10000, 400);
  ok(!!commented, "コメントが付くとページ作成者に通知が届く");
  ac.provider.destroy();
  pc.provider.destroy();
  await sleep(300);
  const dup = await carol.req(`/api/pages/${parent.body.id}/duplicate`, { method: "POST", json: {} });
  ok(dup.status === 200, "子ページごと複製できる");
  const afterDup = (await carol.req("/api/pages")).body.pages;
  ok(afterDup.filter((p) => p.parentId === dup.body.id).length === 1, "複製先にも子ページがある");
  const dc = carol.connectDoc(dup.body.id);
  ok(!!(await waitFor(() => dc.provider.synced && docText(dc.doc).includes("複製される本文"))), "複製先に本文もコピーされる");
  dc.provider.destroy();
  ok((await carol.req(`/api/pages/${parent.body.id}`, { method: "PATCH", json: { isTemplate: true } })).status === 200, "テンプレートに登録できる");
  ok((await admin.req("/api/templates")).body.some((t) => t.id === parent.body.id), "他のユーザーのテンプレート一覧にも出る");
  const fromTpl = await admin.req("/api/pages", { method: "POST", json: { templateId: parent.body.id } });
  ok(fromTpl.status === 201 && fromTpl.body.isTemplate === false, "テンプレートから新しいページを作成できる");
  ok((await admin.req(`/api/favorites/${fromTpl.body.id}`, { method: "PUT" })).status === 200, "お気に入りに追加できる");
  ok((await admin.req("/api/pages")).body.favorites.includes(fromTpl.body.id), "お気に入り一覧に出る");
  await admin.req(`/api/pages/${fromTpl.body.id}`);
  ok((await admin.req("/api/recents")).body[0]?.id === fromTpl.body.id, "最近見たページの先頭に出る");

  console.log("\n[6] データベース");
  const db = await admin.req("/api/pages", { method: "POST", json: { type: "database", title: `DB ${run}` } });
  ok(db.status === 201, "データベースを作成できる");
  const dbData = await bob.req(`/api/databases/${db.body.id}`);
  ok(dbData.status === 200 && dbData.body.properties?.length >= 1, "ボブがデータベースの中身を取得できる");
  const status = dbData.body.properties?.find((p) => p.type === "status");
  const row = await bob.req("/api/pages", { method: "POST", json: { databaseId: db.body.id, title: "タスク1", properties: status ? { [status.id]: status.config.options[1].id } : {} } });
  ok(row.status === 201, "ボブが行を追加できる");
  const after = await admin.req(`/api/databases/${db.body.id}`);
  ok(after.body.rows?.some((r) => r.id === row.body.id), "管理者からもその行が見える");

  console.log("\n[6b] ゲーム開発プロジェクトのテンプレート");
  const gp = await carol.req("/api/templates/game-project", { method: "POST", json: { title: `ゲーム ${run}`, startDate: "2026-12-01" } });
  ok(gp.status === 201, "ゲーム開発プロジェクトを一括作成できる");
  const allPages = (await carol.req("/api/pages")).body.pages;
  const kids = allPages.filter((p) => p.parentId === gp.body.id);
  ok(kids.length === 9, `マイルストーン〜アイデアボードまで 9 ページが作られる（${kids.length}）`);
  const sceneDb = kids.find((p) => p.title === "シナリオ");
  const taskDb = kids.find((p) => p.title === "タスク");
  const sceneData = (await carol.req(`/api/databases/${sceneDb?.id}`)).body;
  ok(sceneData.views?.[0]?.type === "flow" && !!sceneData.views[0].config.flowEdgeProperty, "シナリオは分岐フロービューが既定");
  const taskData = (await carol.req(`/api/databases/${taskDb?.id}`)).body;
  const tl = taskData.views?.find((v) => v.type === "timeline");
  ok(!!tl?.config.timelineBy && !!tl?.config.groupBy && !!tl?.config.timelineDependency, "タスクはタイムライン（職種別・依存関係つき）を持つ");
  const prologue = sceneData.rows?.find((r) => r.title === "プロローグ");
  ok((prologue?.charCount ?? 0) > 10, `シーン本文の文字数が自動で入る（${prologue?.charCount}）`);
  const backToB = await carol.req(`/api/pages/${sceneData.rows?.find((r) => r.title === "街へ向かう")?.id}/backlinks`);
  ok(backToB.body.some?.((p) => p.title.startsWith("第1話")), "選択肢ブロックの分岐先がバックリンクとして記録される");

  console.log("\n[6c] アクセスの足跡・ブロック");
  const logsRes = await admin.req("/api/admin/security/logs");
  ok(logsRes.status === 200 && logsRes.body.logs.some((l) => l.event === "login" && l.email === CAROL), "キャロルのログインが足跡に残っている");
  ok(logsRes.body.logs.some((l) => l.event === "login_denied" && l.email?.startsWith("nobody-")), "未登録アカウントのログイン試行も記録される");
  ok((await carol.req("/api/admin/security/logs")).status === 403, "メンバーは足跡を見られない");
  const sess = (await admin.req("/api/admin/security/sessions")).body;
  const carolSess = sess.find?.((x) => x.user?.email === CAROL);
  ok(!!carolSess?.deviceId && !!carolSess?.ip, "ログイン中の端末一覧に IP と端末IDが出る");
  const mine = sess.find?.((x) => x.current);
  ok(!!mine?.ip && (await admin.req("/api/admin/security/blocks", { method: "POST", json: { kind: "ip", value: mine.ip } })).status === 400, "自分の IP はブロックできない（締め出し防止）");
  const blk = await admin.req("/api/admin/security/blocks", { method: "POST", json: { kind: "device", value: carolSess.deviceId, reason: "テスト" } });
  ok(blk.status === 200 && blk.body.revokedSessions >= 1, "キャロルの端末をブロックするとログインが切断される");
  await sleep(300);
  ok((await carol.req("/api/me")).status === 403, "ブロックされた端末からは API に入れない");
  ok((await carol.req("/auth/dev-login", { method: "POST", json: { email: CAROL } })).status === 403, "ブロックされた端末からは再ログインもできない");
  const blockedLog = await waitFor(async () => (await admin.req("/api/admin/security/logs?event=blocked")).body.logs?.length > 0, 5000, 300);
  ok(!!blockedLog, "ブロックされたアクセスも足跡に残る");
  const blocks = (await admin.req("/api/admin/security/blocks")).body;
  const myBlock = blocks.find((b) => b.value === carolSess.deviceId);
  ok((await admin.req(`/api/admin/security/blocks/${myBlock.id}`, { method: "DELETE" })).status === 200, "ブロックを解除できる");
  await sleep(300);
  ok((await carol.login(CAROL, "キャロル")).status === 200, "解除後はまたログインできる");
  // IP 範囲のブロック（ローカルでは接続元 IP を指定して確認）
  const outsider = new Client("outsider", "203.0.113.77");
  ok((await admin.req("/api/admin/security/blocks", { method: "POST", json: { kind: "ip", value: "203.0.113.0/24", hours: 1 } })).status === 200, "IP の範囲（CIDR）をブロックできる");
  await sleep(300);
  ok((await outsider.req("/auth/config")).status === 403, "範囲内の IP からのアクセスは拒否される");
  const ipBlock = (await admin.req("/api/admin/security/blocks")).body.find((b) => b.value === "203.0.113.0/24");
  await admin.req(`/api/admin/security/blocks/${ipBlock.id}`, { method: "DELETE" });
  await sleep(300);
  ok((await outsider.req("/auth/config")).status === 200, "解除すると範囲内の IP も入れる");

  console.log("\n[6d] Notion からの取り込み（API）");
  const imp = await bob.req("/api/import/pages", {
    method: "POST",
    json: { items: [{ key: "a", title: `取り込み ${run}`, icon: "📥" }, { key: "b", parentKey: "a", title: "取り込んだ子" }] },
  });
  ok(imp.status === 200 && !!imp.body.ids?.a && !!imp.body.ids?.b, "ページを階層ごとまとめて作成できる");
  const impPages = (await carol.req("/api/pages")).body.pages;
  ok(impPages.find((p) => p.id === imp.body.ids.b)?.parentId === imp.body.ids.a, "親子関係のまま作られ、他のユーザーにも見える");
  ok((await carol.req("/api/import/pages", { method: "POST", json: { parentId: pageId, items: [{ key: "x", title: "不正" }] } })).status === 403, "閲覧のみのページの下には取り込めない");
  ok((await bob.req("/api/import/pages", { method: "POST", json: { parentId: pageId, items: [{ key: "x", title: "不正" }] } })).status === 403, "権限のないページの下には取り込めない");
  const impDb = await bob.req("/api/import/database", {
    method: "POST",
    json: {
      parentId: imp.body.ids.a,
      title: "バグ一覧",
      properties: [
        { name: "名前", type: "title" },
        { name: "ステータス", type: "status", config: { options: [{ id: "s1", name: "未対応", color: "gray", group: "todo" }, { id: "s2", name: "完了", color: "green", group: "done" }] } },
        { name: "発見日", type: "date" },
      ],
    },
  });
  ok(impDb.status === 201 && !!impDb.body.properties?.["ステータス"], "推定したプロパティでデータベースを作成できる");
  const impRows = await bob.req("/api/import/rows", {
    method: "POST",
    json: {
      databaseId: impDb.body.id,
      rows: [
        { key: "0", title: "ボタンが押せない", properties: { [impDb.body.properties["ステータス"]]: "s1", [impDb.body.properties["発見日"]]: { start: "2026-11-01", end: null } } },
        { key: "1", title: "音が鳴らない", properties: { [impDb.body.properties["ステータス"]]: "s2" } },
      ],
    },
  });
  ok(impRows.status === 200 && Object.keys(impRows.body.ids ?? {}).length === 2, "行をまとめて作成できる");
  const impDbData = (await carol.req(`/api/databases/${impDb.body.id}`)).body;
  ok(impDbData.rows?.length === 2 && impDbData.rows.find((r) => r.title === "ボタンが押せない")?.properties[impDb.body.properties["ステータス"]] === "s1", "行のプロパティ値が保存されている");
  ok(["table", "board", "calendar"].every((t) => impDbData.views?.some((v) => v.type === t)), "テーブル・ボード・カレンダーのビューが自動で作られる");
  ok((await bob.req("/api/import/rows", { method: "POST", json: { databaseId: imp.body.ids.a, rows: [{ key: "0", title: "x" }] } })).status === 400, "データベース以外には行を追加できない");
  const body = new Y.Doc();
  writeParagraph(body, `取り込んだ本文 ${run}`);
  const content = await bob.req(`/api/import/pages/${imp.body.ids.b}/content`, { method: "POST", raw: Y.encodeStateAsUpdate(body) });
  ok(content.status === 200, "本文（Yjs）を書き込める");
  const second = new Y.Doc();
  writeParagraph(second, "上書きされてはいけない");
  await bob.req(`/api/import/pages/${imp.body.ids.b}/content`, { method: "POST", raw: Y.encodeStateAsUpdate(second) });
  const ic = carol.connectDoc(imp.body.ids.b);
  ok(!!(await waitFor(() => ic.provider.synced && docText(ic.doc).includes(`取り込んだ本文 ${run}`))), "取り込んだ本文が開ける");
  ok(!docText(ic.doc).includes("上書きされてはいけない"), "すでに本文があるページは上書きしない");
  ic.provider.destroy();
  const impFound = await waitFor(async () => (await carol.req(`/api/search?q=${encodeURIComponent(`取り込んだ本文 ${run}`)}`)).body.some?.((x) => x.id === imp.body.ids.b), 15000, 500);
  ok(!!impFound, "取り込んだ本文が全文検索に出る");
  ok((await carol.req(`/api/import/pages/${pageId}/content`, { method: "POST", raw: Y.encodeStateAsUpdate(second) })).status === 403, "閲覧のみのページには本文を書き込めない");

  console.log("\n[6e] 検索インデックスの更新");
  const hitsOf = async (q, id) => ((await carol.req(`/api/search?q=${encodeURIComponent(q)}`)).body ?? []).filter?.((x) => x.id === id).length ?? 0;
  const renamed = `改名テスト${run}`;
  ok((await bob.req(`/api/pages/${imp.body.ids.a}`, { method: "PATCH", json: { title: renamed } })).status === 200, "ページ名を変更できる");
  ok(!!(await waitFor(async () => (await hitsOf(renamed, imp.body.ids.a)) === 1, 8000, 400)), "新しいページ名で検索でき、結果は1件だけ");
  const edit = bob.connectDoc(imp.body.ids.b);
  await waitFor(() => edit.provider.synced);
  writeParagraph(edit.doc, `追記した本文 ${run}`);
  ok(!!(await waitFor(async () => (await hitsOf(`追記した本文 ${run}`, imp.body.ids.b)) === 1, 15000, 500)), "本文を編集すると検索結果が更新される（重複しない）");
  ok((await hitsOf(`取り込んだ本文 ${run}`, imp.body.ids.b)) === 1, "編集前からある本文も1件だけヒットする");
  edit.provider.destroy();
  await sleep(300);
  await bob.req(`/api/pages/${imp.body.ids.a}`, { method: "DELETE" });
  ok((await bob.req(`/api/pages/${imp.body.ids.a}/permanent`, { method: "DELETE" })).status === 200, "ページを中のページごと完全に削除できる");
  ok((await hitsOf(`取り込んだ本文 ${run}`, imp.body.ids.b)) === 0 && (await hitsOf(renamed, imp.body.ids.a)) === 0, "完全に削除したページは検索に出ない");

  console.log("\n[6f] ボード（Excalidraw・Yjs）");
  const board = await admin.req("/api/pages", { method: "POST", json: { type: "board", title: `ボード ${run}` } });
  ok(board.status === 201, "ボードを作成できる");
  const ba = admin.connectDoc(board.body.id, "board-room");
  const bb = bob.connectDoc(board.body.id, "board-room");
  ok(!!(await waitFor(() => ba.provider.synced && bb.provider.synced)), "2人とも同じボードに接続できる");
  const boardWord = `ボードの文字${run}`;
  ba.doc.getMap("elements").set("t1", { id: "t1", type: "text", text: boardWord, originalText: boardWord, version: 1, isDeleted: false, x: 0, y: 0 });
  ok(!!(await waitFor(() => bb.doc.getMap("elements").get("t1")?.text === boardWord)), "片方が置いた要素がもう片方にリアルタイムで届く");
  bb.doc.getMap("elements").set("t1", { ...bb.doc.getMap("elements").get("t1"), x: 120, version: 2 });
  ok(!!(await waitFor(() => ba.doc.getMap("elements").get("t1")?.x === 120)), "移動などの変更も双方向に届く");
  const boardFound = await waitFor(async () => (await carol.req(`/api/search?q=${encodeURIComponent(boardWord)}`)).body.some?.((x) => x.id === board.body.id), 20000, 700);
  ok(!!boardFound, "ボード上の文字が全文検索に出る");
  // 閲覧のみのユーザーの書き込みはサーバーで捨てられる
  await admin.req(`/api/pages/${board.body.id}/permissions`, { method: "PUT", json: { restricted: true, defaultAccess: "view", permissions: [] } });
  const bc = carol.connectDoc(board.body.id, "board-room");
  await waitFor(() => bc.provider.synced);
  bc.doc.getMap("elements").set("evil", { id: "evil", type: "text", text: "閲覧者", version: 1 });
  await sleep(1500);
  ok(!ba.doc.getMap("elements").has("evil"), "閲覧のみのユーザーはボードを書き換えられない");
  ba.provider.destroy();
  bb.provider.destroy();
  bc.provider.destroy();
  await sleep(2500);
  const bdup = await admin.req(`/api/pages/${board.body.id}/duplicate`, { method: "POST", json: {} });
  const bd = admin.connectDoc(bdup.body.id, "board-room");
  ok(!!(await waitFor(() => bd.provider.synced && bd.doc.getMap("elements").get("t1")?.text === boardWord)), "ボードを複製すると要素もコピーされる");
  bd.provider.destroy();

  console.log("\n[7] ユーザーの削除");
  ok((await admin.req(`/api/admin/allowed/${encodeURIComponent(BOB)}`, { method: "DELETE" })).status === 200, "管理者がボブの登録を削除できる");
  ok((await bob.req("/api/me")).status === 401, "削除されたボブは即座にログアウト扱いになる");
  ok((await bob.login(BOB)).status === 403, "ボブは再ログインもできない");

  console.log(failed ? `\n${failed} 件失敗しました` : "\nすべて成功しました");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
