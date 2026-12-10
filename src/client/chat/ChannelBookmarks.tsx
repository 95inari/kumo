import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bookmark, ChevronDown, Ellipsis, Folder, FolderPlus, Link2, Pencil, Plus, Trash2 } from "lucide-react";
import type { ChatBookmark } from "../../shared/chat";
import { Menu, MenuButton, Modal, Popover, toast, type MenuItem } from "../components/ui";
import { t } from "../lib/i18n";
import { appUrl } from "../lib/workspace";
import { ChatApi } from "./api";
import { moveBookmarkInList, useBookmarkDrag, type BookmarkFolderAnchor, type BookmarkMove } from "./bookmarkDrag";

type ThreadBookmark = Extract<ChatBookmark, { kind: "thread" }>;
type Editor = { id?: string; name?: string } & (
  | { kind: "folder" }
  | { kind: "thread"; folderId: string | null }
);

const itemClass = "flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] text-soft hover-bg";
const channelPath = (pageId: string) => `/chat/${encodeURIComponent(pageId)}`;

function threadTarget(value: string, pageId: string): Pick<ThreadBookmark, "root" | "reply"> | null {
  const channel = new URL(appUrl(channelPath(pageId)));
  let url: URL;
  try {
    url = new URL(value.trim(), channel);
  } catch {
    return null;
  }
  if (url.origin !== channel.origin || url.pathname !== channel.pathname) return null;

  const thread = url.searchParams.get("thread");
  const anchor = thread ?? url.searchParams.get("m") ?? "";
  const match = anchor.match(thread === null ? /^([1-9]\d*)(?:\/([1-9]\d*))?$/ : /^([1-9]\d*)$/);
  if (!match) return null;
  const root = Number(match[1]);
  const reply = match[2] ? Number(match[2]) : null;
  return Number.isSafeInteger(root) && (reply === null || Number.isSafeInteger(reply)) ? { root, reply } : null;
}

export function ChannelBookmarks({ pageId, canEdit }: { pageId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const queryKey = ["chat-bookmarks", pageId];
  const bookmarks = useQuery({ queryKey, queryFn: ({ signal }) => ChatApi.bookmarks(pageId, signal), retry: false });
  const [openFolder, setOpenFolder] = useState<BookmarkFolderAnchor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const folderMenu = useRef<HTMLDivElement>(null);
  const move = useMutation({
    mutationFn: ({ id, position }: BookmarkMove) => ChatApi.moveBookmark(pageId, id, position),
    onError: (error) => toast(error.message, "error"),
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });
  const movable = canEdit && !move.isPending && !bookmarks.isError;
  const drag = useBookmarkDrag(movable, (change, folder) => {
    move.mutate(change);
    if (folder) setOpenFolder(folder);
  });
  const savedItems = bookmarks.data ?? [];
  const items = move.isPending && move.variables ? moveBookmarkInList(savedItems, move.variables) : savedItems;
  const folders = items.filter((item) => item.kind === "folder");
  const visibleFolder = drag.previewFolder ?? openFolder;
  // 別のフォルダを開いても、ドラッグ元のリンクをドロップまで DOM に残す。
  const folderPanels = openFolder && openFolder.id !== visibleFolder?.id ? [openFolder, visibleFolder] : [visibleFolder];
  const closeFolder = () => setOpenFolder(null);

  useEffect(() => {
    if (openFolder) folderMenu.current?.focus({ preventScroll: true });
  }, [openFolder]);

  const refresh = () => void qc.invalidateQueries({ queryKey });
  const edit = (item: Editor) => {
    closeFolder();
    setEditor(item);
  };
  const remove = (item: ChatBookmark) => {
    closeFolder();
    const question = item.kind === "folder"
      ? t("フォルダ「{0}」を削除しますか？中のリンクはブックマークバーに戻ります。", item.name)
      : t("ブックマーク「{0}」を削除しますか？", item.name);
    if (!confirm(question)) return;
    void ChatApi.deleteBookmark(pageId, item.id).then(refresh).catch((e: Error) => toast(e.message, "error"));
  };
  const actionsFor = (item: ChatBookmark): MenuItem[] => [
    { label: item.kind === "folder" ? t("名前を変更") : t("編集"), icon: <Pencil size={15} />, onClick: () => edit(item) },
    { label: t("削除"), icon: <Trash2 size={15} />, danger: true, onClick: () => remove(item) },
  ];
  const threadLink = (item: ThreadBookmark, compact = false) => {
    const query = item.reply === null ? `thread=${item.root}` : `m=${item.root}/${item.reply}`;
    const options = t("「{0}」の操作", item.name);
    const dragProps = drag.item(item);
    return (
      <div key={item.id} {...dragProps} className={clsx("group/bookmark flex items-center min-w-0 rounded-md", dragProps.className, compact && "shrink-0")}>
        <Link to={`${channelPath(pageId)}?${query}`} title={item.name} draggable={canEdit ? false : undefined}
          className={clsx(itemClass, compact ? "max-w-44" : "flex-1", movable && "cursor-grab")} onClick={closeFolder}>
          <Link2 size={14} className="shrink-0 text-faint" />
          <span className="truncate">{item.name}</span>
        </Link>
        {canEdit && (
          <MenuButton
            placement="bottom-end"
            button={({ onClick, open }) => (
              <button type="button" title={options} aria-label={options} aria-expanded={open} onClick={onClick}
                className={clsx("grid h-7 w-6 shrink-0 place-items-center rounded-md text-faint hover-bg", !open && "opacity-0 group-hover/bookmark:opacity-100 group-focus-within/bookmark:opacity-100 touch:opacity-100")}>
                <Ellipsis size={15} />
              </button>
            )}
            items={() => actionsFor(item)}
          />
        )}
      </div>
    );
  };

  return (
    <>
      <nav aria-label={t("ブックマーク")} className="flex min-h-9 shrink-0 items-center gap-1.5 border-b border-c bg-soft px-2 sm:px-3">
        <Bookmark size={14} className="shrink-0 text-faint" aria-hidden />
        <div {...drag.end(null)} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-thin" onScroll={() => !drag.active && closeFolder()}>
          {bookmarks.isError ? (
            <button type="button" className={`${itemClass} underline`} onClick={() => void bookmarks.refetch()}>{t("再読み込み")}</button>
          ) : items.length === 0 ? (
            <span className="px-1 text-[12px] text-faint">{bookmarks.isPending ? t("読み込み中…") : t("ブックマーク")}</span>
          ) : items.map((item) => {
            if (item.kind === "thread") return item.folderId === null && threadLink(item, true);
            const dragProps = drag.item(item);
            return (
              <button key={item.id} type="button" title={item.name} aria-expanded={item.id === visibleFolder?.id} {...dragProps}
                className={clsx(itemClass, "max-w-44 shrink-0", item.id === visibleFolder?.id && "bg-[var(--bg-hover)]", dragProps.className)}
                onClick={(e) => setOpenFolder(item.id === openFolder?.id ? null : { id: item.id, anchor: e.currentTarget })}>
                <Folder size={15} className="shrink-0 text-faint" />
                <span className="truncate">{item.name}</span>
                <ChevronDown size={12} className="shrink-0 text-faint" />
              </button>
            );
          })}
          <span aria-hidden className={clsx("h-5 w-0.5 shrink-0 rounded-full", drag.overEnd(null) ? "bg-[var(--accent)]" : "invisible")} />
        </div>
        {canEdit && !bookmarks.isPending && !bookmarks.isError && (
          <MenuButton
            placement="bottom-end"
            button={({ onClick, open }) => (
              <button type="button" className={`${itemClass} shrink-0`} aria-label={t("ブックマークを追加")} aria-expanded={open} onClick={onClick}>
                <Plus size={15} /> {t("追加")}
              </button>
            )}
            items={[
              { label: t("リンクを追加"), icon: <Link2 size={15} />, onClick: () => edit({ kind: "thread", folderId: null }) },
              { label: t("フォルダを作成"), icon: <FolderPlus size={15} />, onClick: () => edit({ kind: "folder" }) },
            ]}
          />
        )}
      </nav>
      {folderPanels.map((panel) => {
        if (!panel) return null;
        const folder = folders.find((item) => item.id === panel.id);
        if (!folder) return null;
        const links = items.filter((item): item is ThreadBookmark => item.kind === "thread" && item.folderId === folder.id);
        return (
          <Popover key={panel.id} anchor={panel.anchor} open onClose={() => !drag.active && closeFolder()}
            className={clsx("w-64 max-w-[calc(100vw-16px)]", panel.id !== visibleFolder?.id && "invisible pointer-events-none")}>
            <div ref={panel.id === openFolder?.id ? folderMenu : undefined} tabIndex={-1} className="outline-none"
              onKeyDown={(e) => e.key === "Escape" && panel.anchor.focus()}>
              <div {...drag.end(folder.id)} className={clsx("p-1", drag.overEnd(folder.id) && "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]")}>
                {links.length
                  ? links.map((item) => threadLink(item))
                  : <div className="px-2 py-1.5 text-[13px] text-faint">{t("リンクがありません")}</div>}
              </div>
              {canEdit && (
                <div className="border-t border-c">
                  <Menu onClose={closeFolder} items={[
                    { label: t("リンクを追加"), icon: <Plus size={15} />, onClick: () => edit({ kind: "thread", folderId: folder.id }) },
                    ...actionsFor(folder),
                  ]} />
                </div>
              )}
            </div>
          </Popover>
        );
      })}
      {canEdit && editor && (
        <BookmarkDialog pageId={pageId} editor={editor} folders={folders} onClose={() => setEditor(null)} onSaved={refresh} />
      )}
    </>
  );
}

function BookmarkDialog({ pageId, editor, folders, onClose, onSaved }: {
  pageId: string;
  editor: Editor;
  folders: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(editor.name ?? "");
  const [url, setUrl] = useState("");
  const [folderId, setFolderId] = useState(editor.kind === "thread" ? editor.folderId ?? "" : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isFolder = editor.kind === "folder";
  const needsUrl = !isFolder && !editor.id;
  const title = isFolder ? (editor.id ? t("名前を変更") : t("フォルダを作成")) : (editor.id ? t("リンクを編集") : t("リンクを追加"));

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    const target = needsUrl ? threadTarget(url, pageId) : null;
    if (needsUrl && !target) {
      setError(t("このチャンネルのスレッドのURLを貼り付けてください。"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const values = { name: name.trim(), folderId: folderId || null };
      if (editor.id) await ChatApi.editBookmark(pageId, editor.id, values);
      else if (target) await ChatApi.createBookmark(pageId, { kind: "thread", ...values, ...target });
      else await ChatApi.createBookmark(pageId, { kind: "folder", name: values.name });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title={title} width={420} onClose={() => !busy && onClose()}>
      <form aria-label={title} className="space-y-3 p-4" onSubmit={(e) => void submit(e)}>
        {needsUrl && (
          <label className="block space-y-1 text-[13px]">
            <span>{t("スレッドのURL")}</span>
            <input className="input w-full" autoFocus required disabled={busy} inputMode="url" maxLength={2048} value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
        )}
        <label className="block space-y-1 text-[13px]">
          <span>{t("名前")}</span>
          <input className="input w-full" autoFocus={!needsUrl} required disabled={busy} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!isFolder && (
          <label className="block space-y-1 text-[13px]">
            <span>{t("保存先")}</span>
            <select className="input w-full" disabled={busy} value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value="">{t("ブックマークバー")}</option>
              {folderId && !folders.some((item) => item.id === folderId) && <option value={folderId} disabled>{t("フォルダが見つかりません。")}</option>}
              {folders.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        )}
        {error && <p role="alert" className="text-[13px] text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>{t("キャンセル")}</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim() || (needsUrl && !url.trim())}>{t("保存")}</button>
        </div>
      </form>
    </Modal>
  );
}
