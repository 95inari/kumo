import { useMemo } from "react";
import type { PageSummary } from "../../shared/types";
import { pageTitle, useApp } from "../lib/app";
import { usePageActions } from "../lib/hooks";
import { t } from "../lib/i18n";
import { Modal, toast } from "./ui";
import { PagePicker } from "./Dialogs";

export function MoveDialog({ open, onClose, page }: { open: boolean; onClose: () => void; page: Pick<PageSummary, "id" | "title"> }) {
  const { pages } = useApp();
  const actions = usePageActions();
  // 自分と子孫は移動先にできない
  const exclude = useMemo(() => {
    const ex = new Set<string>([page.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const p of pages) if (p.parentId && ex.has(p.parentId) && !ex.has(p.id)) {
        ex.add(p.id);
        changed = true;
      }
    }
    return ex;
  }, [pages, page.id]);
  if (!open) return null;
  return (
    <Modal open={open} onClose={onClose} title={t("「{0}」の移動先", pageTitle(page))} width={440}>
      <PagePicker
        allowRoot
        exclude={exclude}
        filter={(p) => p.type !== "database" && (p.access === "edit" || p.access === "full")}
        onPick={async (target) => {
          onClose();
          await actions.move(page.id, target?.id ?? null);
          toast(t("「{0}」に移動しました", target ? pageTitle(target) : t("トップ")));
        }}
      />
    </Modal>
  );
}
