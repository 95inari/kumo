import { Hono } from "hono";
import type { AppEnv } from "../env";
import { newId } from "../lib/util";

const MAX_SIZE = 50 * 1024 * 1024;

/** アップロード（認証必須）: multipart の file フィールド */
export const fileUploadRoutes = new Hono<AppEnv>();
fileUploadRoutes.post("/", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "file required" }, 400);
  if (file.size > MAX_SIZE) return c.json({ error: "ファイルが大きすぎます（最大50MB）" }, 413);
  const safeName = (file.name || "file").replace(/[^\w.\-()぀-ヿ一-龯 ]+/g, "_").slice(0, 120);
  const key = `${newId()}${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}/${safeName}`;
  await c.env.FILES.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || "application/octet-stream" },
    customMetadata: { uploadedBy: c.get("user").id },
  });
  return c.json({ url: `/files/${key}`, name: file.name, size: file.size, type: file.type });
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
