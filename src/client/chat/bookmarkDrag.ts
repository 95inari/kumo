import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import clsx from "clsx";
import type { ChatBookmark, ChatBookmarkPosition } from "../../shared/chat";

export type BookmarkMove = { id: string; position: ChatBookmarkPosition };
export type BookmarkFolderAnchor = { id: string; anchor: HTMLButtonElement };

const BOOKMARK_DRAG_TYPE = "application/x-kumo-bookmark";
const FOLDER_OPEN_DELAY = 400;
const folderOf = (item: ChatBookmark) => item.kind === "thread" ? item.folderId : null;

export function moveBookmarkInList(items: ChatBookmark[], { id, position }: BookmarkMove): ChatBookmark[] {
  const item = items.find((entry) => entry.id === id);
  if (!item) return items;
  const { folderId } = position;
  if (folderId !== null && (item.kind === "folder" || !items.some((entry) => entry.kind === "folder" && entry.id === folderId))) return items;

  const ordered = items.filter((entry) => entry.id !== id);
  let index = ordered.length;
  if (position.side !== "end") {
    index = ordered.findIndex((entry) => entry.id === position.anchorId && folderOf(entry) === folderId);
    if (index < 0) return items;
    if (position.side === "after") index += 1;
  }
  ordered.splice(index, 0, item.kind === "folder" ? item : { ...item, folderId });
  return ordered;
}

type DropIndicator = { id: string | null; side: ChatBookmarkPosition["side"] };
type PositionAt = (event: DragEvent<HTMLElement>, dragged: ChatBookmark) => ChatBookmarkPosition | null;

function folderDropTarget(position: ChatBookmarkPosition | null, element: HTMLElement): BookmarkFolderAnchor | null {
  if (position?.side !== "end" || !position.folderId || !(element instanceof HTMLButtonElement)) return null;
  return { id: position.folderId, anchor: element };
}

export function useBookmarkDrag(enabled: boolean, onMove: (move: BookmarkMove, folder: BookmarkFolderAnchor | null) => void) {
  const source = useRef<ChatBookmark | null>(null);
  const hoverOpen = useRef<{ anchor: HTMLButtonElement; timer: number } | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [over, setOver] = useState<DropIndicator | null>(null);
  const [previewFolder, setPreviewFolder] = useState<BookmarkFolderAnchor | null>(null);

  const cancelHoverOpen = useCallback(() => {
    window.clearTimeout(hoverOpen.current?.timer);
    hoverOpen.current = null;
  }, []);
  useEffect(() => cancelHoverOpen, [cancelHoverOpen, enabled]);

  const reset = () => {
    cancelHoverOpen();
    source.current = null;
    setDraggedId(null);
    setOver(null);
    setPreviewFolder(null);
  };

  const dropHandlers = (id: string | null, positionAt: PositionAt) => ({
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!enabled || !source.current || !e.dataTransfer.types.includes(BOOKMARK_DRAG_TYPE)) return;
      e.stopPropagation();
      const position = positionAt(e, source.current);
      if (position) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }
      const target = folderDropTarget(position, e.currentTarget);
      if (hoverOpen.current?.anchor !== target?.anchor) {
        cancelHoverOpen();
        if (target && target.id !== previewFolder?.id) {
          const timer = window.setTimeout(() => {
            if (source.current && target.anchor.isConnected) setPreviewFolder(target);
          }, FOLDER_OPEN_DELAY);
          hoverOpen.current = { anchor: target.anchor, timer };
        }
      }
      setOver((previous) => {
        if (!position) return null;
        return previous?.id === id && previous.side === position.side ? previous : { id, side: position.side };
      });
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!source.current || (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) return;
      e.stopPropagation();
      if (hoverOpen.current?.anchor === e.currentTarget) cancelHoverOpen();
      setOver((previous) => previous?.id === id ? null : previous);
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (!enabled || !source.current || e.dataTransfer.getData(BOOKMARK_DRAG_TYPE) !== source.current.id) return;
      e.preventDefault();
      e.stopPropagation();
      const item = source.current;
      const position = positionAt(e, item);
      reset();
      if (position) {
        const folder = folderDropTarget(position, e.currentTarget) ?? (position.folderId === previewFolder?.id ? previewFolder : null);
        onMove({ id: item.id, position }, folder);
      }
    },
  });

  const item = (bookmark: ChatBookmark) => {
    const folderId = folderOf(bookmark);
    const horizontal = folderId === null;
    const side = over?.id === bookmark.id ? over.side : undefined;
    return {
      draggable: enabled,
      className: clsx(
        "relative",
        enabled && "cursor-grab",
        draggedId === bookmark.id && "opacity-50",
        side === "end" && "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] ring-1 ring-inset ring-[var(--accent)]",
        (side === "before" || side === "after") && "after:pointer-events-none after:absolute after:z-10 after:rounded-full after:bg-[var(--accent)]",
        side === "before" && (horizontal ? "after:inset-y-1 after:left-0 after:w-0.5" : "after:inset-x-1 after:top-0 after:h-0.5"),
        side === "after" && (horizontal ? "after:inset-y-1 after:right-0 after:w-0.5" : "after:inset-x-1 after:bottom-0 after:h-0.5"),
      ),
      onDragStart: (e: DragEvent<HTMLElement>) => {
        if (!enabled) return;
        reset();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(BOOKMARK_DRAG_TYPE, bookmark.id);
        source.current = bookmark;
        setDraggedId(bookmark.id);
      },
      onDragEnd: reset,
      ...dropHandlers(bookmark.id, (e, dragged) => {
        if (dragged.id === bookmark.id) return null;
        const rect = e.currentTarget.getBoundingClientRect();
        const offset = horizontal ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height;
        if (bookmark.kind === "folder" && dragged.kind === "thread" && offset >= 0.28 && offset <= 0.72) {
          return { side: "end", folderId: bookmark.id };
        }
        return { side: offset < 0.5 ? "before" : "after", folderId, anchorId: bookmark.id };
      }),
    };
  };

  return {
    item,
    active: draggedId !== null,
    previewFolder: enabled ? previewFolder : null,
    overEnd: (folderId: string | null) => over?.id === folderId && over.side === "end",
    end: (folderId: string | null) => dropHandlers(folderId, (_e, dragged) =>
      folderId !== null && dragged.kind === "folder" ? null : { side: "end", folderId },
    ),
  };
}
