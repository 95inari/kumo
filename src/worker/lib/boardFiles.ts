import type { Env } from "../env";
import { workspacePath } from "./workspaces";

/**
 * ボードの画像（R2）の後片付け。
 * 消すのは「ボードからアップロードした画像（board_uploads）」で、どのボードも使っていない（board_files にない）ものだけ。
 */

/** D1 の1つの文で使える ? の数に収める */
const CHUNK = 80;

/** /files/… の URL から R2 のキーを取り出す（ほかの形の URL は扱わない） */
const WORKSPACE_FILES = "workspaces/";

export function fileKey(env: Env, url: string): string | null {
  const prefix = workspacePath(env, "/files/");
  if (!url.startsWith(prefix)) return null;
  try {
    const key = decodeURIComponent(url.slice(prefix.length));
    if (!key || key.startsWith("/") || key.startsWith(WORKSPACE_FILES)) return null;
    return env.workspaceId ? `${WORKSPACE_FILES}${env.workspaceId}/${key}` : key;
  } catch {
    return null;
  }
}

/** ボードからアップロードした画像として記録する（アップロードしたとき） */
export function recordBoardUpload(env: Env, url: string, pageId: string) {
  return env.DB.prepare("INSERT OR IGNORE INTO board_uploads (url, page_id, created_at) VALUES (?, ?, ?)").bind(url, pageId, Date.now());
}

/** このボードが使っている画像を記録し直す（入れ替えは1回のバッチ＝1つのトランザクションで行う） */
export async function writeBoardFiles(env: Env, pageId: string, urls: string[]) {
  const stmts: D1PreparedStatement[] = [env.DB.prepare("DELETE FROM board_files WHERE page_id = ?").bind(pageId)];
  for (let i = 0; i < urls.length; i += CHUNK / 2) {
    const chunk = urls.slice(i, i + CHUNK / 2);
    stmts.push(
      env.DB.prepare(`INSERT OR IGNORE INTO board_files (url, page_id) VALUES ${chunk.map(() => "(?, ?)").join(", ")}`).bind(...chunk.flatMap((u) => [u, pageId])),
    );
  }
  await env.DB.batch(stmts);
}

/**
 * このボード（pageId）では使わなくなった画像のうち、ボードからアップロードしたもので、
 * ほかのボードも使っていないものを R2 から消す。消した数を返す
 */
export async function deleteUnusedBoardFiles(env: Env, pageId: string, urls: string[]): Promise<number> {
  let deleted = 0;
  const list = [...new Set(urls)].filter((u) => fileKey(env, u));
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    const marks = chunk.map(() => "?").join(", ");
    const [uploads, used] = await env.DB.batch<{ url: string }>([
      env.DB.prepare(`SELECT url FROM board_uploads WHERE url IN (${marks})`).bind(...chunk),
      env.DB.prepare(`SELECT DISTINCT url FROM board_files WHERE page_id <> ? AND url IN (${marks})`).bind(pageId, ...chunk),
    ]);
    const inUse = new Set(used.results.map((r) => r.url));
    const gone = uploads.results.map((r) => r.url).filter((u) => !inUse.has(u));
    if (!gone.length) continue;
    await env.FILES.delete(gone.map((u) => fileKey(env, u)!));
    await env.DB.prepare(`DELETE FROM board_uploads WHERE url IN (${gone.map(() => "?").join(", ")})`).bind(...gone).run();
    deleted += gone.length;
  }
  return deleted;
}
