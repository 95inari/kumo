import { getServerByName } from "partyserver";
import type { Env } from "./env";
import type { HubEvent } from "../shared/types";

/** 決めたユーザーにだけ配信（ダイレクトメッセージなど、ほかの人に知られたくないもの） */
export async function notifyUsers(env: Env, userIds: string[], event: HubEvent): Promise<void> {
  if (!userIds.length) return;
  try {
    const stub = await getServerByName(env.WorkspaceHub, "main");
    await stub.fetch("https://hub/send", { method: "POST", body: JSON.stringify({ to: userIds, event }) });
  } catch (e) {
    console.warn("notifyUsers failed", e);
  }
}

/** 接続中の全クライアントにイベントを配信（失敗しても API は止めない） */
export async function notify(env: Env, event: HubEvent): Promise<void> {
  try {
    const stub = await getServerByName(env.WorkspaceHub, "main");
    await stub.fetch("https://hub/broadcast", { method: "POST", body: JSON.stringify(event) });
  } catch (e) {
    console.warn("notify failed", e);
  }
}
