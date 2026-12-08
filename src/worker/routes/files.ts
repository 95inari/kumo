import { Hono } from "hono";
import type { AppEnv } from "../env";
import { newId } from "../lib/util";
import { getPageAccess, canAtLeast, isInsidePrivateChat } from "../access";
import { readSession } from "../auth";
import { fileKey, recordBoardUpload } from "../lib/boardFiles";
import { workspacePath } from "../lib/workspaces";

const MAX_SIZE = 50 * 1024 * 1024;

/**
 * アップロード（認証必須）: multipart の file フィールド。
 * ?board=ページID: ボードに貼った画像。ボードで使われなくなったら消せるように記録する
 * ?channel=ページID: チャットの添付。そのチャンネルを見られる人にだけ配信する（外部ゲストは必ず付ける）
 */
export const fileUploadRoutes = new Hono<AppEnv>();
fileUploadRoutes.post("/", async (c) => {
  const user = c.get("user");
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "file required" }, 400);
  const t = c.get("t");
  if (file.size > MAX_SIZE) return c.json({ error: t("ファイルが大きすぎます（最大50MB）") }, 413);
  const channel = c.req.query("channel");
  let channelId: string | null = null;
  if (channel) {
    const row = await c.env.DB.prepare("SELECT type FROM pages WHERE id = ?").bind(channel).first<{ type: string }>();
    if (row?.type !== "chat" || !canAtLeast((await getPageAccess(c.env, user, channel)).access, "edit")) return c.json({ error: "forbidden" }, 403);
    channelId = channel;
  }
  // 外部ゲストは、参加しているチャンネルへの添付だけ
  if (user.role === "guest" && !channelId) return c.json({ error: "forbidden" }, 403);
  const board = c.req.query("board");
  let boardId: string | null = null;
  if (board) {
    const row = await c.env.DB.prepare("SELECT type FROM pages WHERE id = ?").bind(board).first<{ type: string }>();
    if (row?.type === "board" && canAtLeast((await getPageAccess(c.env, user, board)).access, "edit")) boardId = board;
  }
  const safeName = (file.name || "file").replace(/[^\w.\-()぀-ヿ一-龯 ]+/g, "_").slice(0, 120);
  const key = `${newId()}${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}/${safeName}`;
  const url = workspacePath(c.env, `/files/${key}`);
  await c.env.FILES.put(fileKey(c.env, url)!, file.stream(), {
    httpMetadata: { contentType: file.type || "application/octet-stream" },
    customMetadata: { uploadedBy: user.id, ...(boardId ? { board: boardId } : {}), ...(channelId ? { channel: channelId } : {}) },
  });
  if (boardId) await recordBoardUpload(c.env, url, boardId).run();
  return c.json({ url, name: file.name, size: file.size, type: file.type });
});

/**
 * 配信: URL に推測できないIDを含むので、公開ページからも参照できる。
 * ただしチャットの添付（channel 付き）は、ログインしていて、そのチャンネルを見られる人にだけ（外されたゲストは見られなくなる）
 */
export const fileServeRoutes = new Hono<AppEnv>();
fileServeRoutes.get("/*", async (c) => {
  const key = fileKey(c.env, workspacePath(c.env, new URL(c.req.url).pathname));
  if (!key) return c.text("not found", 404);
  const obj = await c.env.FILES.get(key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers });
  if (!obj) return c.text("not found", 404);
  const board = obj.customMetadata?.board;
  const restrictedPage = obj.customMetadata?.channel || (board && await isInsidePrivateChat(c.env, board) ? board : undefined);
  if (restrictedPage) {
    const session = await readSession(c.env, c.req.header("cookie"));
    if (!session || !canAtLeast((await getPageAccess(c.env, session.user, restrictedPage)).access, "view")) return c.text("not found", 404);
  }
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", restrictedPage ? "private, no-store" : "private, max-age=31536000, immutable");
  headers.set("x-content-type-options", "nosniff");
  // SVG/HTML などに仕込まれたスクリプトを実行させない
  headers.set("content-security-policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  const type = headers.get("content-type") ?? "";
  if (!/^(image|video|audio)\//.test(type) && type !== "application/pdf") {
    headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(key.split("/").pop() ?? "file")}`);
  }
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { status: c.req.header("range") ? 206 : 200, headers });
});
