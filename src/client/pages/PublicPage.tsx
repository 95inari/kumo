import { lazy, Suspense, useEffect, useMemo } from "react";
import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Api } from "../lib/api";
import { StaticAppProvider, pageTitle } from "../lib/app";
import { t } from "../lib/i18n";
import { Spinner } from "../components/ui";
import { PageHeader } from "./PageHeader";
import { DocEditor } from "../editor/DocEditor";
import { DatabaseView } from "../database/DatabaseView";

const BoardEditor = lazy(() => import("../board/BoardEditor"));

export default function PublicPage() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["public", token], queryFn: () => Api.publicPage(token), retry: false });
  const pages = useMemo(() => (q.data ? [q.data.page] : []), [q.data]);
  useEffect(() => {
    if (q.data) document.title = `${pageTitle(q.data.page)} - Kumo`;
  }, [q.data]);
  if (q.isLoading)
    return (
      <div className="h-full flex items-center justify-center">
        <Spinner />
      </div>
    );
  if (!q.data) return <div className="h-full flex items-center justify-center text-soft">{t("このページは公開されていないか、削除されました")}</div>;
  const page = q.data.page;
  return (
    <StaticAppProvider pages={pages}>
      <div className="h-full flex flex-col">
        <div className="h-10 shrink-0 flex items-center justify-between px-4 text-xs text-faint border-b border-c">
          <span>{pageTitle(page)}</span>
          <span>{t("Kumo で公開")}</span>
        </div>
        {page.type === "board" ? (
          <div className="flex-1 min-h-0">
            <Suspense fallback={<Spinner />}>
              <BoardEditor pageId={page.id} publicToken={token} readOnly />
            </Suspense>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            <PageHeader page={page} canEdit={false} />
            <div className={`page-width ${page.fullWidth ? "full" : ""} pb-24 mt-2`}>
              {page.type === "doc" && <DocEditor page={page} canEdit={false} publicToken={token} />}
              {page.type === "database" && <DatabaseView databaseId={page.id} readOnly publicToken={token} />}
              {page.type === "chat" && <p className="text-sm text-faint py-6">{t("チャンネルのメッセージは Web 公開では表示されません")}</p>}
            </div>
          </div>
        )}
      </div>
    </StaticAppProvider>
  );
}
