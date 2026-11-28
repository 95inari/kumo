import type { Env } from "../env";
import { generateKeyBetween } from "fractional-indexing";
import { newId, now } from "./util";

/** 新規データベースの初期スキーマ（名前・タグ・ステータス + テーブルビュー） */
export async function initDatabase(env: Env, databaseId: string) {
  const t = now();
  const k1 = generateKeyBetween(null, null);
  const k2 = generateKeyBetween(k1, null);
  const k3 = generateKeyBetween(k2, null);
  const titleId = newId();
  const statusId = newId();
  const tagsId = newId();
  const statusConfig = {
    options: [
      { id: newId(), name: "未着手", color: "gray", group: "todo" },
      { id: newId(), name: "進行中", color: "blue", group: "in_progress" },
      { id: newId(), name: "完了", color: "green", group: "done" },
    ],
  };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'title', '{}', ?, ?)").bind(
      titleId,
      databaseId,
      "名前",
      k1,
      t,
    ),
    env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'status', ?, ?, ?)").bind(
      statusId,
      databaseId,
      "ステータス",
      JSON.stringify(statusConfig),
      k2,
      t,
    ),
    env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'multi_select', ?, ?, ?)").bind(
      tagsId,
      databaseId,
      "タグ",
      JSON.stringify({ options: [] }),
      k3,
      t,
    ),
    env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'table', '{}', ?, ?)").bind(
      newId(),
      databaseId,
      "テーブル",
      k1,
      t,
    ),
    env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, 'board', ?, ?, ?)").bind(
      newId(),
      databaseId,
      "ボード",
      JSON.stringify({ groupBy: statusId }),
      k2,
      t,
    ),
  ]);
}
