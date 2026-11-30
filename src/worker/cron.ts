import type { Env } from "./env";
import { REMINDER_HOUR, runDueReminders } from "./routes/tasks";
import { isDemo, resetDemo } from "./demo";

/**
 * 毎時の定期実行（wrangler.jsonc の cron: 0 * * * *）。
 * それぞれのユーザーのタイムゾーンで朝 8 時になった人に、期限が 今日・明日・昨日（期限切れ）の担当タスクを受信トレイで知らせる。
 * 同じユーザー・ページへの期限通知はその人のタイムゾーンで 1 日 1 件までなので、何度実行されても重複しない。
 */
export async function runScheduled(env: Env, controller: ScheduledController): Promise<void> {
  // デモでは期限の通知の代わりに、毎時すべてを見本の状態に戻す
  if (isDemo(env)) {
    await resetDemo(env);
    return;
  }
  try {
    const r = await runDueReminders(env, { now: controller.scheduledTime || Date.now(), atHour: REMINDER_HOUR });
    if (r.targetUsers) console.log("due reminders", JSON.stringify(r));
  } catch (e) {
    console.error("due reminders failed", e);
    throw e;
  }
}
