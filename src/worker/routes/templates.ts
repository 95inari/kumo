import { Hono } from "hono";
import { generateKeyBetween } from "fractional-indexing";
import type { AppEnv, Env } from "../env";
import { H_USER } from "../env";
import type { PropertyConfig, PropertyType, User, ViewConfig, ViewType, SelectOption } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { getPageAccess } from "../access";
import { notify } from "../hub";
import { headerJson, newId, now } from "../lib/util";
import { docStub, insertPage, sortKeyFor } from "../lib/pages";
import { buildDoc, type SeedBlock } from "../lib/doc-builder";

/** テンプレートからのプロジェクト一括作成（ゲーム開発プロジェクトなど） */
export const templateRoutes = new Hono<AppEnv>();

// ---------- 小さなヘルパー ----------
const jstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const range = (start: string, a: number, b?: number) => ({ start: addDays(start, a), end: b == null ? null : addDays(start, b) });
const opts = (spec: [string, string, SelectOption["group"]?][]): SelectOption[] =>
  spec.map(([name, color, group]) => ({ id: newId(), name, color, ...(group ? { group } : {}) }));
const optId = (o: SelectOption[], name: string) => o.find((x) => x.name === name)!.id;

interface PropSpec {
  key: string;
  name: string;
  type: PropertyType;
  config?: PropertyConfig;
}
interface ViewSpec {
  name: string;
  type: ViewType;
  config?: (p: Record<string, string>) => ViewConfig;
}

async function createDatabase(
  env: Env,
  user: User,
  parentId: string,
  title: string,
  icon: string,
  props: PropSpec[],
): Promise<{ id: string; p: Record<string, string> }> {
  const id = await insertPage(env, user, { type: "database", parentId, title, icon, fullWidth: true });
  const p: Record<string, string> = {};
  let key: string | null = null;
  const stmts = [];
  for (const spec of props) {
    const pid = newId();
    p[spec.key] = pid;
    key = generateKeyBetween(key, null);
    stmts.push(
      env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
        pid,
        id,
        spec.name,
        spec.type,
        JSON.stringify(spec.config ?? {}),
        key,
        now(),
      ),
    );
  }
  await env.DB.batch(stmts);
  return { id, p };
}

async function addViews(env: Env, databaseId: string, p: Record<string, string>, views: ViewSpec[]) {
  let key: string | null = null;
  await env.DB.batch(
    views.map((v) => {
      key = generateKeyBetween(key, null);
      return env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
        newId(),
        databaseId,
        v.name,
        v.type,
        JSON.stringify(v.config ? v.config(p) : {}),
        key,
        now(),
      );
    }),
  );
}

async function addRow(env: Env, user: User, databaseId: string, title: string, properties: Record<string, unknown>, icon?: string) {
  return insertPage(env, user, { type: "doc", parentId: databaseId, databaseId, title, icon: icon ?? null, properties });
}

async function setProps(env: Env, rowId: string, properties: Record<string, unknown>) {
  const row = await env.DB.prepare("SELECT properties FROM pages WHERE id = ?").bind(rowId).first<{ properties: string }>();
  const merged = { ...(row ? JSON.parse(row.properties) : {}), ...properties };
  await env.DB.prepare("UPDATE pages SET properties = ? WHERE id = ?").bind(JSON.stringify(merged), rowId).run();
}

async function seedContent(env: Env, user: User, pageId: string, blocks: SeedBlock[]) {
  const stub = await docStub(env, pageId);
  await stub.fetch("https://do/init", { method: "POST", body: buildDoc(blocks), headers: { [H_USER]: headerJson(user) } });
}

// ---------- ゲーム開発プロジェクト ----------
templateRoutes.post("/game-project", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ title?: string; startDate?: string; parentId?: string | null }>().catch(() => ({}) as Record<string, never>);
  const title = (body.title ?? "").trim() || "新しいゲームプロジェクト";
  const start = /^\d{4}-\d{2}-\d{2}$/.test(body.startDate ?? "") ? body.startDate! : jstToday();
  const parentId = body.parentId ?? null;
  if (parentId) {
    const { access } = await getPageAccess(c.env, user, parentId);
    if (!atLeast(access, "edit")) return c.json({ error: "forbidden" }, 403);
  }
  const env = c.env;

  // 1) ルートページ
  const rootId = await insertPage(env, user, {
    type: "doc",
    parentId,
    title,
    icon: "🎮",
    sortKey: await sortKeyFor(env, parentId),
    fullWidth: false,
  });

  // 2) データベース（先に器を作ってリレーションを張る）
  const status4 = opts([
    ["未着手", "gray", "todo"],
    ["進行中", "blue", "in_progress"],
    ["レビュー", "purple", "in_progress"],
    ["完了", "green", "done"],
  ]);
  const roles = opts([
    ["プランナー", "yellow"],
    ["プログラム", "blue"],
    ["アート", "pink"],
    ["シナリオ", "purple"],
    ["サウンド", "orange"],
    ["UI", "brown"],
    ["QA", "green"],
  ]);
  const priorities = opts([
    ["高", "red"],
    ["中", "yellow"],
    ["低", "gray"],
  ]);
  const msStatus = opts([
    ["予定", "gray", "todo"],
    ["進行中", "blue", "in_progress"],
    ["達成", "green", "done"],
  ]);
  const sprintStatus = opts([
    ["予定", "gray", "todo"],
    ["実施中", "blue", "in_progress"],
    ["終了", "green", "done"],
  ]);
  const bugStatus = opts([
    ["未対応", "red", "todo"],
    ["対応中", "blue", "in_progress"],
    ["確認待ち", "purple", "in_progress"],
    ["完了", "green", "done"],
  ]);
  const severity = opts([
    ["S（進行不能）", "red"],
    ["A（重大）", "orange"],
    ["B（通常）", "yellow"],
    ["C（軽微）", "gray"],
  ]);
  const assetKinds = opts([
    ["2D", "pink"],
    ["3D", "purple"],
    ["アニメーション", "blue"],
    ["エフェクト", "orange"],
    ["UI", "brown"],
    ["BGM", "green"],
    ["SE", "yellow"],
    ["ボイス", "red"],
  ]);
  const assetStatus = opts([
    ["未着手", "gray", "todo"],
    ["制作中", "blue", "in_progress"],
    ["チェック中", "purple", "in_progress"],
    ["完成", "green", "done"],
  ]);
  const charRoles = opts([
    ["主人公", "blue"],
    ["ヒロイン", "pink"],
    ["ライバル", "orange"],
    ["敵", "red"],
    ["サブ", "gray"],
  ]);
  const sceneStatus = opts([
    ["プロット", "gray", "todo"],
    ["初稿", "yellow", "in_progress"],
    ["推敲", "orange", "in_progress"],
    ["確定", "blue", "done"],
    ["実装済", "green", "done"],
  ]);
  const chapters = opts([
    ["第1章", "blue"],
    ["第2章", "purple"],
    ["第3章", "pink"],
  ]);
  const routes = opts([
    ["共通", "gray"],
    ["Aルート", "blue"],
    ["Bルート", "pink"],
  ]);

  const ms = await createDatabase(env, user, rootId, "マイルストーン", "🏁", [
    { key: "title", name: "名前", type: "title" },
    { key: "period", name: "期間", type: "date" },
    { key: "status", name: "状態", type: "status", config: { options: msStatus } },
    { key: "goal", name: "達成条件", type: "text" },
  ]);
  const sprints = await createDatabase(env, user, rootId, "スプリント", "🏃", [
    { key: "title", name: "名前", type: "title" },
    { key: "period", name: "期間", type: "date" },
    { key: "status", name: "状態", type: "status", config: { options: sprintStatus } },
    { key: "goal", name: "スプリント目標", type: "text" },
  ]);
  const tasks = await createDatabase(env, user, rootId, "タスク", "✅", [
    { key: "title", name: "名前", type: "title" },
    { key: "status", name: "ステータス", type: "status", config: { options: status4 } },
    { key: "assignee", name: "担当", type: "person" },
    { key: "role", name: "職種", type: "select", config: { options: roles } },
    { key: "priority", name: "優先度", type: "select", config: { options: priorities } },
    { key: "period", name: "期間", type: "date" },
    { key: "estimate", name: "見積（時間）", type: "number", config: { numberFormat: "number" } },
    { key: "milestone", name: "マイルストーン", type: "relation", config: { relationDatabaseId: ms.id } },
    { key: "sprint", name: "スプリント", type: "relation", config: { relationDatabaseId: sprints.id } },
  ]);
  // 自己参照リレーション（前提タスク）は DB の ID が決まってから
  const depId = newId();
  await env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'relation', ?, ?, ?)")
    .bind(depId, tasks.id, "前提タスク", JSON.stringify({ relationDatabaseId: tasks.id }), "z0", now())
    .run();
  tasks.p.depends = depId;

  const bugs = await createDatabase(env, user, rootId, "バグ", "🐞", [
    { key: "title", name: "名前", type: "title" },
    { key: "status", name: "ステータス", type: "status", config: { options: bugStatus } },
    { key: "severity", name: "重要度", type: "select", config: { options: severity } },
    { key: "assignee", name: "担当", type: "person" },
    { key: "build", name: "ビルド", type: "text" },
    { key: "steps", name: "再現手順", type: "text" },
    { key: "found", name: "発見日", type: "created_time" },
  ]);
  const assets = await createDatabase(env, user, rootId, "アセット", "🎨", [
    { key: "title", name: "名前", type: "title" },
    { key: "kind", name: "種別", type: "select", config: { options: assetKinds } },
    { key: "status", name: "ステータス", type: "status", config: { options: assetStatus } },
    { key: "assignee", name: "担当", type: "person" },
    { key: "due", name: "期限", type: "date" },
    { key: "drive", name: "Drive リンク", type: "url" },
  ]);
  const chars = await createDatabase(env, user, rootId, "キャラクター", "👤", [
    { key: "title", name: "名前", type: "title" },
    { key: "role", name: "役割", type: "select", config: { options: charRoles } },
    { key: "cv", name: "CV", type: "text" },
    { key: "art", name: "立ち絵", type: "files" },
    { key: "profile", name: "プロフィール", type: "text" },
  ]);
  const scenes = await createDatabase(env, user, rootId, "シナリオ", "🎬", [
    { key: "title", name: "シーン名", type: "title" },
    { key: "status", name: "ステータス", type: "status", config: { options: sceneStatus } },
    { key: "chapter", name: "章", type: "select", config: { options: chapters } },
    { key: "route", name: "ルート", type: "select", config: { options: routes } },
    { key: "cast", name: "登場キャラ", type: "relation", config: { relationDatabaseId: chars.id } },
    { key: "writer", name: "担当", type: "person" },
    { key: "chars", name: "文字数", type: "char_count" },
  ]);
  const nextId = newId();
  await env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'relation', ?, ?, ?)")
    .bind(nextId, scenes.id, "次のシーン", JSON.stringify({ relationDatabaseId: scenes.id }), "z0", now())
    .run();
  scenes.p.next = nextId;

  // 3) ビュー
  const me = { id: "f-me", propertyId: "", operator: "contains" as const, value: "__me__" };
  await addViews(env, ms.id, ms.p, [
    { name: "タイムライン", type: "timeline", config: (p) => ({ timelineBy: p.period, timelineZoom: "month" }) },
    { name: "一覧", type: "table" },
  ]);
  await addViews(env, sprints.id, sprints.p, [
    { name: "一覧", type: "table" },
    { name: "タイムライン", type: "timeline", config: (p) => ({ timelineBy: p.period, timelineZoom: "week" }) },
  ]);
  await addViews(env, tasks.id, tasks.p, [
    {
      name: "スケジュール",
      type: "timeline",
      config: (p) => ({ timelineBy: p.period, timelineZoom: "week", groupBy: p.role, timelineDependency: p.depends, timelineColumns: [p.assignee] }),
    },
    { name: "ボード", type: "board", config: (p) => ({ groupBy: p.status }) },
    { name: "自分のタスク", type: "table", config: (p) => ({ filters: [{ ...me, propertyId: p.assignee }], sorts: [{ propertyId: p.period, direction: "asc" }] }) },
    { name: "すべて", type: "table" },
    { name: "カレンダー", type: "calendar", config: (p) => ({ calendarBy: p.period }) },
  ]);
  await addViews(env, bugs.id, bugs.p, [
    { name: "ボード", type: "board", config: (p) => ({ groupBy: p.status }) },
    { name: "一覧", type: "table", config: (p) => ({ sorts: [{ propertyId: p.severity, direction: "asc" }] }) },
  ]);
  await addViews(env, assets.id, assets.p, [
    { name: "一覧", type: "table" },
    { name: "制作状況", type: "board", config: (p) => ({ groupBy: p.status }) },
  ]);
  await addViews(env, chars.id, chars.p, [
    { name: "ギャラリー", type: "gallery", config: (p) => ({ cardPreview: p.art, cardSize: "medium" }) },
    { name: "一覧", type: "table" },
  ]);
  await addViews(env, scenes.id, scenes.p, [
    { name: "分岐フロー", type: "flow", config: (p) => ({ flowEdgeProperty: p.next, flowCardProperties: [p.status, p.chapter, p.chars] }) },
    { name: "一覧", type: "table" },
    { name: "進捗", type: "board", config: (p) => ({ groupBy: p.status }) },
  ]);

  // 4) サンプルデータ
  const msRows = {
    proto: await addRow(env, user, ms.id, "プロトタイプ", { [ms.p.period]: range(start, 0, 30), [ms.p.status]: optId(msStatus, "進行中"), [ms.p.goal]: "コアループが遊べる" }),
    alpha: await addRow(env, user, ms.id, "α版", { [ms.p.period]: range(start, 31, 75), [ms.p.status]: optId(msStatus, "予定"), [ms.p.goal]: "全機能が仮素材で動く" }),
    beta: await addRow(env, user, ms.id, "β版", { [ms.p.period]: range(start, 76, 120), [ms.p.status]: optId(msStatus, "予定"), [ms.p.goal]: "素材がそろい、通しで遊べる" }),
    master: await addRow(env, user, ms.id, "マスターアップ", { [ms.p.period]: range(start, 135), [ms.p.status]: optId(msStatus, "予定"), [ms.p.goal]: "審査提出" }),
    release: await addRow(env, user, ms.id, "リリース", { [ms.p.period]: range(start, 150), [ms.p.status]: optId(msStatus, "予定") }),
  };
  const sp1 = await addRow(env, user, sprints.id, "Sprint 1", { [sprints.p.period]: range(start, 0, 13), [sprints.p.status]: optId(sprintStatus, "実施中"), [sprints.p.goal]: "企画を固めて触れるものを作る" });
  const sp2 = await addRow(env, user, sprints.id, "Sprint 2", { [sprints.p.period]: range(start, 14, 27), [sprints.p.status]: optId(sprintStatus, "予定") });

  const t = (name: string, role: string, a: number, b: number, status: string, prio: string, est: number, sprint: string, assignee = true) =>
    addRow(env, user, tasks.id, name, {
      [tasks.p.role]: optId(roles, role),
      [tasks.p.period]: range(start, a, b),
      [tasks.p.status]: optId(status4, status),
      [tasks.p.priority]: optId(priorities, prio),
      [tasks.p.estimate]: est,
      [tasks.p.milestone]: [msRows.proto],
      [tasks.p.sprint]: [sprint],
      ...(assignee ? { [tasks.p.assignee]: [user.id] } : {}),
    });
  // 依存関係（前提タスク）と日程が矛盾しないサンプル
  const tGdd = await t("企画書・GDD の作成", "プランナー", 0, 6, "進行中", "高", 16, sp1);
  const tCore = await t("コアループのプロトタイプ実装", "プログラム", 7, 20, "未着手", "高", 40, sp1);
  const tChar = await t("主人公・ヒロインのキャラクターデザイン", "アート", 3, 16, "未着手", "中", 24, sp1, false);
  const tBgm = await t("仮 BGM・SE の用意", "サウンド", 10, 20, "未着手", "低", 8, sp2, false);
  const tPro = await t("プロローグのシナリオ", "シナリオ", 7, 20, "未着手", "中", 12, sp1, false);
  const tTest = await t("プロトタイプ社内テスト", "QA", 21, 25, "未着手", "高", 8, sp2);
  await setProps(env, tCore, { [tasks.p.depends]: [tGdd] });
  await setProps(env, tTest, { [tasks.p.depends]: [tCore, tChar] });
  await setProps(env, tPro, { [tasks.p.depends]: [tGdd] });
  void tBgm;

  await addRow(env, user, bugs.id, "タイトル画面でボタンを連打すると二重遷移する", {
    [bugs.p.status]: optId(bugStatus, "未対応"),
    [bugs.p.severity]: optId(severity, "B（通常）"),
    [bugs.p.build]: "proto-0.1",
    [bugs.p.steps]: "1. タイトル画面を開く 2. スタートを素早く2回押す",
  });
  await addRow(env, user, assets.id, "主人公 立ち絵（通常）", {
    [assets.p.kind]: optId(assetKinds, "2D"),
    [assets.p.status]: optId(assetStatus, "未着手"),
    [assets.p.due]: range(start, 16),
  });
  await addRow(env, user, assets.id, "タイトル BGM", { [assets.p.kind]: optId(assetKinds, "BGM"), [assets.p.status]: optId(assetStatus, "未着手"), [assets.p.due]: range(start, 20) });

  const cYu = await addRow(env, user, chars.id, "ユウ", { [chars.p.role]: optId(charRoles, "主人公"), [chars.p.profile]: "高校2年生。好奇心が強い。" }, "🧑");
  const cMina = await addRow(env, user, chars.id, "ミナ", { [chars.p.role]: optId(charRoles, "ヒロイン"), [chars.p.profile]: "転校生。何かを隠している。" }, "👧");

  const sc = (name: string, chapter: string, route: string, status: string) =>
    addRow(env, user, scenes.id, name, {
      [scenes.p.chapter]: optId(chapters, chapter),
      [scenes.p.route]: optId(routes, route),
      [scenes.p.status]: optId(sceneStatus, status),
      [scenes.p.cast]: [cYu, cMina],
    });
  const sPro = await sc("プロローグ", "第1章", "共通", "初稿");
  const s1 = await sc("第1話「放課後の約束」", "第1章", "共通", "プロット");
  const sA = await sc("森へ向かう", "第2章", "Aルート", "プロット");
  const sB = await sc("街へ向かう", "第2章", "Bルート", "プロット");
  await setProps(env, sPro, { [scenes.p.next]: [s1] });
  await setProps(env, s1, { [scenes.p.next]: [sA, sB] });

  // 5) 本文
  const gddId = await insertPage(env, user, { type: "doc", parentId: rootId, title: "ゲームデザインドキュメント（GDD）", icon: "📘" });
  const boardId = await insertPage(env, user, { type: "board", parentId: rootId, title: "アイデアボード", icon: "💡" });

  await seedContent(env, user, rootId, [
    { type: "callout", emoji: "🎮", color: "blue", text: "ジャンル・プラットフォーム・ターゲット・開発期間をここに書きましょう。" },
    { type: "heading", level: 2, text: "スケジュール" },
    { type: "paragraph", text: "マイルストーンとタスクはタイムライン（ガント）で管理できます。担当をつけると「マイタスク」と毎朝の期限通知に出ます。" },
    { type: "databaseEmbed", pageId: ms.id },
    { type: "databaseEmbed", pageId: tasks.id },
    { type: "heading", level: 2, text: "シナリオ" },
    { type: "paragraph", text: "シーンを「次のシーン」でつなぐと分岐フローに表示されます。シーンを開いて /セリフ で台本を書けます。" },
    { type: "databaseEmbed", pageId: scenes.id },
    { type: "heading", level: 2, text: "資料・共有フォルダ" },
    { type: "paragraph", text: "Google ドライブのフォルダやスプレッドシートのリンクを空の行に貼り付けると、ここに埋め込まれます。" },
    { type: "embed", url: "" },
    { type: "heading", level: 2, text: "ドキュメント" },
    { type: "pageLink", pageId: gddId },
    { type: "pageLink", pageId: boardId },
  ]);
  await seedContent(env, user, gddId, [
    { type: "toc" },
    { type: "heading", level: 1, text: "コンセプト" },
    { type: "paragraph", text: "一言で言うと、どんなゲームか。" },
    { type: "heading", level: 1, text: "ターゲット・プラットフォーム" },
    { type: "bulletListItem", text: "ターゲット：" },
    { type: "bulletListItem", text: "プラットフォーム：" },
    { type: "heading", level: 1, text: "コアループ" },
    { type: "paragraph", text: "プレイヤーが繰り返す行動と報酬の流れ。" },
    { type: "heading", level: 1, text: "ゲームシステム" },
    { type: "heading", level: 1, text: "操作方法" },
    { type: "heading", level: 1, text: "レベルデザイン" },
    { type: "heading", level: 1, text: "キャラクター・世界観" },
    { type: "databaseEmbed", pageId: chars.id },
    { type: "heading", level: 1, text: "UI / UX" },
    { type: "heading", level: 1, text: "サウンド" },
    { type: "heading", level: 1, text: "マネタイズ" },
    { type: "heading", level: 1, text: "技術仕様" },
    { type: "bulletListItem", text: "エンジン：" },
    { type: "bulletListItem", text: "バージョン管理：" },
  ]);
  await seedContent(env, user, sPro, [
    { type: "direction", text: "放課後の教室。窓から夕日が差し込んでいる。" },
    { type: "dialogue", speaker: "ユウ", text: "……もうこんな時間か。" },
    { type: "dialogue", speaker: "ミナ", text: "ユウくん、まだ残ってたの？", expression: "驚き" },
    { type: "dialogue", speaker: "ユウ", text: "ああ、ちょっと考えごと。" },
    { type: "dialogue", speaker: "ミナ", text: "ふーん。じゃあ、一緒に帰ろうよ。", expression: "笑顔" },
  ]);
  await seedContent(env, user, s1, [
    { type: "direction", text: "帰り道。分かれ道で二人は立ち止まる。" },
    { type: "dialogue", speaker: "ミナ", text: "ねえ、どっちに行く？" },
    { type: "choice", text: "森の小道を行く", pageId: sA },
    { type: "choice", text: "商店街を通る", pageId: sB },
  ]);

  await notify(env, { type: "pages" });
  return c.json({ id: rootId }, 201);
});
