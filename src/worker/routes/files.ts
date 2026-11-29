import { Hono } from "hono";
import type { AppEnv } from "../env";
import { newId } from "../lib/util";
import { getPageAccess, canAtLeast } from "../access";
import { recordBoardUpload } from "../lib/boardFiles";

const MAX_SIZE = 50 * 1024 * 1024;

/**
 * アップロード（認証必須）: multipart の file フィールド。
 * ?board=ページID: ボードに貼った画像。ボードで使われなくなったら消せるように記録する
 */
export const fileUploadRoutes = new Hono<AppEnv>();
fileUploadRoutes.post("/", async (c) => {
  const user = c.get("user");
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "file required" }, 400);
  const t = c.get("t");
  if (file.size > MAX_SIZE) return c.json({ error: t("ファイルが大きすぎます（最大50MB）") }, 413);
  const board = c.req.query("board");
  let boardId: string | null = null;
  if (board) {
    const row = await c.env.DB.prepare("SELECT type FROM pages WHERE id = ?").bind(board).first<{ type: string }>();
    if (row?.type === "board" && canAtLeast((await getPageAccess(c.env, user, board)).access, "edit")) boardId = board;
  }
  const safeName = (file.name || "file").replace(/[^\w.\-()぀-ヿ一-龯 ]+/g, "_").slice(0, 120);
  const key = `${newId()}${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}/${safeName}`;
  const url = `/files/${key}`;
  await c.env.FILES.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || "application/octet-stream" },
    customMetadata: { uploadedBy: user.id, ...(boardId ? { board: boardId } : {}) },
  });
  if (boardId) await recordBoardUpload(c.env, url, boardId).run();
  return c.json({ url, name: file.name, size: file.size, type: file.type });
});

/** 配信: URL に推測できないIDを含むので、公開ページからも参照できる */
export const fileServeRoutes = new Hono<AppEnv>();
fileServeRoutes.get("/*", async (c) => {
  const key = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/files\//, ""));
  const obj = await c.env.FILES.get(key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers });
  if (!obj) return c.text("not found", 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("cache-control", "private, max-age=31536000, immutable");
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
