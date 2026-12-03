import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import clsx from "clsx";
import { ChevronDown, Search, Star, X } from "lucide-react";
import {
  APPENDABLE,
  BODY,
  CONVERT_ERRORS,
  TITLE,
  convertCapture,
  titleFrom,
  type CaptureDatabase,
  type CaptureMode,
  type CapturePreset,
  type CaptureSource,
} from "../../shared/capture";
import type { PropertyType } from "../../shared/types";
import { Api } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { formatNumber, t } from "../lib/i18n";
import { Modal, Popover, Spinner, Tag, Toggle, toast } from "../components/ui";
import { PropIcon } from "../database/meta";
import { formatDateValueRange } from "../database/compute";
import { openPeek } from "../database/peek";
import { CaptureApi } from "./api";

const LAST_KEY = "kumo-capture-last";
interface Last {
  databaseId: string;
  propertyId: string;
}
function readLast(): Last | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as Last | null;
  } catch {
    return null;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 選んだ文章を、データベースの決まった場所（行・項目・本文）に入れるダイアログ */
export function CaptureDialog({ text: initialText, source, onClose }: { text: string; source: CaptureSource; onClose: () => void }) {
  const { users } = useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const last = useMemo(readLast, []);
  const [text, setText] = useState(initialText.trim());
  const [dbQuery, setDbQuery] = useState("");
  const [dbSearch, setDbSearch] = useState("");
  const [rowSearch, setRowSearch] = useState("");
  const [dbAnchor, setDbAnchor] = useState<HTMLElement | null>(null);
  const [databaseId, setDatabaseId] = useState<string | null>(last?.databaseId ?? null);
  const [rowMode, setRowMode] = useState<"new" | "existing">("new");
  const [row, setRow] = useState<{ id: string; title: string } | null>(null);
  const [rowQuery, setRowQuery] = useState("");
  const [propertyId, setPropertyId] = useState<string>(last?.propertyId ?? TITLE);
  const [mode, setMode] = useState<CaptureMode>("set");
  const [title, setTitle] = useState("");
  const [defaults, setDefaults] = useState<Record<string, unknown>>({});
  const [savePreset, setSavePreset] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetShared, setPresetShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(crypto.randomUUID());

  // 検索は入力が止まってから
  useEffect(() => {
    const timer = setTimeout(() => setDbSearch(dbQuery.trim()), 200);
    return () => clearTimeout(timer);
  }, [dbQuery]);
  useEffect(() => {
    const timer = setTimeout(() => setRowSearch(rowQuery.trim()), 200);
    return () => clearTimeout(timer);
  }, [rowQuery]);
  const presets = useQuery({ queryKey: ["capture-presets"], queryFn: CaptureApi.presets });
  const databases = useQuery({
    queryKey: ["capture-dbs", dbSearch, databaseId],
    queryFn: () => CaptureApi.databases(dbSearch, databaseId ? [databaseId] : []),
    placeholderData: (prev) => prev,
  });
  const db: CaptureDatabase | undefined = databases.data?.find((d) => d.id === databaseId) ?? (databaseId ? undefined : databases.data?.[0]);
  useEffect(() => {
    if (!databaseId && databases.data?.[0]) setDatabaseId(databases.data[0].id);
  }, [databaseId, databases.data]);

  const rows = useQuery({
    queryKey: ["capture-rows", db?.id, rowSearch],
    queryFn: () => CaptureApi.rows(db!.id, rowSearch),
    enabled: !!db && rowMode === "existing",
    placeholderData: (prev) => prev,
  });
  // 追記・今の値の確認に、選んだ行の値を読む
  const rowDetail = useQuery({ queryKey: ["page", row?.id], queryFn: () => Api.page(row!.id), enabled: !!row });

  const props = db?.properties ?? [];
  const titleProp = props.find((p) => p.type === "title");
  const prop = propertyId === TITLE ? (titleProp ?? { id: TITLE, name: t("タイトル"), type: "title" as PropertyType, config: {} }) : props.find((p) => p.id === propertyId);
  const isBody = propertyId === BODY;
  // 保存先を変えて項目が無くなったら、タイトルに戻す
  useEffect(() => {
    if (db && !isBody && propertyId !== TITLE && !props.some((p) => p.id === propertyId)) setPropertyId(TITLE);
  }, [db, isBody, propertyId, props]);
  const existing = rowMode === "existing";
  const canAppend = existing && !!prop && !isBody && APPENDABLE.has(prop.type);
  const effectiveMode: CaptureMode = canAppend ? mode : "set";

  const preview = useMemo(() => {
    if (isBody || !prop) return null;
    const page = rowDetail.data?.page;
    const current = prop.type === "title" ? page?.title : prop.id ? page?.properties[prop.id] : undefined;
    return convertCapture(prop, text, {
      today: localDay(),
      instant: (day, h, m) => new Date(`${day}T${pad(h)}:${pad(m)}:00`).toISOString(),
      users,
      current,
      mode: effectiveMode,
    });
  }, [isBody, prop, text, users, rowDetail.data, effectiveMode]);

  const applyPreset = (p: CapturePreset) => {
    setDatabaseId(p.databaseId);
    setPropertyId(p.propertyId);
    setMode(p.mode);
    setDefaults(p.defaults);
    if (p.rowId) {
      setRowMode("existing");
      setRow({ id: p.rowId, title: p.rowTitle ?? "" });
    } else {
      setRowMode("new");
      setRow(null);
    }
  };

  const submit = async () => {
    if (!db || busy) return;
    if (existing && !row) return setError(t("入れる行を選んでください"));
    if (preview && !preview.ok) return setError(t(CONVERT_ERRORS[preview.error]));
    setBusy(true);
    setError("");
    try {
      const result = await CaptureApi.capture({
        requestId: requestId.current,
        text,
        source,
        target: { databaseId: db.id, rowId: existing ? row!.id : null, propertyId, mode: effectiveMode },
        title: !existing && propertyId !== TITLE ? title.trim() || null : null,
        values: Object.keys(defaults).length ? defaults : null,
      });
      localStorage.setItem(LAST_KEY, JSON.stringify({ databaseId: db.id, propertyId } satisfies Last));
      if (savePreset) {
        await CaptureApi.createPreset({
          name: presetName.trim() || presetLabel(db, propertyId, props),
          shared: presetShared,
          databaseId: db.id,
          rowId: existing ? row!.id : null,
          propertyId,
          mode: effectiveMode,
          defaults,
        }).catch((e) => toast((e as Error).message, "error"));
        void qc.invalidateQueries({ queryKey: ["capture-presets"] });
      }
      void qc.invalidateQueries({ queryKey: ["captures"] });
      onClose();
      toast(result.createdRow ? t("「{0}」に行を追加しました", pageTitle({ title: db.title })) : t("「{0}」に入れました", pageTitle({ title: result.title })), "info", {
        actions: [
          { label: t("開く"), onClick: () => openPeek(navigate, result.rowId) },
          {
            label: t("取り消す"),
            onClick: () =>
              void CaptureApi.undo(result.id)
                .then(() => {
                  toast(t("取り消しました"));
                  void qc.invalidateQueries({ queryKey: ["captures"] });
                })
                .catch((e) => toast((e as Error).message, "error")),
          },
        ],
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const writable = props.filter((p) => p.type !== "title");
  return (
    <Modal open onClose={onClose} title={t("データベースに入れる")} width={560}>
      <div
        className="p-4 space-y-4 text-sm"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <textarea
          className="input min-h-[72px] max-h-[200px] text-[13px] leading-relaxed"
          rows={Math.min(8, Math.max(3, text.split("\n").length))}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={t("入れる文章")}
        />
        <p className="text-xs text-faint -mt-2">{t("残したい部分だけ残して編集できます")}</p>

        {!!presets.data?.length && (
          <div className="flex flex-wrap gap-1.5 items-center">
            <Star size={13} className="text-faint" />
            {presets.data.map((p) => (
              <span key={p.id} className="inline-flex items-center rounded-full border border-c text-xs">
                <button className="pl-2.5 pr-1.5 py-1 hover-bg rounded-l-full" title={p.databaseTitle} onClick={() => applyPreset(p)}>
                  {p.databaseIcon ?? defaultIcon("database")} {p.name}
                </button>
                {p.mine && (
                  <button
                    className="pr-2 pl-0.5 py-1 text-faint hover:text-red-500"
                    title={t("登録を外す")}
                    onClick={() => void CaptureApi.deletePreset(p.id).then(() => qc.invalidateQueries({ queryKey: ["capture-presets"] }))}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        <div className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-3 items-center">
          <span className="text-soft">{t("保存先")}</span>
          <div>
            <button className="btn w-full justify-between" onClick={(e) => setDbAnchor(e.currentTarget)}>
              <span className="truncate">
                {db ? `${db.icon ?? defaultIcon("database")} ${pageTitle(db)}` : databases.isLoading ? t("読み込み中…") : t("データベースを選ぶ")}
                {db?.parentTitle && <span className="text-faint text-xs ml-2">{db.parentTitle}</span>}
              </span>
              <ChevronDown size={14} className="text-faint shrink-0" />
            </button>
            <Popover anchor={dbAnchor} open={!!dbAnchor} onClose={() => setDbAnchor(null)} style={{ width: dbAnchor?.offsetWidth ?? 360 }}>
              <div className="p-2 border-b border-c flex items-center gap-2">
                <Search size={14} className="text-faint" />
                <input autoFocus className="flex-1 bg-transparent outline-none text-sm" placeholder={t("データベースを検索")} value={dbQuery} onChange={(e) => setDbQuery(e.target.value)} />
              </div>
              <div className="p-1 max-h-72 overflow-auto">
                {databases.data?.map((d) => (
                  <button
                    key={d.id}
                    className={clsx("menu-item", d.id === db?.id && "active-bg")}
                    onClick={() => {
                      setDatabaseId(d.id);
                      setRow(null);
                      setDefaults({});
                      setDbAnchor(null);
                    }}
                  >
                    <span>{d.icon ?? defaultIcon("database")}</span>
                    <span className="flex-1 truncate text-left">{pageTitle(d)}</span>
                    {d.parentTitle && <span className="text-xs text-faint truncate max-w-[40%]">{d.parentTitle}</span>}
                  </button>
                ))}
                {databases.data?.length === 0 && <div className="px-3 py-4 text-faint text-center">{t("行を追加できるデータベースがありません")}</div>}
              </div>
            </Popover>
          </div>

          <span className="text-soft">{t("行")}</span>
          <div className="space-y-2">
            <div className="flex gap-1">
              {(["new", "existing"] as const).map((m) => (
                <button key={m} className={clsx("btn text-xs", rowMode === m && "active-bg")} onClick={() => setRowMode(m)} disabled={!db}>
                  {m === "new" ? t("新しい行") : t("既存の行")}
                </button>
              ))}
            </div>
            {existing && (
              <div className="rounded-md border border-c">
                <div className="flex items-center gap-2 px-2 py-1.5 border-b border-c">
                  <Search size={13} className="text-faint" />
                  <input className="flex-1 bg-transparent outline-none text-[13px]" placeholder={t("行を検索")} value={rowQuery} onChange={(e) => setRowQuery(e.target.value)} />
                  {rows.isFetching && <Spinner className="h-3.5 w-3.5" />}
                </div>
                <div className="max-h-36 overflow-auto p-1">
                  {rows.data?.map((r) => (
                    <button key={r.id} className={clsx("menu-item py-1", row?.id === r.id && "active-bg")} onClick={() => setRow(r)}>
                      <span>{r.icon ?? "📄"}</span>
                      <span className="truncate text-left">{pageTitle(r)}</span>
                    </button>
                  ))}
                  {rows.data?.length === 0 && <div className="px-2 py-2 text-faint text-xs">{t("見つかりません")}</div>}
                </div>
              </div>
            )}
          </div>

          <span className="text-soft">{t("項目")}</span>
          <div className="flex gap-2 items-center">
            <select className="input py-1.5" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} disabled={!db}>
              <option value={TITLE}>{t("タイトル")}</option>
              <option value={BODY}>{t("本文に追記")}</option>
              {writable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {canAppend && (
              <div className="flex shrink-0 rounded-md border border-c overflow-hidden text-xs">
                {(["set", "append"] as const).map((m) => (
                  <button key={m} className={clsx("px-2 py-1.5", mode === m ? "active-bg" : "hover-bg")} onClick={() => setMode(m)}>
                    {m === "set" ? t("上書き") : t("追記")}
                  </button>
                ))}
              </div>
            )}
          </div>

          {!existing && propertyId !== TITLE && (
            <>
              <span className="text-soft">{t("タイトル")}</span>
              <input className="input py-1.5" value={title} placeholder={titleFrom(text) || t("無題")} onChange={(e) => setTitle(e.target.value)} />
            </>
          )}
        </div>

        <div className="rounded-md bg-soft px-3 py-2 min-h-[38px] flex items-center gap-2 text-[13px]">
          {prop && !isBody && <PropIcon type={prop.type} />}
          <span className="text-soft shrink-0">{isBody ? t("本文") : prop?.name}</span>
          <span className="text-faint">→</span>
          <span className="min-w-0 flex-1">
            {isBody ? (
              <span className="text-soft">{t("本文の最後に引用として入れ、出典のリンクを付けます")}</span>
            ) : preview?.ok ? (
              <PreviewValue type={prop!.type} value={preview.value} create={preview.create} includeTime={!!prop!.config.dateIncludeTime} users={users} />
            ) : preview ? (
              <span className="text-red-600 dark:text-red-400">{t(CONVERT_ERRORS[preview.error])}</span>
            ) : null}
          </span>
        </div>
        {Object.keys(defaults).length > 0 && (
          <div className="text-xs text-soft flex items-center gap-2 flex-wrap">
            {t("一緒に入れる値")}:
            {Object.keys(defaults).map((k) => (
              <span key={k}>{props.find((p) => p.id === k)?.name ?? k}</span>
            ))}
            <button className="text-faint hover:underline" onClick={() => setDefaults({})}>
              {t("外す")}
            </button>
          </div>
        )}

        <div className="flex items-center gap-3 flex-wrap text-[13px]">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={savePreset} onChange={(e) => setSavePreset(e.target.checked)} />
            {t("よく使う保存先に登録")}
          </label>
          {savePreset && (
            <>
              <input className="input py-1 w-44" value={presetName} placeholder={db ? presetLabel(db, propertyId, props) : ""} onChange={(e) => setPresetName(e.target.value)} />
              <label className="flex items-center gap-1.5 text-soft">
                <Toggle checked={presetShared} onChange={setPresetShared} /> {t("全員で使う")}
              </label>
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="text-red-600 dark:text-red-400 text-[13px]">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>
            {t("キャンセル")}
          </button>
          <button className="btn btn-primary" disabled={!db || busy || !text.trim() || (existing && !row)} onClick={() => void submit()}>
            {busy ? <Spinner className="h-4 w-4" /> : null}
            {t("入れる")} <span className="kbd ml-1 opacity-70">⌘↵</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

function presetLabel(db: CaptureDatabase, propertyId: string, props: CaptureDatabase["properties"]) {
  const name = propertyId === TITLE ? t("新しい行") : propertyId === BODY ? t("本文") : (props.find((p) => p.id === propertyId)?.name ?? "");
  return `${pageTitle(db)} · ${name}`;
}

function PreviewValue({ type, value, create, includeTime, users }: { type: PropertyType; value: unknown; create?: string[]; includeTime: boolean; users: { id: string; name: string }[] }) {
  switch (type) {
    case "date":
      return <span>{formatDateValueRange(value as { start: string; end: string | null }, includeTime)}</span>;
    case "select":
    case "status":
      return (
        <span className="inline-flex items-center gap-2">
          <Tag name={value as string} />
          {create?.length ? <span className="text-xs text-faint">{t("新しい選択肢")}</span> : null}
        </span>
      );
    case "multi_select":
      return (
        <span className="inline-flex flex-wrap items-center gap-1">
          {(value as string[]).map((n) => (
            <Tag key={n} name={n} />
          ))}
          {create?.length ? <span className="text-xs text-faint">{t("新しい選択肢: {0}", create.join(", "))}</span> : null}
        </span>
      );
    case "person":
      return <span>{(value as string[]).map((id) => users.find((u) => u.id === id)?.name ?? id).join(", ")}</span>;
    case "number":
      return <span>{formatNumber(value as number)}</span>;
    case "checkbox":
      return <span>{value ? "☑" : "☐"}</span>;
    default:
      return <span className="line-clamp-2 whitespace-pre-wrap break-words">{String(value)}</span>;
  }
}
