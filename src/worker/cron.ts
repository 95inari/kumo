import type { Env } from "./env";
import { runDueReminders } from "./routes/tasks";

/**
 * 毎朝の定期実行（wrangler.jsonc の cron: 0 23 * * * = 日本時間 8:00）。
 * 期限が 今日・明日・昨日（期限切れ）の担当タスクを受け取りトレイに通知する。
 * 同じユーザー・ページへの期限通知は日本時間で 1 日 1 件までなので、何度実行されても重複しない。
 */
export async function runScheduled(env: Env, controller: ScheduledController): Promise<void> {
  try {
    const r = await runDueReminders(env, { now: controller.scheduledTime || Date.now() });
    console.log("due reminders", JSON.stringify(r));
  } catch (e) {
    console.error("due reminders failed", e);
    throw e;
  }
}
