import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { cp } from "node:fs/promises";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

const EXCALIDRAW_FONTS = path.resolve("node_modules/@excalidraw/excalidraw/dist/prod/fonts");

/** ボード（Excalidraw）のフォントを /excalidraw/fonts/ から配信する（外部 CDN を使わない） */
function excalidrawFonts(): Plugin {
  return {
    name: "kumo-excalidraw-fonts",
    configureServer(server) {
      server.middlewares.use("/excalidraw/fonts", (req, res, next) => {
        const file = path.join(EXCALIDRAW_FONTS, decodeURIComponent((req.url ?? "").split("?")[0]));
        if (!file.startsWith(EXCALIDRAW_FONTS) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader("content-type", file.endsWith(".woff2") ? "font/woff2" : "application/octet-stream");
        res.setHeader("cache-control", "public, max-age=31536000, immutable");
        createReadStream(file).pipe(res);
      });
    },
    async writeBundle(options) {
      if (this.environment?.name !== "client" || !options.dir) return;
      await cp(EXCALIDRAW_FONTS, path.join(options.dir, "excalidraw/fonts"), { recursive: true });
    },
  };
}

/**
 * PWA の service worker（src/client/sw.js）を /sw.js として書き出す（ビルドのときだけ。開発中は登録しない）。
 * 版は、画面のファイル名（中身のハッシュ入り）とオフラインのページから決める。
 * 中身が変わったデプロイでだけ sw.js が変わり、ブラウザが入れ替えて古いキャッシュを消す。
 */
function serviceWorker(): Plugin {
  return {
    name: "kumo-service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      if (this.environment?.name !== "client") return;
      const source = readFileSync(path.resolve("src/client/sw.js"), "utf8");
      const hash = createHash("sha256").update(source).update(readFileSync(path.resolve("public/offline.html")));
      for (const name of Object.keys(bundle).sort()) hash.update(`\n${name}`);
      const version = hash.digest("hex").slice(0, 12);
      this.emitFile({ type: "asset", fileName: "sw.js", source: source.replaceAll("__KUMO_SW_VERSION__", version) });
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudflare(), tailwindcss(), excalidrawFonts(), serviceWorker()],
  server: { port: 5173 },
  build: { chunkSizeWarningLimit: 4000 },
});
