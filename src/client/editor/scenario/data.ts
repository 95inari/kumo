import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";

/** GET /api/scenario/pages/:id/context — エディタで使うシーン・キャラクターの一覧 */
export interface ScenarioItem {
  id: string;
  title: string;
  icon: string | null;
}
export interface ScenarioContext {
  pageId: string;
  /** このページが行として属するデータベース（シーンDB） */
  databaseId: string | null;
  databaseTitle: string;
  /** 同じデータベースの行（sort_key 順） */
  scenes: ScenarioItem[];
  /** シーンDBから別のDBへのリレーション（キャラクターDB） */
  characters: null | {
    databaseId: string;
    title: string;
    icon: string | null;
    propertyId: string;
    propertyName: string;
    rows: ScenarioItem[];
  };
  /** このシーンのキャラクター・リレーションの値 */
  sceneCharacterIds: string[];
}

export const scenarioContextKey = (pageId: string) => ["scenario-context", pageId] as const;

const enc = encodeURIComponent;

export function useScenarioContext(pageId: string, enabled: boolean) {
  return useQuery({
    queryKey: scenarioContextKey(pageId),
    queryFn: () => api<ScenarioContext>(`/api/scenario/pages/${enc(pageId)}/context`),
    enabled: enabled && !!pageId,
    staleTime: 60_000,
    retry: false,
  });
}

export interface PageTitle extends ScenarioItem {
  type: string;
  databaseId: string | null;
}

/** 一覧にないページ（別DBの行など）のタイトル */
export function usePageTitle(pageId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["scenario-title", pageId],
    queryFn: async () => (await api<PageTitle[]>(`/api/scenario/titles?ids=${enc(pageId)}`))[0] ?? null,
    enabled: enabled && !!pageId,
    staleTime: 60_000,
    retry: false,
  });
}
