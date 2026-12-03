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
import { dayKey, userTimeZone } from "../lib/time";
import type { Translate } from "../i18n";
import { createKnowledgeDatabase } from "../lib/knowledge";

/** テンプレートからのプロジェクト一括作成（ゲーム開発プロジェクトなど） */
export const templateRoutes = new Hono<AppEnv>();

// ---------- 小さなヘルパー ----------
const addDays = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const range = (start: string, a: number, b?: number) => ({ start: addDays(start, a), end: b == null ? null : addDays(start, b) });
const opts = (spec: [string, string, SelectOption["group"]?][]): SelectOption[] =>
  spec.map(([name, color, group]) => ({ id: newId(), name, color, ...(group ? { group } : {}) }));
const optId = (o: SelectOption[], name: string) => o.find((x) => x.name === name)!.id;

export interface PropSpec {
  key: string;
  name: string;
  type: PropertyType;
  config?: PropertyConfig;
}
export interface ViewSpec {
  name: string;
  type: ViewType;
  config?: (p: Record<string, string>) => ViewConfig;
}

export async function createDatabase(
  env: Env,
  user: User,
  parentId: string | null,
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

export async function addViews(env: Env, databaseId: string, p: Record<string, string>, views: ViewSpec[]) {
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

export async function seedContent(env: Env, user: User, pageId: string, blocks: SeedBlock[]) {
  const stub = await docStub(env, pageId);
  await stub.fetch("https://do/init", { method: "POST", body: buildDoc(blocks), headers: { [H_USER]: headerJson(user) } });
}

// ---------- ナレッジベース（lib/knowledge.ts） ----------
templateRoutes.post("/knowledge", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ title?: string; parentId?: string | null }>().catch(() => ({}) as Record<string, never>);
  const parentId = body.parentId ?? null;
  if (parentId) {
    const { access } = await getPageAccess(c.env, user, parentId);
    if (!atLeast(access, "edit")) return c.json({ error: "forbidden" }, 403);
  }
  const id = await createKnowledgeDatabase(c.env, user, c.get("t"), parentId, body.title);
  await notify(c.env, { type: "pages", ids: [id] });
  return c.json({ id }, 201);
});

// ---------- ゲーム開発プロジェクト ----------
templateRoutes.post("/game-project", async (c) => {
  // 名前・選択肢・サンプルの中身は、作る人の言語で作る（選択肢は同じ t() の結果どうしで引き当てる）
  const user = c.get("user");
  const body = await c.req.json<{ title?: string; startDate?: string; parentId?: string | null }>().catch(() => ({}) as Record<string, never>);
  const parentId = body.parentId ?? null;
  if (parentId) {
    const { access } = await getPageAccess(c.env, user, parentId);
    if (!atLeast(access, "edit")) return c.json({ error: "forbidden" }, 403);
  }
  const id = await createGameProject(c.env, c.get("t"), user, { title: body.title, startDate: body.startDate, parentId });
  return c.json({ id }, 201);
});

/**
 * ゲーム開発プロジェクトを一括で作る（中身は t の言語で）。デモの見本づくりにも使う。
 * 開始日の既定は、作る人のタイムゾーンでの今日。
 */
export async function createGameProject(
  env: Env,
  t: Translate,
  user: User,
  options: { title?: string; startDate?: string; parentId?: string | null } = {},
): Promise<string> {
  const title = (options.title ?? "").trim() || t("新しいゲームプロジェクト");
  const start = /^\d{4}-\d{2}-\d{2}$/.test(options.startDate ?? "") ? options.startDate! : dayKey(Date.now(), userTimeZone(env, user.timezone));
  const parentId = options.parentId ?? null;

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
    [t("未着手"), "gray", "todo"],
    [t("進行中"), "blue", "in_progress"],
    [t("レビュー"), "purple", "in_progress"],
    [t("完了"), "green", "done"],
  ]);
  const roles = opts([
    [t("プランナー"), "yellow"],
    [t("プログラム"), "blue"],
    [t("アート"), "pink"],
    [t("シナリオ"), "purple"],
    [t("サウンド"), "orange"],
    ["UI", "brown"],
    ["QA", "green"],
  ]);
  const priorities = opts([
    [t("高"), "red"],
    [t("中"), "yellow"],
    [t("低"), "gray"],
  ]);
  const msStatus = opts([
    [t("予定"), "gray", "todo"],
    [t("進行中"), "blue", "in_progress"],
    [t("達成"), "green", "done"],
  ]);
  const sprintStatus = opts([
    [t("予定"), "gray", "todo"],
    [t("実施中"), "blue", "in_progress"],
    [t("終了::ステータス"), "green", "done"],
  ]);
  const bugStatus = opts([
    [t("未対応"), "red", "todo"],
    [t("対応中"), "blue", "in_progress"],
    [t("確認待ち"), "purple", "in_progress"],
    [t("完了"), "green", "done"],
  ]);
  const severity = opts([
    [t("S（進行不能）"), "red"],
    [t("A（重大）"), "orange"],
    [t("B（通常）"), "yellow"],
    [t("C（軽微）"), "gray"],
  ]);
  const assetKinds = opts([
    ["2D", "pink"],
    ["3D", "purple"],
    [t("アニメーション"), "blue"],
    [t("エフェクト"), "orange"],
    ["UI", "brown"],
    ["BGM", "green"],
    ["SE", "yellow"],
    [t("ボイス"), "red"],
  ]);
  const assetStatus = opts([
    [t("未着手"), "gray", "todo"],
    [t("制作中"), "blue", "in_progress"],
    [t("チェック中"), "purple", "in_progress"],
    [t("完成"), "green", "done"],
  ]);
  const charRoles = opts([
    [t("主人公"), "blue"],
    [t("ヒロイン"), "pink"],
    [t("ライバル"), "orange"],
    [t("敵"), "red"],
    [t("サブ"), "gray"],
  ]);
  const sceneStatus = opts([
    [t("プロット"), "gray", "todo"],
    [t("初稿"), "yellow", "in_progress"],
    [t("推敲"), "orange", "in_progress"],
    [t("確定"), "blue", "done"],
    [t("実装済"), "green", "done"],
  ]);
  const chapters = opts([
    [t("第1章"), "blue"],
    [t("第2章"), "purple"],
    [t("第3章"), "pink"],
  ]);
  const routes = opts([
    [t("共通"), "gray"],
    [t("Aルート"), "blue"],
    [t("Bルート"), "pink"],
  ]);

  const ms = await createDatabase(env, user, rootId, t("マイルストーン"), "🏁", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "period", name: t("期間"), type: "date" },
    { key: "status", name: t("状態::プロパティ"), type: "status", config: { options: msStatus } },
    { key: "goal", name: t("達成条件"), type: "text" },
  ]);
  const sprints = await createDatabase(env, user, rootId, t("スプリント"), "🏃", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "period", name: t("期間"), type: "date" },
    { key: "status", name: t("状態::プロパティ"), type: "status", config: { options: sprintStatus } },
    { key: "goal", name: t("スプリント目標"), type: "text" },
  ]);
  const tasks = await createDatabase(env, user, rootId, t("タスク"), "✅", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "status", name: t("ステータス"), type: "status", config: { options: status4 } },
    { key: "assignee", name: t("担当"), type: "person" },
    { key: "role", name: t("職種"), type: "select", config: { options: roles } },
    { key: "priority", name: t("優先度"), type: "select", config: { options: priorities } },
    { key: "period", name: t("期間"), type: "date" },
    { key: "estimate", name: t("見積（時間）"), type: "number", config: { numberFormat: "number" } },
    { key: "milestone", name: t("マイルストーン"), type: "relation", config: { relationDatabaseId: ms.id } },
    { key: "sprint", name: t("スプリント"), type: "relation", config: { relationDatabaseId: sprints.id } },
  ]);
  // 自己参照リレーション（前提タスク）は DB の ID が決まってから
  const depId = newId();
  await env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'relation', ?, ?, ?)")
    .bind(depId, tasks.id, t("前提タスク"), JSON.stringify({ relationDatabaseId: tasks.id }), "z0", now())
    .run();
  tasks.p.depends = depId;

  const bugs = await createDatabase(env, user, rootId, t("バグ"), "🐞", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "status", name: t("ステータス"), type: "status", config: { options: bugStatus } },
    { key: "severity", name: t("重要度"), type: "select", config: { options: severity } },
    { key: "assignee", name: t("担当"), type: "person" },
    { key: "build", name: t("ビルド"), type: "text" },
    { key: "steps", name: t("再現手順"), type: "text" },
    { key: "found", name: t("発見日"), type: "created_time" },
  ]);
  const assets = await createDatabase(env, user, rootId, t("アセット"), "🎨", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "kind", name: t("種別"), type: "select", config: { options: assetKinds } },
    { key: "status", name: t("ステータス"), type: "status", config: { options: assetStatus } },
    { key: "assignee", name: t("担当"), type: "person" },
    { key: "due", name: t("期限"), type: "date" },
    { key: "drive", name: t("Drive リンク"), type: "url" },
  ]);
  const chars = await createDatabase(env, user, rootId, t("キャラクター"), "👤", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "role", name: t("役割"), type: "select", config: { options: charRoles } },
    { key: "cv", name: "CV", type: "text" },
    { key: "art", name: t("立ち絵"), type: "files" },
    { key: "profile", name: t("プロフィール"), type: "text" },
  ]);
  const scenes = await createDatabase(env, user, rootId, t("シナリオ"), "🎬", [
    { key: "title", name: t("シーン名"), type: "title" },
    { key: "status", name: t("ステータス"), type: "status", config: { options: sceneStatus } },
    { key: "chapter", name: t("章"), type: "select", config: { options: chapters } },
    { key: "route", name: t("ルート"), type: "select", config: { options: routes } },
    { key: "cast", name: t("登場キャラ"), type: "relation", config: { relationDatabaseId: chars.id } },
    { key: "writer", name: t("担当"), type: "person" },
    { key: "chars", name: t("文字数"), type: "char_count" },
  ]);
  const nextId = newId();
  await env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'relation', ?, ?, ?)")
    .bind(nextId, scenes.id, t("次のシーン"), JSON.stringify({ relationDatabaseId: scenes.id }), "z0", now())
    .run();
  scenes.p.next = nextId;

  // 3) ビュー
  const me = { id: "f-me", propertyId: "", operator: "contains" as const, value: "__me__" };
  await addViews(env, ms.id, ms.p, [
    { name: t("タイムライン"), type: "timeline", config: (p) => ({ timelineBy: p.period, timelineZoom: "month" }) },
    { name: t("一覧"), type: "table" },
  ]);
  await addViews(env, sprints.id, sprints.p, [
    { name: t("一覧"), type: "table" },
    { name: t("タイムライン"), type: "timeline", config: (p) => ({ timelineBy: p.period, timelineZoom: "week" }) },
  ]);
  await addViews(env, tasks.id, tasks.p, [
    {
      name: t("スケジュール"),
      type: "timeline",
      config: (p) => ({ timelineBy: p.period, timelineZoom: "week", groupBy: p.role, timelineDependency: p.depends, timelineColumns: [p.assignee] }),
    },
    { name: t("ボード::ビュー"), type: "board", config: (p) => ({ groupBy: p.status }) },
    { name: t("自分のタスク"), type: "table", config: (p) => ({ filters: [{ ...me, propertyId: p.assignee }], sorts: [{ propertyId: p.period, direction: "asc" }] }) },
    { name: t("すべて"), type: "table" },
    { name: t("カレンダー"), type: "calendar", config: (p) => ({ calendarBy: p.period }) },
  ]);
  await addViews(env, bugs.id, bugs.p, [
    { name: t("ボード::ビュー"), type: "board", config: (p) => ({ groupBy: p.status }) },
    { name: t("一覧"), type: "table", config: (p) => ({ sorts: [{ propertyId: p.severity, direction: "asc" }] }) },
  ]);
  await addViews(env, assets.id, assets.p, [
    { name: t("一覧"), type: "table" },
    { name: t("制作状況"), type: "board", config: (p) => ({ groupBy: p.status }) },
  ]);
  await addViews(env, chars.id, chars.p, [
    { name: t("ギャラリー"), type: "gallery", config: (p) => ({ cardPreview: p.art, cardSize: "medium" }) },
    { name: t("一覧"), type: "table" },
  ]);
  await addViews(env, scenes.id, scenes.p, [
    { name: t("分岐フロー"), type: "flow", config: (p) => ({ flowEdgeProperty: p.next, flowCardProperties: [p.status, p.chapter, p.chars] }) },
    { name: t("一覧"), type: "table" },
    { name: t("進捗"), type: "board", config: (p) => ({ groupBy: p.status }) },
  ]);

  // 4) サンプルデータ
  const msRows = {
    proto: await addRow(env, user, ms.id, t("プロトタイプ"), { [ms.p.period]: range(start, 0, 30), [ms.p.status]: optId(msStatus, t("進行中")), [ms.p.goal]: t("コアループが遊べる") }),
    alpha: await addRow(env, user, ms.id, t("α版"), { [ms.p.period]: range(start, 31, 75), [ms.p.status]: optId(msStatus, t("予定")), [ms.p.goal]: t("全機能が仮素材で動く") }),
    beta: await addRow(env, user, ms.id, t("β版"), { [ms.p.period]: range(start, 76, 120), [ms.p.status]: optId(msStatus, t("予定")), [ms.p.goal]: t("素材がそろい、通しで遊べる") }),
    master: await addRow(env, user, ms.id, t("マスターアップ"), { [ms.p.period]: range(start, 135), [ms.p.status]: optId(msStatus, t("予定")), [ms.p.goal]: t("審査提出") }),
    release: await addRow(env, user, ms.id, t("リリース"), { [ms.p.period]: range(start, 150), [ms.p.status]: optId(msStatus, t("予定")) }),
  };
  const sp1 = await addRow(env, user, sprints.id, "Sprint 1", { [sprints.p.period]: range(start, 0, 13), [sprints.p.status]: optId(sprintStatus, t("実施中")), [sprints.p.goal]: t("企画を固めて触れるものを作る") });
  const sp2 = await addRow(env, user, sprints.id, "Sprint 2", { [sprints.p.period]: range(start, 14, 27), [sprints.p.status]: optId(sprintStatus, t("予定")) });

  const task = (name: string, role: string, a: number, b: number, status: string, prio: string, est: number, sprint: string, assignee = true) =>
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
  const tGdd = await task(t("企画書・GDD の作成"), t("プランナー"), 0, 6, t("進行中"), t("高"), 16, sp1);
  const tCore = await task(t("コアループのプロトタイプ実装"), t("プログラム"), 7, 20, t("未着手"), t("高"), 40, sp1);
  const tChar = await task(t("主人公・ヒロインのキャラクターデザイン"), t("アート"), 3, 16, t("未着手"), t("中"), 24, sp1, false);
  const tBgm = await task(t("仮 BGM・SE の用意"), t("サウンド"), 10, 20, t("未着手"), t("低"), 8, sp2, false);
  const tPro = await task(t("プロローグのシナリオ"), t("シナリオ"), 7, 20, t("未着手"), t("中"), 12, sp1, false);
  const tTest = await task(t("プロトタイプ社内テスト"), "QA", 21, 25, t("未着手"), t("高"), 8, sp2);
  await setProps(env, tCore, { [tasks.p.depends]: [tGdd] });
  await setProps(env, tTest, { [tasks.p.depends]: [tCore, tChar] });
  await setProps(env, tPro, { [tasks.p.depends]: [tGdd] });
  void tBgm;

  await addRow(env, user, bugs.id, t("タイトル画面でボタンを連打すると二重遷移する"), {
    [bugs.p.status]: optId(bugStatus, t("未対応")),
    [bugs.p.severity]: optId(severity, t("B（通常）")),
    [bugs.p.build]: "proto-0.1",
    [bugs.p.steps]: t("1. タイトル画面を開く 2. スタートを素早く2回押す"),
  });
  await addRow(env, user, assets.id, t("主人公 立ち絵（通常）"), {
    [assets.p.kind]: optId(assetKinds, "2D"),
    [assets.p.status]: optId(assetStatus, t("未着手")),
    [assets.p.due]: range(start, 16),
  });
  await addRow(env, user, assets.id, t("タイトル BGM"), { [assets.p.kind]: optId(assetKinds, "BGM"), [assets.p.status]: optId(assetStatus, t("未着手")), [assets.p.due]: range(start, 20) });

  const cYu = await addRow(env, user, chars.id, t("ユウ"), { [chars.p.role]: optId(charRoles, t("主人公")), [chars.p.profile]: t("高校2年生。好奇心が強い。") }, "🧑");
  const cMina = await addRow(env, user, chars.id, t("ミナ"), { [chars.p.role]: optId(charRoles, t("ヒロイン")), [chars.p.profile]: t("転校生。何かを隠している。") }, "👧");

  const sc = (name: string, chapter: string, route: string, status: string) =>
    addRow(env, user, scenes.id, name, {
      [scenes.p.chapter]: optId(chapters, chapter),
      [scenes.p.route]: optId(routes, route),
      [scenes.p.status]: optId(sceneStatus, status),
      [scenes.p.cast]: [cYu, cMina],
    });
  const sPro = await sc(t("プロローグ"), t("第1章"), t("共通"), t("初稿"));
  const s1 = await sc(t("第1話「放課後の約束」"), t("第1章"), t("共通"), t("プロット"));
  const sA = await sc(t("森へ向かう"), t("第2章"), t("Aルート"), t("プロット"));
  const sB = await sc(t("街へ向かう"), t("第2章"), t("Bルート"), t("プロット"));
  await setProps(env, sPro, { [scenes.p.next]: [s1] });
  await setProps(env, s1, { [scenes.p.next]: [sA, sB] });

  // 5) 本文
  const gddId = await insertPage(env, user, { type: "doc", parentId: rootId, title: t("ゲームデザインドキュメント（GDD）"), icon: "📘" });
  const boardId = await insertPage(env, user, { type: "board", parentId: rootId, title: t("アイデアボード"), icon: "💡" });

  await seedContent(env, user, rootId, [
    { type: "callout", emoji: "🎮", color: "blue", text: t("ジャンル・プラットフォーム・ターゲット・開発期間をここに書きましょう。") },
    { type: "heading", level: 2, text: t("スケジュール") },
    { type: "paragraph", text: t("マイルストーンとタスクはタイムライン（ガント）で管理できます。担当をつけると「マイタスク」と毎朝の期限通知に出ます。") },
    { type: "databaseEmbed", pageId: ms.id },
    { type: "databaseEmbed", pageId: tasks.id },
    { type: "heading", level: 2, text: t("シナリオ") },
    { type: "paragraph", text: t("シーンを「次のシーン」でつなぐと分岐フローに表示されます。シーンを開いて /セリフ で台本を書けます。") },
    { type: "databaseEmbed", pageId: scenes.id },
    { type: "heading", level: 2, text: t("資料・共有フォルダ") },
    { type: "paragraph", text: t("Google ドライブのフォルダやスプレッドシートのリンクを空の行に貼り付けると、ここに埋め込まれます。") },
    { type: "embed", url: "" },
    { type: "heading", level: 2, text: t("ドキュメント") },
    { type: "pageLink", pageId: gddId },
    { type: "pageLink", pageId: boardId },
  ]);
  await seedContent(env, user, gddId, [
    { type: "toc" },
    { type: "heading", level: 1, text: t("コンセプト") },
    { type: "paragraph", text: t("一言で言うと、どんなゲームか。") },
    { type: "heading", level: 1, text: t("ターゲット・プラットフォーム") },
    { type: "bulletListItem", text: t("ターゲット：") },
    { type: "bulletListItem", text: t("プラットフォーム：") },
    { type: "heading", level: 1, text: t("コアループ") },
    { type: "paragraph", text: t("プレイヤーが繰り返す行動と報酬の流れ。") },
    { type: "heading", level: 1, text: t("ゲームシステム") },
    { type: "heading", level: 1, text: t("操作方法") },
    { type: "heading", level: 1, text: t("レベルデザイン") },
    { type: "heading", level: 1, text: t("キャラクター・世界観") },
    { type: "databaseEmbed", pageId: chars.id },
    { type: "heading", level: 1, text: "UI / UX" },
    { type: "heading", level: 1, text: t("サウンド") },
    { type: "heading", level: 1, text: t("マネタイズ") },
    { type: "heading", level: 1, text: t("技術仕様") },
    { type: "bulletListItem", text: t("エンジン：") },
    { type: "bulletListItem", text: t("バージョン管理：") },
  ]);
  await seedContent(env, user, sPro, [
    { type: "direction", text: t("放課後の教室。窓から夕日が差し込んでいる。") },
    { type: "dialogue", speaker: t("ユウ"), text: t("……もうこんな時間か。") },
    { type: "dialogue", speaker: t("ミナ"), text: t("ユウくん、まだ残ってたの？"), expression: t("驚き") },
    { type: "dialogue", speaker: t("ユウ"), text: t("ああ、ちょっと考えごと。") },
    { type: "dialogue", speaker: t("ミナ"), text: t("ふーん。じゃあ、一緒に帰ろうよ。"), expression: t("笑顔") },
  ]);
  await seedContent(env, user, s1, [
    { type: "direction", text: t("帰り道。分かれ道で二人は立ち止まる。") },
    { type: "dialogue", speaker: t("ミナ"), text: t("ねえ、どっちに行く？") },
    { type: "choice", text: t("森の小道を行く"), pageId: sA },
    { type: "choice", text: t("商店街を通る"), pageId: sB },
  ]);

  await notify(env, { type: "pages" });
  return rootId;
}
