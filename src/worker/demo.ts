/**
 * デモモード（wrangler の vars で DEMO_MODE=true のときだけ。ふつうの Kumo では何もしない）。
 *
 * - ログイン画面の「ゲストとして試す」で、だれでもメンバーとして入れる（Google ログインは不要）
 * - 毎時（cron）に、すべてのページ・ゲスト・通知を消して見本の状態に戻す
 * - 荒らし対策として、ファイルのアップロード・Notion からの取り込み・Web 公開リンク・権限の変更は止める
 * データは本番とは別の Worker・D1・R2 に置く（wrangler の設定を分けて、別の名前でデプロイする）。
 */
import { Hono, type MiddlewareHandler } from "hono";
import { getServerByName } from "partyserver";
import type { AppEnv, Env } from "./env";
import { createSession, upsertUser } from "./auth";
import { clientInfo } from "./security";
import { notify } from "./hub";
import { defaultLocale, translator, type Translate } from "./i18n";
import { boardStub, docStub, insertPage, sortKeyFor } from "./lib/pages";
import { ftsDelete } from "./lib/fts";
import { DEMO_REPO_URL, GUEST_DOMAIN, isDemo } from "./lib/demo-flags";
import { isLocalHost, newId, now } from "./lib/util";
import { createGameProject, seedContent } from "./routes/templates";

export { isDemo } from "./lib/demo-flags";

/** 見本のページを作るユーザー（ログインはできない） */
const OWNER_EMAIL = "demo@kumo.invalid";
/** 同じ IP から 1 時間に作れるゲストの数 */
const GUESTS_PER_HOUR = 20;

/** デモでは使えない操作を止める（読み取りはそのまま） */
export const demoGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isDemo(c.env) && c.req.method !== "GET" && c.req.method !== "HEAD") {
    const t = c.get("t");
    return c.json({ error: "demo", message: t("デモでは使えない機能です。自分の環境に立てると使えます。") }, 403);
  }
  await next();
};

export const demoRoutes = new Hono<AppEnv>();

// ゲストとして入る（名前は「ゲスト 1234」）。まだ何もなければ見本を作る
demoRoutes.post("/login", async (c) => {
  if (!isDemo(c.env)) return c.json({ error: "disabled" }, 404);
  const t = c.get("t");
  const ip = clientInfo(c.req.raw).ip;
  if (ip) {
    const r = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM access_logs WHERE event = 'login' AND ip = ? AND created_at > ?")
      .bind(ip, now() - 3600_000)
      .first<{ n: number }>();
    if ((r?.n ?? 0) >= GUESTS_PER_HOUR) return c.json({ error: "too_many", message: t("ゲストの作成が多すぎます。しばらくしてからお試しください。") }, 429);
  }
  const user = await upsertUser(c.env, { email: `guest-${newId()}@${GUEST_DOMAIN}`, name: t("ゲスト {0}", 1000 + Math.floor(Math.random() * 9000)) }, "member");
  await createSession(c, user);
  if (!(await c.env.DB.prepare("SELECT 1 FROM pages LIMIT 1").first())) await seedDemo(c.env);
  return c.json({ ok: true });
});

// 手元で初期化を試すため（localhost のデモモードだけ）
demoRoutes.post("/reset", async (c) => {
  if (!isDemo(c.env) || !isLocalHost(new URL(c.req.url))) return c.json({ error: "disabled" }, 404);
  await resetDemo(c.env);
  return c.json({ ok: true });
});

/** すべてのページ・ゲスト・通知を消して、見本を作り直す（毎時の cron から） */
export async function resetDemo(env: Env): Promise<void> {
  const { results: pages } = await env.DB.prepare("SELECT id, type FROM pages").all<{ id: string; type: string }>();
  for (const p of pages) {
    try {
      if (p.type === "doc") await (await docStub(env, p.id)).fetch("https://do/purge", { method: "POST" });
      if (p.type === "board") await (await boardStub(env, p.id)).fetch("https://do/purge", { method: "POST" });
      if (p.type === "chat") await (await getServerByName(env.ChatRoom, p.id)).fetch("https://do/purge", { method: "POST" });
    } catch (e) {
      console.warn("demo reset: purge failed", p.id, e);
    }
  }
  const guests = `SELECT id FROM users WHERE email LIKE '%@${GUEST_DOMAIN}'`;
  await env.DB.batch([
    ...pages.flatMap((p) => ftsDelete(env, p.id)),
    env.DB.prepare("DELETE FROM page_links"),
    env.DB.prepare("DELETE FROM favorites"),
    env.DB.prepare("DELETE FROM recents"),
    env.DB.prepare("DELETE FROM page_permissions"),
    env.DB.prepare("DELETE FROM db_properties"),
    env.DB.prepare("DELETE FROM db_views"),
    env.DB.prepare("DELETE FROM notifications"),
    // チャンネル・取り込み・ナレッジのまとめ
    env.DB.prepare("DELETE FROM chat_heads"),
    env.DB.prepare("DELETE FROM chat_reads"),
    env.DB.prepare("DELETE FROM chat_members"),
    env.DB.prepare("DELETE FROM chat_threads"),
    env.DB.prepare("DELETE FROM chat_saved"),
    env.DB.prepare("DELETE FROM guest_channels"),
    env.DB.prepare("DELETE FROM guest_invites"),
    env.DB.prepare("DELETE FROM chat_fts"),
    env.DB.prepare("DELETE FROM captures"),
    env.DB.prepare("DELETE FROM capture_presets"),
    env.DB.prepare("DELETE FROM knowledge_sources"),
    env.DB.prepare("DELETE FROM knowledge_inbox"),
    env.DB.prepare("DELETE FROM knowledge_runs"),
    env.DB.prepare("DELETE FROM app_settings WHERE key LIKE 'knowledge:%'"),
    env.DB.prepare("DELETE FROM pages"),
    // 通知の端末の登録と設定（試した人ごと）
    env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_id IN (${guests})`),
    env.DB.prepare(`DELETE FROM notify_settings WHERE user_id IN (${guests})`),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id IN (${guests})`),
    env.DB.prepare(`DELETE FROM users WHERE email LIKE '%@${GUEST_DOMAIN}'`),
  ]);
  await seedDemo(env);
  await notify(env, { type: "pages" });
}

/** 見本: 案内のページと、ゲーム開発プロジェクト一式（DEFAULT_LOCALE の言語で） */
export async function seedDemo(env: Env): Promise<void> {
  const t = translator(defaultLocale(env));
  const owner = await upsertUser(env, { email: OWNER_EMAIL, name: "Kumo" }, "member");
  const welcomeId = await insertPage(env, owner, {
    type: "doc",
    parentId: null,
    title: t("Kumo のデモへようこそ"),
    icon: "👋",
    sortKey: await sortKeyFor(env, null),
    fullWidth: false,
  });
  await seedContent(env, owner, welcomeId, welcomeBlocks(t));
  await createGameProject(env, t, owner, { title: t("星降る街のパズル") });
  await seedChannel(env, t, owner);
}

/** 見本のチャンネル: スレッドで期限の話をしているので、メッセージの一部を選んでタスクに入れてみられる */
async function seedChannel(env: Env, t: Translate, owner: Awaited<ReturnType<typeof upsertUser>>): Promise<void> {
  const aoi = await upsertUser(env, { email: "aoi@kumo.invalid", name: "Aoi" }, "member");
  const ren = await upsertUser(env, { email: "ren@kumo.invalid", name: "Ren" }, "member");
  const channelId = await insertPage(env, owner, { type: "chat", parentId: null, title: t("全体"), sortKey: await sortKeyFor(env, null) });
  const at = now() - 3 * 3600_000;
  await (await getServerByName(env.ChatRoom, channelId)).fetch("https://do/seed", {
    method: "POST",
    body: JSON.stringify({
      messages: [
        { userId: aoi.id, body: t("タイトル画面のスタートボタンが、スマホだと押しにくいという声が来ています。"), at },
        { userId: ren.id, body: t("再現しました。ボタンの当たり判定が小さいので、12/20 までに直します。"), parent: 0, at: at + 20 * 60_000 },
        { userId: aoi.id, body: t("ありがとう！直したら、テスト用のビルドを共有してください。"), parent: 0, at: at + 35 * 60_000 },
      ],
    }),
  });
  // 全員が参加するチャンネルにする（ゲストのチャット画面にも最初から出る）
  await env.DB.prepare("UPDATE chat_heads SET everyone = 1, topic = ? WHERE page_id = ?").bind(t("お知らせと雑談"), channelId).run();
}

function welcomeBlocks(t: Translate) {
  return [
    { type: "callout" as const, emoji: "👋", text: t("Kumo のデモです。だれでもゲストとして編集でき、データは1時間ごとに最初の状態に戻ります。個人情報は入力しないでください。") },
    { type: "heading" as const, level: 2 as const, text: t("試してみること") },
    { type: "bulletListItem" as const, text: t("空の行で「/」を押して、見出し・ToDo・表などのブロックを入れる") },
    { type: "bulletListItem" as const, text: t("「アイデアボード」を開き、右のパレットの「テンプレート」から図を入れる") },
    { type: "bulletListItem" as const, text: t("「タスク」のボード表示で、カードをドラッグしてステータスを変える") },
    { type: "bulletListItem" as const, text: t("「#全体」チャンネルのスレッドで文章を選び、「データベースに入れる」でタスクの名前や期限に入れる") },
    { type: "bulletListItem" as const, text: t("タイムライン表示で、バーをドラッグして日程を変える") },
    { type: "bulletListItem" as const, text: t("左上のアカウントメニューの「言語」で、画面の言語を切り替える") },
    { type: "bulletListItem" as const, text: t("別のブラウザでも開いて、同時編集とほかの人のカーソルを見る") },
    { type: "heading" as const, level: 2 as const, text: t("自分の環境に立てる") },
    { type: "paragraph" as const, text: t("Kumo は MIT ライセンスのオープンソースです。Cloudflare のアカウントがあれば、自分の環境に無料で立てられます。") },
    { type: "paragraph" as const, text: DEMO_REPO_URL },
  ];
}

