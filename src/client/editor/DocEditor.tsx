import { appBase, appPath } from "../lib/workspace";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import YProvider from "y-partyserver/provider";
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { CommentsExtension, DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore, YjsVersioningExtension, withCollaboration } from "@blocknote/core/yjs";
import { de, en, es, fr, ja, ko, pt, zh, zhTW } from "@blocknote/core/locales";
import type { VersionStorage, VersionError } from "@blocknote/core/extensions";
import {
  BlockNoteViewEditor,
  FormattingToolbar,
  FormattingToolbarController,
  getFormattingToolbarItems,
  SideMenuController,
  SuggestionMenuController,
  ThreadsSidebar,
  getDefaultReactSlashMenuItems,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import { VersioningSidebar } from "@blocknote/react/versioning";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AtSign, Database, FileText, LayoutDashboard, Lightbulb, Link2, ListTree, MessageSquare, X, HardDrive } from "lucide-react";
import type { Page } from "../../shared/types";
import { Api, uploadFile } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { Spinner, toast } from "../components/ui";
import { DocPageContext, schema, type KumoEditor } from "./schema";
import { scenarioSlashItems } from "./scenario/slash";
import { isAutoEmbeddable } from "./embeds";
import { KumoSideMenu } from "./BlockMenu";
import { EditorCaptureButton } from "../capture/EditorCaptureButton";
import { canWriteAccess, parseRoomAccess, requestRecheck } from "../lib/roomAccess";
import { locale, t, type Locale } from "../lib/i18n";

/** BlockNote の画面の言語 */
const BLOCKNOTE_DICTIONARIES = { ja, en, "zh-CN": zh, "zh-TW": zhTW, ko, es, fr, de, "pt-BR": pt } satisfies Record<Locale, typeof ja>;
const dictionary = BLOCKNOTE_DICTIONARIES[locale];

export type DocPanel = "comments" | "history" | null;

/** メニュー項目に一意な key を付ける（React の key 重複警告対策） */
const withKeys = (items: DefaultReactSuggestionItem[]) =>
  items.map((it, i) => ({ ...it, key: (it as { key?: string }).key ?? `kumo-${i}-${it.title}` }));

interface Props {
  page: Page;
  canEdit: boolean;
  publicToken?: string;
  panel?: DocPanel;
  onPanel?: (p: DocPanel) => void;
  onEditor?: (e: KumoEditor | null) => void;
  onStatus?: (s: "connecting" | "connected" | "disconnected") => void;
}

/** ページごとに Y.Doc と WebSocket プロバイダを作り直す */
export function DocEditor(props: Props) {
  const { page, publicToken, canEdit } = props;
  const queryClient = useQueryClient();
  const [conn, setConn] = useState<{ doc: Y.Doc; provider: YProvider; synced: boolean } | null>(null);
  /**
   * サーバー（DocRoom）が認めている、この接続で編集できるか（null: まだ知らせが来ていない）。
   * ページの情報と両方で「編集できる」ときだけ編集させる（サーバーが認める前の変更は捨てられて保存されないため）
   */
  const [serverEdit, setServerEdit] = useState<boolean | null>(null);
  useEffect(() => setServerEdit(null), [page.id]);
  const editable = canEdit && serverEdit !== false;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  /** 増やすとサーバーの内容で開き直す */
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const doc = new Y.Doc();
    const provider = new YProvider(location.host, page.id, doc, {
      party: "doc-room",
      prefix: appBase ? appPath(`/parties/doc-room/${encodeURIComponent(page.id)}`) : undefined,
      protocol: location.protocol === "https:" ? "wss" : "ws",
      params: publicToken ? { share: publicToken } : undefined,
      maxBackoffTimeout: 5000,
    } as ConstructorParameters<typeof YProvider>[3]);
    let done = false;
    const markSynced = () => {
      if (done) return;
      done = true;
      setConn({ doc, provider, synced: true });
    };
    provider.on("synced", markSynced);
    // この接続の権限は、つないだとき・確かめ直したとき・開いている間に変わったときにサーバーが知らせてくる
    const onServerMessage = (raw: string) => {
      const msg = parseRoomAccess(raw);
      if (!msg) return;
      const can = canWriteAccess(msg.access);
      const wasEditable = editableRef.current;
      // 画面で編集できる状態だったのにサーバーが認めていないなら、その間の変更はサーバーで捨てられている
      const rejected = !can && wasEditable && done;
      setServerEdit(can);
      if (msg.changed) void queryClient.invalidateQueries({ queryKey: ["page", page.id] });
      const why = msg.archived ? t("このページはゴミ箱に移動されたため、閲覧のみに切り替えました") : t("編集の権限がなくなったため、閲覧のみに切り替えました");
      if (rejected) {
        toast(why);
        // サーバーの内容で開き直す（保存されなかった変更が画面に残らないように）
        setGeneration((g) => g + 1);
      } else if (msg.changed && !can) toast(why);
      else if (msg.changed && !wasEditable) toast(t("このページを編集できるようになりました"));
    };
    provider.on("custom-message", onServerMessage);
    const timer = setTimeout(markSynced, 4000);
    setConn({ doc, provider, synced: false });
    const onStatus = ({ status }: { status: string }) =>
      props.onStatus?.(status === "connected" ? "connected" : status === "connecting" ? "connecting" : "disconnected");
    provider.on("status", onStatus);
    return () => {
      clearTimeout(timer);
      provider.off("status", onStatus);
      provider.off("custom-message", onServerMessage);
      provider.destroy();
      doc.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, publicToken, generation]);

  // ページの情報で権限が変わったら（ゴミ箱に入れた・戻した、権限を変えたなど）、サーバーにもすぐ確かめ直してもらう。
  // 編集できるようになった場合も、サーバーが認めるまでは閲覧のみのまま
  const lastCanEdit = useRef(canEdit);
  useEffect(() => {
    if (lastCanEdit.current === canEdit) return;
    lastCanEdit.current = canEdit;
    requestRecheck(conn?.provider);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit]);

  if (!conn?.synced) {
    return (
      <div className="py-6 flex items-center gap-2 text-faint text-sm">
        <Spinner /> {t("読み込み中…")}
      </div>
    );
  }
  return <EditorInner key={`${page.id}:${generation}`} {...props} canEdit={editable} doc={conn.doc} provider={conn.provider} />;
}

function versionStorage(pageId: string): VersionStorage<Uint8Array> {
  const err = (status: number): { ok: false; error: VersionError } => ({
    ok: false,
    error: status === 403 ? { type: "forbidden" } : status === 404 ? { type: "not-found" } : { type: "server", status },
  });
  const net = { ok: false as const, error: { type: "network" as const } };
  const base = appPath(`/api/pages/${pageId}/versions`);
  return {
    showCurrentVersion: true,
    async list(signal, cursor) {
      try {
        const r = await fetch(`${base}?limit=40${cursor ? `&before=${cursor}` : ""}`, { signal });
        if (!r.ok) return err(r.status);
        return { ok: true, value: await r.json() };
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        return net;
      }
    },
    async getContent(id, signal) {
      try {
        const r = await fetch(`${base}/${id}`, { signal });
        if (!r.ok) return err(r.status);
        return { ok: true, value: new Uint8Array(await r.arrayBuffer()) };
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        return net;
      }
    },
    async create(content, name) {
      try {
        const r = await fetch(`${base}?name=${encodeURIComponent(name ?? "")}`, { method: "POST", body: content as BodyInit });
        if (!r.ok) return err(r.status);
        return { ok: true, value: await r.json() };
      } catch {
        return net;
      }
    },
    async restore(id) {
      try {
        const r = await fetch(`${base}/${id}/restore`, { method: "POST" });
        if (!r.ok) return err(r.status);
        await new Promise((res) => setTimeout(res, 400)); // ライブ文書に届くのを待つ
        return { ok: true, value: undefined };
      } catch {
        return net;
      }
    },
    async rename(id, name) {
      try {
        const r = await fetch(`${base}/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name ?? null }) });
        return r.ok ? { ok: true, value: undefined } : err(r.status);
      } catch {
        return net;
      }
    },
    async remove(id) {
      try {
        const r = await fetch(`${base}/${id}`, { method: "DELETE" });
        return r.ok ? { ok: true, value: undefined } : err(r.status);
      } catch {
        return net;
      }
    },
  };
}

function EditorInner({ page, canEdit, publicToken, panel, onPanel, onEditor, doc, provider }: Props & { doc: Y.Doc; provider: YProvider }) {
  const { me, users, pages, userById, theme } = useApp();
  const navigate = useNavigate();
  const isGuest = !!publicToken;

  const editor = useCreateBlockNote(
    withCollaboration({
      schema,
      dictionary: { ...dictionary, side_menu: { ...dictionary.side_menu, drag_handle_label: t("ドラッグで移動・クリックでメニュー") } },
      uploadFile: isGuest ? undefined : async (file: File) => (await uploadFile(file)).url,
      // Google ドライブ・YouTube などのリンクを空の行に貼ったら埋め込みにする
      pasteHandler: ({ event, editor: ed, defaultPasteHandler }) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (isAutoEmbeddable(text)) {
          const cur = ed.getTextCursorPosition().block;
          if (cur.type === "paragraph" && Array.isArray(cur.content) && cur.content.length === 0) {
            ed.updateBlock(cur, { type: "embed", props: { url: text.trim() } });
            const [next] = ed.insertBlocks([{ type: "paragraph" }], cur.id, "after");
            if (next) ed.setTextCursorPosition(next, "start");
            return true;
          }
        }
        return defaultPasteHandler();
      },
      collaboration: {
        provider,
        fragment: doc.getXmlFragment("document-store"),
        user: { name: me.name, color: me.color },
        showCursorLabels: "activity",
      },
      extensions: isGuest
        ? []
        : [
            CommentsExtension({
              threadStore: new YjsThreadStore(me.id, doc.getMap("threads"), new DefaultThreadStoreAuth(me.id, canEdit ? "editor" : "comment")),
              resolveUsers: async (ids: string[]) =>
                ids.map((id) => {
                  const u = userById(id);
                  return { id, username: u?.name ?? t("不明なユーザー"), avatarUrl: u?.avatarUrl ?? "" };
                }),
            }),
            YjsVersioningExtension({
              storage: versionStorage(page.id),
              resolveUsers: async (ids: string[]) =>
                ids.map((id) => {
                  const u = userById(id);
                  return { id, username: u?.name ?? t("不明なユーザー"), avatarUrl: u?.avatarUrl ?? "" };
                }),
            }),
          ],
    }),
    [],
  );

  useEffect(() => {
    onEditor?.(editor);
    return () => onEditor?.(null);
  }, [editor, onEditor]);

  // 本文が空でタイトルのあるページを開いたときは本文にフォーカス。
  // 開いたときの1回だけ見る（タイトルを入力して保存されるたびに本文へ移ってしまわないように）。入力中の欄があれば奪わない
  const openedWithTitle = useRef(!!page.title);
  useEffect(() => {
    if (!canEdit || !openedWithTitle.current) return;
    const blocks = editor.document;
    const empty = blocks.length <= 1 && (!blocks[0] || (Array.isArray(blocks[0].content) && blocks[0].content.length === 0));
    if (!empty) return;
    const t = setTimeout(() => {
      const a = document.activeElement;
      const typing = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement || (a instanceof HTMLElement && a.isContentEditable);
      if (!typing) editor.focus();
    }, 50);
    return () => clearTimeout(t);
  }, [editor, canEdit]);

  const slashItems = useMemo(() => {
    return (query: string) => {
      const base = getDefaultReactSlashMenuItems(editor);
      const pageGroup = t("ページ::複数");
      // aliases は検索用の語なので訳さない（日本語の読みと英語を並べて、どちらで打っても見つかるようにする）
      const custom: DefaultReactSuggestionItem[] = [
        {
          title: t("ページ"),
          subtext: t("このページの中に新しいサブページを作成"),
          aliases: ["page", "subpage", "ぺーじ", "サブページ"], // i18n-ignore
          group: pageGroup,
          icon: <FileText size={18} />,
          onItemClick: async () => {
            try {
              const p = await Api.createPage({ type: "doc", parentId: page.id });
              insertOrUpdateBlockForSlashMenu(editor, { type: "pageLink", props: { pageId: p.id } });
              navigate(`/p/${p.id}`);
            } catch (e) {
              toast((e as Error).message, "error");
            }
          },
        },
        {
          title: t("ボード（ホワイトボード）"),
          subtext: t("Miroのような無限キャンバスを埋め込み"),
          aliases: ["board", "whiteboard", "miro", "canvas", "ぼーど", "ホワイトボード", "キャンバス"], // i18n-ignore
          group: pageGroup,
          icon: <LayoutDashboard size={18} />,
          onItemClick: async () => {
            try {
              const p = await Api.createPage({ type: "board", parentId: page.id, title: t("ボード") });
              insertOrUpdateBlockForSlashMenu(editor, { type: "boardEmbed", props: { pageId: p.id } });
            } catch (e) {
              toast((e as Error).message, "error");
            }
          },
        },
        {
          title: t("データベース（インライン）"),
          subtext: t("テーブル・ボード・カレンダーで管理できる表"),
          aliases: ["database", "table", "db", "でーたべーす", "データベース", "表"], // i18n-ignore
          group: pageGroup,
          icon: <Database size={18} />,
          onItemClick: async () => {
            try {
              const p = await Api.createPage({ type: "database", parentId: page.id, title: t("データベース") });
              insertOrUpdateBlockForSlashMenu(editor, { type: "databaseEmbed", props: { pageId: p.id } });
            } catch (e) {
              toast((e as Error).message, "error");
            }
          },
        },
        {
          title: t("埋め込み（Google ドライブなど）"),
          subtext: t("ドキュメント・スプレッドシート・スライド・フォルダ・YouTube・Figma"),
          // i18n-ignore
          aliases: ["embed", "drive", "google", "gdrive", "youtube", "figma", "miro", "document", "spreadsheet", "slides", "folder", "うめこみ", "ドライブ", "スプレッドシート", "ドキュメント", "スライド", "フォルダ"],
          group: pageGroup,
          icon: <HardDrive size={18} />,
          onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "embed" }),
        },
        {
          title: t("コールアウト"),
          subtext: t("目立たせたい内容を囲む"),
          aliases: ["callout", "note", "memo", "warning", "こーるあうと", "注意", "メモ"], // i18n-ignore
          group: t("基本ブロック"),
          icon: <Lightbulb size={18} />,
          onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout" }),
        },
        {
          title: t("目次"),
          subtext: t("見出しから目次を作成"),
          aliases: ["toc", "contents", "outline", "もくじ", "目次"], // i18n-ignore
          group: t("基本ブロック"),
          icon: <ListTree size={18} />,
          onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "toc" }),
        },
      ];
      // 既存ページへのリンク
      const q = query.toLowerCase();
      const linkItems: DefaultReactSuggestionItem[] = q
        ? pages
            .filter((p) => p.id !== page.id && pageTitle(p).toLowerCase().includes(q))
            .slice(0, 6)
            .map((p) => ({
              title: `${p.icon ?? defaultIcon(p.type)} ${pageTitle(p)}`,
              subtext: p.type === "board" ? t("ボードを埋め込む") : p.type === "database" ? t("データベースを埋め込む") : t("ページへのリンク"),
              group: t("既存のページ"),
              icon: <Link2 size={18} />,
              onItemClick: () =>
                insertOrUpdateBlockForSlashMenu(
                  editor,
                  p.type === "board"
                    ? { type: "boardEmbed", props: { pageId: p.id } }
                    : p.type === "database"
                      ? { type: "databaseEmbed", props: { pageId: p.id } }
                      : { type: "pageLink", props: { pageId: p.id } },
                ),
            }))
        : [];
      // コールアウト・目次は既定の「基本ブロック」グループの末尾、ページ系はその直後に並べる
      const pageItems = custom.filter((c) => c.group === pageGroup);
      const basicExtras = custom.filter((c) => c.group !== pageGroup);
      const quoteIdx = base.findIndex((i) => (i as { key?: string }).key === "quote");
      const basicGroup = quoteIdx >= 0 ? base[quoteIdx].group : undefined;
      let insertAt = base.length;
      if (basicGroup) {
        base.forEach((it, i) => {
          if (it.group === basicGroup) insertAt = i + 1;
        });
        for (const x of basicExtras) x.group = basicGroup;
      }
      const merged = [...base.slice(0, insertAt), ...basicExtras, ...pageItems, ...scenarioSlashItems(editor), ...base.slice(insertAt)];
      return withKeys([...filterSuggestionItems(merged, query), ...linkItems]);
    };
  }, [editor, page.id, pages, navigate]);

  const mentionItems = (query: string): DefaultReactSuggestionItem[] => {
    const q = query.toLowerCase();
    const us = users
      .filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      .slice(0, 6)
      .map<DefaultReactSuggestionItem>((u) => ({
        title: u.name,
        subtext: u.email,
        group: t("ユーザー::複数"),
        icon: <AtSign size={16} />,
        onItemClick: () => editor.insertInlineContent([{ type: "mention", props: { userId: u.id, name: u.name } }, " "]),
      }));
    const ps = pages
      .filter((p) => p.id !== page.id && (!q || pageTitle(p).toLowerCase().includes(q)))
      .slice(0, 8)
      .map<DefaultReactSuggestionItem>((p) => ({
        title: `${p.icon ?? defaultIcon(p.type)} ${pageTitle(p)}`,
        group: t("ページ::複数"),
        onItemClick: () => editor.insertInlineContent([{ type: "pageMention", props: { pageId: p.id, title: p.title } }, " "]),
      }));
    return withKeys([...us, ...ps]);
  };

  return (
    <DocPageContext.Provider value={{ pageId: page.id, canEdit, publicToken }}>
      <BlockNoteView
        editor={editor}
        editable={canEdit}
        theme={theme.isDark ? "dark" : "light"}
        slashMenu={false}
        sideMenu={false}
        formattingToolbar={false}
        renderEditor={false}
        comments={!isGuest}
        className="kumo-editor"
      >
        <BlockNoteViewEditor />
        {canEdit && <SideMenuController sideMenu={KumoSideMenu} />}
        <FormattingToolbarController
          formattingToolbar={() => (
            <FormattingToolbar>
              {...getFormattingToolbarItems()}
              {!isGuest && <EditorCaptureButton key="captureButton" pageId={page.id} pageTitle={pageTitle(page)} />}
            </FormattingToolbar>
          )}
        />
        <SuggestionMenuController triggerCharacter="/" getItems={async (q) => slashItems(q)} />
        {!isGuest && <SuggestionMenuController triggerCharacter="@" getItems={async (q) => mentionItems(q)} />}
        {panel && (
          <aside className="fixed right-0 top-11 bottom-0 z-40 w-[360px] max-w-full border-l border-c bg-[var(--bg)] overflow-auto scrollbar-thin shadow-xl">
            {panel === "comments" && (
              <>
                <div className="flex items-center justify-between px-3 py-2 border-b border-c sticky top-0 bg-[var(--bg)] z-10">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <MessageSquare size={16} /> {t("コメント")}
                  </div>
                  <button className="btn btn-ghost p-1" onClick={() => onPanel?.(null)}>
                    <X size={16} />
                  </button>
                </div>
                <ThreadsSidebar filter="open" sort="position" />
              </>
            )}
            {panel === "history" && <VersioningSidebar onClose={() => onPanel?.(null)} />}
          </aside>
        )}
      </BlockNoteView>
    </DocPageContext.Provider>
  );
}
