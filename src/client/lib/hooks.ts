import { appUrl } from "./workspace";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import type { PageSummary, PageType } from "../../shared/types";
import { Api } from "./api";
import { toast } from "../components/ui";
import { t } from "./i18n";

export function buildChildren(pages: PageSummary[]) {
  const ids = new Set(pages.map((p) => p.id));
  const map = new Map<string | null, PageSummary[]>();
  for (const p of pages) {
    // 親が見えない（権限なし）ページはルート扱い
    const parent = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    const arr = map.get(parent) ?? [];
    arr.push(p);
    map.set(parent, arr);
  }
  for (const arr of map.values()) arr.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return map;
}

export function useCreatePage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useCallback(
    async (opts: { type?: PageType; parentId?: string | null; templateId?: string | null; title?: string; open?: boolean; afterId?: string | null }) => {
      try {
        const p = await Api.createPage({
          type: opts.type ?? "doc",
          parentId: opts.parentId ?? null,
          templateId: opts.templateId,
          title: opts.title ?? (opts.type === "board" ? "" : undefined),
          afterId: opts.afterId,
        });
        await qc.invalidateQueries({ queryKey: ["pages"] });
        if (opts.open !== false) navigate(`/p/${p.id}`);
        return p;
      } catch (e) {
        toast((e as Error).message, "error");
        return null;
      }
    },
    [qc, navigate],
  );
}

export function usePageActions() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["pages"] }), qc.invalidateQueries({ queryKey: ["page"] }), qc.invalidateQueries({ queryKey: ["trash"] })]);
  return {
    archive: async (id: string, currentId?: string) => {
      try {
        await Api.archivePage(id);
        await refresh();
        toast(t("ゴミ箱に移動しました"));
        if (currentId === id) navigate("/");
      } catch (e) {
        toast((e as Error).message, "error");
      }
    },
    duplicate: async (id: string) => {
      try {
        toast(t("複製しています…"));
        const r = await Api.duplicatePage(id);
        await refresh();
        navigate(`/p/${r.id}`);
      } catch (e) {
        toast((e as Error).message, "error");
      }
    },
    favorite: async (id: string, on: boolean) => {
      await Api.favorite(id, on);
      await refresh();
    },
    move: async (id: string, parentId: string | null, pos: { afterId?: string | null; beforeId?: string | null } = {}) => {
      try {
        await Api.updatePage(id, { parentId, ...pos });
        await refresh();
      } catch (e) {
        toast((e as Error).message, "error");
      }
    },
    copyLink: async (id: string) => {
      await navigator.clipboard.writeText(appUrl(`/p/${id}`));
      toast(t("リンクをコピーしました"));
    },
    refresh,
  };
}
