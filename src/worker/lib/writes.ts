/**
 * ページ・データベースの行への書き込み（MCP の AI 連携と、取り込み API で共用）。
 * 権限の確かめ方・本文への追記・変更の通知を 1 か所にまとめる。
 */
import { atLeast, type Access, type User } from "../../shared/types";
import { getPageAccess } from "../access";
import { H_USER, type Env } from "../env";
import { notify } from "../hub";
import type { NoteEdit } from "./doc-builder";
import { docStub, getPageRow, type PageRow } from "./pages";
import { headerJson } from "./util";

/** ゴミ箱に無く、min 以上の権限があるページ。無ければ理由を返す */
export async function pageFor(env: Env, user: User, pageId: string, min: Access): Promise<{ row: PageRow } | { error: "not_found" | "read_only" }> {
  const [row, permission] = await Promise.all([getPageRow(env, pageId), getPageAccess(env, user, pageId)]);
  if (!row || row.archived_at !== null || !atLeast(permission.access, "view")) return { error: "not_found" };
  if (!atLeast(permission.access, min)) return { error: "read_only" };
  return { row };
}

/** ページ一覧・データベースを開いている画面に変更を知らせる */
export function pageChanged(env: Env, pageId: string, databaseId: string | null) {
  return Promise.all([
    notify(env, { type: "pages", ids: [pageId] }),
    ...(databaseId ? [notify(env, { type: "database" as const, databaseId })] : []),
  ]);
}

/** 本文（DocRoom）を編集する。同じ requestId なら二度は適用されない */
export async function editNote(env: Env, user: User, pageId: string, edit: NoteEdit): Promise<Response> {
  const room = await docStub(env, pageId);
  const response = await room.fetch("https://do/mcp/edit", {
    method: "POST",
    headers: { [H_USER]: headerJson(user) },
    body: JSON.stringify(edit),
  });
  if (response.status === 409) throw new Error(await response.text());
  if (!response.ok) throw new Error("Could not save the document. Retry with the same requestId.");
  return response;
}
