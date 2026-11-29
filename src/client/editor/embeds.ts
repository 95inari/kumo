import { t } from "../lib/i18n";

/** 貼り付けたリンクから埋め込み方法を判定する（Google Drive 系・YouTube・Figma・Miro など） */
export type EmbedKind =
  | "gdoc"
  | "gsheet"
  | "gslide"
  | "gform"
  | "gdrive-file"
  | "gdrive-folder"
  | "youtube"
  | "figma"
  | "miro"
  | "link";

export interface EmbedInfo {
  kind: EmbedKind;
  label: string;
  /** iframe に入れる URL（埋め込めないものは null） */
  embedUrl: string | null;
  openUrl: string;
  /** 既定の高さ(px)。aspect があればそちらを優先 */
  height: number;
  aspect?: number;
  /** Google のログインが必要な種類か */
  google?: boolean;
}

const idFrom = (path: string, re: RegExp) => path.match(re)?.[1] ?? null;

export function parseEmbed(raw: string, opts: { folderView?: "grid" | "list" } = {}): EmbedInfo | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname;
  const openUrl = url.toString();

  if (host === "docs.google.com") {
    const doc = idFrom(path, /\/document\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (doc) return { kind: "gdoc", label: t("Google ドキュメント"), embedUrl: `https://docs.google.com/document/d/${doc}/preview`, openUrl, height: 640, google: true };
    const sheet = idFrom(path, /\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (sheet) {
      const gid = url.hash.match(/gid=(\d+)/)?.[1] ?? url.searchParams.get("gid");
      return {
        kind: "gsheet",
        label: t("Google スプレッドシート"),
        embedUrl: `https://docs.google.com/spreadsheets/d/${sheet}/preview${gid ? `#gid=${gid}` : ""}`,
        openUrl,
        height: 520,
        google: true,
      };
    }
    const slide = idFrom(path, /\/presentation\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (slide)
      return {
        kind: "gslide",
        label: t("Google スライド"),
        embedUrl: `https://docs.google.com/presentation/d/${slide}/embed?start=false&loop=false&delayms=3000`,
        openUrl,
        height: 420,
        aspect: 16 / 9,
        google: true,
      };
    const formE = idFrom(path, /\/forms\/d\/e\/([\w-]+)/);
    const form = formE ?? idFrom(path, /\/forms\/d\/([\w-]+)/);
    if (form)
      return {
        kind: "gform",
        label: t("Google フォーム"),
        embedUrl: formE ? `https://docs.google.com/forms/d/e/${formE}/viewform?embedded=true` : `https://docs.google.com/forms/d/${form}/viewform?embedded=true`,
        openUrl,
        height: 720,
        google: true,
      };
  }

  if (host === "drive.google.com") {
    const folder = idFrom(path, /\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/) ?? (path === "/drive/folders" ? url.searchParams.get("id") : null);
    if (folder)
      return {
        kind: "gdrive-folder",
        label: t("Google ドライブのフォルダ"),
        embedUrl: `https://drive.google.com/embeddedfolderview?id=${folder}#${opts.folderView ?? "grid"}`,
        openUrl,
        height: 420,
        google: true,
      };
    const file = idFrom(path, /\/file\/(?:u\/\d+\/)?d\/([\w-]+)/) ?? (path === "/open" || path === "/uc" ? url.searchParams.get("id") : null);
    if (file)
      return { kind: "gdrive-file", label: t("Google ドライブのファイル"), embedUrl: `https://drive.google.com/file/d/${file}/preview`, openUrl, height: 480, google: true };
  }

  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be" || host === "youtube-nocookie.com") {
    const id =
      host === "youtu.be"
        ? path.slice(1).split("/")[0]
        : (url.searchParams.get("v") ?? idFrom(path, /\/(?:shorts|embed|live)\/([\w-]+)/));
    if (id) {
      const start = url.searchParams.get("t")?.replace(/s$/, "");
      return {
        kind: "youtube",
        label: "YouTube",
        embedUrl: `https://www.youtube-nocookie.com/embed/${id}${start && /^\d+$/.test(start) ? `?start=${start}` : ""}`,
        openUrl,
        height: 400,
        aspect: 16 / 9,
      };
    }
  }

  if (host === "figma.com" && /^\/(file|design|proto|board|slides)\//.test(path)) {
    return { kind: "figma", label: "Figma", embedUrl: `https://www.figma.com/embed?embed_host=kumo&url=${encodeURIComponent(openUrl)}`, openUrl, height: 480 };
  }

  if (host === "miro.com") {
    const board = idFrom(path, /\/app\/board\/([^/]+)/);
    if (board) return { kind: "miro", label: "Miro", embedUrl: `https://miro.com/app/live-embed/${board}/`, openUrl, height: 480 };
  }

  return { kind: "link", label: host, embedUrl: null, openUrl, height: 0 };
}

/** 貼り付けで自動的に埋め込みにする対象か（単なるWebページはリンクのまま） */
export const isAutoEmbeddable = (text: string) => {
  const s = text.trim();
  if (!/^https?:\/\/\S+$/.test(s)) return false;
  const info = parseEmbed(s);
  return !!info && info.kind !== "link";
};

export const EMBED_ICON: Record<EmbedKind, string> = {
  gdoc: "📄",
  gsheet: "📊",
  gslide: "📽️",
  gform: "📝",
  "gdrive-file": "📁",
  "gdrive-folder": "🗂️",
  youtube: "▶️",
  figma: "🎨",
  miro: "🟨",
  link: "🔗",
};
