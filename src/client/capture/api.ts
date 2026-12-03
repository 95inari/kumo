import { api } from "../lib/api";
import type { CaptureDatabase, CaptureInfo, CaptureMode, CapturePreset, CaptureResult, CaptureSource, CaptureTarget } from "../../shared/capture";

/** 取り込み API（/api/captures） */
export const CaptureApi = {
  capture: (body: { requestId: string; text: string; source: CaptureSource; target: CaptureTarget; title?: string | null; values?: Record<string, unknown> | null }) =>
    api<CaptureResult>("/api/captures", { method: "POST", json: body }),
  undo: (id: string) => api<{ ok: true }>(`/api/captures/${encodeURIComponent(id)}/undo`, { method: "POST" }),
  forRow: (pageId: string) => api<CaptureInfo[]>(`/api/captures?pageId=${encodeURIComponent(pageId)}`),
  forSource: (prefix: string) => api<CaptureInfo[]>(`/api/captures?source=${encodeURIComponent(prefix)}`),
  databases: (q: string, ids: string[] = []) => api<CaptureDatabase[]>(`/api/captures/databases?q=${encodeURIComponent(q)}&ids=${encodeURIComponent(ids.join(","))}`),
  rows: (databaseId: string, q: string) => api<{ id: string; title: string; icon: string | null }[]>(`/api/captures/rows?databaseId=${encodeURIComponent(databaseId)}&q=${encodeURIComponent(q)}`),
  presets: () => api<CapturePreset[]>("/api/captures/presets"),
  createPreset: (body: { name: string; shared?: boolean; databaseId: string; rowId?: string | null; propertyId: string; mode?: CaptureMode; defaults?: Record<string, unknown> }) =>
    api<{ id: string }>("/api/captures/presets", { method: "POST", json: body }),
  deletePreset: (id: string) => api(`/api/captures/presets/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
