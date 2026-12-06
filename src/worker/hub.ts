import { roomName } from "./lib/workspaces";
import { getServerByName } from "partyserver";
import type { Env } from "./env";
import type { HubEvent } from "../shared/types";

export async function disconnectUsers(env: Env, userIds: string[]): Promise<void> {
  try {
    const stub = await getServerByName(env.WorkspaceHub, roomName(env, "main"));
    await stub.fetch("https://hub/kick", { method: "POST", body: JSON.stringify({ userIds }) });
  } catch (e) {
    console.warn("disconnectUsers failed", e);
  }
}

/** 決めたユーザーにだけ配信（ダイレクトメッセージなど、ほかの人に知られたくないもの） */
export async function notifyUsers(env: Env, userIds: string[], event: HubEvent): Promise<void> {
  if (!userIds.length) return;
  try {
    const stub = await getServerByName(env.WorkspaceHub, roomName(env, "main"));
    await stub.fetch("https://hub/send", { method: "POST", body: JSON.stringify({ to: userIds, event }) });
  } catch (e) {
    console.warn("notifyUsers failed", e);
  }
}

/** 接続中の全クライアントにイベントを配信（失敗しても API は止めない） */
export async function notify(env: Env, event: HubEvent): Promise<void> {
  try {
    const stub = await getServerByName(env.WorkspaceHub, roomName(env, "main"));
    await stub.fetch("https://hub/broadcast", { method: "POST", body: JSON.stringify(event) });
  } catch (e) {
    console.warn("notify failed", e);
  }
}
