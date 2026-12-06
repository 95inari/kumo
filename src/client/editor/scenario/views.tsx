import { appPath } from "../../lib/workspace";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BlockNoteEditor } from "@blocknote/core";
import { ArrowRight, ChevronDown, GitBranch, Plus, Search, X } from "lucide-react";
import { DocPageContext } from "../context";
import { Popover, toast } from "../../components/ui";
import { Api } from "../../lib/api";
import { pageTitle, useApp } from "../../lib/app";
import { t } from "../../lib/i18n";
import { scenarioContextKey, usePageTitle, useScenarioContext, type ScenarioContext } from "./data";
import { dialogueEntries, setEditorCharacters, speakerHue, subscribePicker, type PMNodeLike, type SpeakerRef } from "./speakers";

/**
 * シナリオ用ブロックの表示部分。
 * ※ DocPageContext は ../context から（schema.tsx との循環 import を避ける）
 */

type AnyEditor = BlockNoteEditor<any, any, any>;
type ContentRef = (node: HTMLElement | null) => void;

const composing = (e: ReactKeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** エディタへフォーカスを戻す（ブロックの末尾） */
function refocus(editor: AnyEditor, blockId: string) {
  requestAnimationFrame(() => {
    try {
      editor.setTextCursorPosition(blockId, "end");
      editor.focus();
    } catch {
      /* ブロックが消えていれば何もしない */
    }
  });
}

/** キャラクターDBの一覧をキーボード操作（Tab の切り替え・Enter の次の話者）から使えるようにする */
function useEditorCharacters(editor: AnyEditor, ctx: ScenarioContext | undefined) {
  useEffect(() => {
    const rows = ctx?.characters?.rows;
    if (!rows) return;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ref = (r: { id: string; title: string }): SpeakerRef => ({ speaker: r.title.trim(), characterId: r.id });
    setEditorCharacters(editor, {
      scene: (ctx.sceneCharacterIds ?? [])
        .map((id) => byId.get(id))
        .filter((r): r is NonNullable<typeof r> => !!r)
        .map(ref)
        .filter((r) => r.speaker),
      all: rows.map(ref).filter((r) => r.speaker),
    });
  }, [editor, ctx]);
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** ↑↓ と Enter で選べる一覧の共通処理 */
function useListNav(count: number) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive((a) => Math.min(a, Math.max(0, count - 1))), [count]);
  const onKey = (e: ReactKeyboardEvent, choose: (i: number) => void) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (count ? (a + 1) % count : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (count ? (a - 1 + count) % count : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (count) choose(active);
    }
  };
  return { active, setActive, onKey };
}

// =====================================================================
// セリフ
// =====================================================================
export interface DialogueProps {
  speaker: string;
  characterId: string;
  expression: string;
}

export function DialogueView({ block, editor, contentRef }: { block: { id: string; props: DialogueProps }; editor: AnyEditor; contentRef: ContentRef }) {
  const { pageId, publicToken } = useContext(DocPageContext);
  const editable = editor.isEditable;
  const ctx = useScenarioContext(pageId, !publicToken);
  useEditorCharacters(editor, ctx.data);
  const { speaker, characterId, expression } = block.props;
  const character = characterId ? ctx.data?.characters?.rows.find((r) => r.id === characterId) : undefined;
  // キャラクターDBの名前が変わっていれば、そちらを表示（書き出しも同じ）
  const name = (character?.title?.trim() || speaker).trim();
  const chipRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => (editable ? subscribePicker("speaker", block.id, () => setOpen(true)) : undefined), [editable, block.id]);
  const close = useCallback(() => setOpen(false), []);
  const done = useCallback(
    (back: boolean) => {
      setOpen(false);
      if (back) refocus(editor, block.id);
    },
    [editor, block.id],
  );

  const style = name ? ({ "--sp-h": speakerHue(name) } as CSSProperties) : undefined;
  const inner = (
    <>
      {character?.icon && <span className="shrink-0">{character.icon}</span>}
      <span className="kumo-sp-name">{name || (editable ? t("話者") : "—")}</span>
      {editable && <ChevronDown size={12} className="shrink-0 opacity-50" />}
    </>
  );
  return (
    <div className="kumo-dialogue" data-speaker={name || undefined}>
      <div className="kumo-dialogue-speaker" contentEditable={false}>
        {editable ? (
          <button
            ref={chipRef}
            type="button"
            className="kumo-sp"
            data-empty={name ? undefined : ""}
            style={style}
            title={t("話者を選ぶ（Tab / Shift+Tab で切り替え）")}
            aria-haspopup="listbox"
            aria-expanded={open}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((v) => !v)}
          >
            {inner}
          </button>
        ) : (
          <span className="kumo-sp" data-empty={name ? undefined : ""} style={style}>
            {inner}
          </span>
        )}
        {expression && (
          <span className="kumo-dialogue-expr" title={t("表情・演出: {0}", expression)}>
            {expression}
          </span>
        )}
      </div>
      <div className="kumo-dialogue-text" ref={contentRef} />
      {open && editable && (
        <Popover anchor={chipRef.current} open onClose={close}>
          <SpeakerPicker editor={editor} block={block} ctx={ctx.data} currentName={name} onDone={done} />
        </Popover>
      )}
    </div>
  );
}

interface SpeakerOption {
  key: string;
  name: string;
  characterId: string;
  icon?: string | null;
  group: string;
  free?: boolean;
}

function SpeakerPicker({
  editor,
  block,
  ctx,
  currentName,
  onDone,
}: {
  editor: AnyEditor;
  block: { id: string; props: DialogueProps };
  ctx: ScenarioContext | undefined;
  currentName: string;
  onDone: (refocus: boolean) => void;
}) {
  const [q, setQ] = useState("");
  const [expr, setExpr] = useState(block.props.expression);
  const exprDirty = useRef(false);
  // 文書内の話者（最近使った順）
  const docSpeakers = useMemo(() => {
    const entries = dialogueEntries(editor.prosemirrorState.doc as unknown as PMNodeLike);
    const seen = new Map<string, SpeakerRef>();
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.speaker && !seen.has(e.speaker)) seen.set(e.speaker, { speaker: e.speaker, characterId: e.characterId });
    }
    return [...seen.values()];
  }, [editor]);

  const options = useMemo(() => {
    const chars = ctx?.characters?.rows ?? [];
    const sceneIds = new Set(ctx?.sceneCharacterIds ?? []);
    const ql = q.trim().toLowerCase();
    const out: SpeakerOption[] = [];
    const used = new Set<string>();
    const push = (o: SpeakerOption) => {
      if (!o.name || used.has(o.name) || (ql && !o.name.toLowerCase().includes(ql))) return;
      used.add(o.name);
      out.push(o);
    };
    for (const r of chars) if (sceneIds.has(r.id)) push({ key: `c:${r.id}`, name: r.title.trim(), characterId: r.id, icon: r.icon, group: t("このシーンの登場人物") });
    for (const s of docSpeakers) {
      const c = chars.find((r) => r.id === s.characterId) ?? chars.find((r) => r.title.trim() === s.speaker);
      push({ key: `d:${s.speaker}`, name: c?.title.trim() || s.speaker, characterId: c?.id ?? "", icon: c?.icon, group: t("この台本の話者") });
    }
    for (const r of chars) push({ key: `c:${r.id}`, name: r.title.trim(), characterId: r.id, icon: r.icon, group: ctx?.characters?.title?.trim() || t("キャラクター") });
    const typed = q.trim();
    if (typed && !out.some((o) => o.name === typed)) out.push({ key: "free", name: typed, characterId: "", group: "", free: true });
    return out;
  }, [q, ctx, docSpeakers]);
  const nav = useListNav(options.length);

  const saveExpr = () => {
    if (!exprDirty.current) return;
    exprDirty.current = false;
    editor.updateBlock(block.id, { props: { expression: expr.trim() } });
  };
  const choose = (o: { name: string; characterId: string }) => {
    editor.updateBlock(block.id, { props: { speaker: o.name, characterId: o.characterId, ...(exprDirty.current ? { expression: expr.trim() } : {}) } });
    exprDirty.current = false;
    onDone(true);
  };

  let lastGroup = "";
  return (
    <div className="w-[280px] text-sm" role="dialog" aria-label={t("話者を選ぶ")}>
      <div className="p-2 border-b border-c">
        <div className="relative">
          <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
          <input
            autoFocus
            className="input pl-7 py-1"
            placeholder={t("話者の名前（新しい名前も可）")}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              nav.setActive(0);
            }}
            onKeyDown={(e) => {
              // IME 変換中の Esc は変換の取り消しなので、ポップオーバーを閉じない
              if (composing(e)) {
                if (e.key === "Escape") e.stopPropagation();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onDone(true);
                return;
              }
              nav.onKey(e, (i) => choose(options[i]));
            }}
          />
        </div>
      </div>
      <div className="max-h-[260px] overflow-auto scrollbar-thin p-1" role="listbox">
        {options.length === 0 && <div className="px-2 py-3 text-[13px] text-faint">{t("名前を入力すると、その名前を話者にできます")}</div>}
        {options.map((o, i) => {
          const header = o.group && o.group !== lastGroup ? o.group : null;
          if (o.group) lastGroup = o.group;
          return (
            <div key={o.key}>
              {header && <div className="px-2 pt-2 pb-0.5 text-[11px] text-faint">{header}</div>}
              <button
                type="button"
                role="option"
                aria-selected={i === nav.active}
                data-active={i === nav.active}
                className="menu-item"
                onMouseEnter={() => nav.setActive(i)}
                onClick={() => choose(o)}
              >
                {o.free ? (
                  <Plus size={14} className="shrink-0 text-faint" />
                ) : (
                  <span className="kumo-sp !h-5 !px-1.5 !text-[11px] shrink-0" style={{ "--sp-h": speakerHue(o.name) } as CSSProperties}>
                    {o.icon || o.name.slice(0, 1)}
                  </span>
                )}
                <span className="flex-1 truncate">{o.free ? t("「{0}」を話者にする", o.name) : o.name}</span>
                {o.name === currentName && !o.free && <span className="text-[11px] text-faint">{t("現在")}</span>}
              </button>
            </div>
          );
        })}
      </div>
      <div className="border-t border-c p-2 space-y-1.5">
        <label className="block">
          <span className="block text-[11px] text-faint mb-0.5">{t("表情・演出（任意）")}</span>
          <input
            className="input py-1 text-[13px]"
            placeholder={t("例: 笑顔 / 小声 / 遠くから")}
            value={expr}
            onChange={(e) => {
              exprDirty.current = true;
              setExpr(e.target.value);
            }}
            onBlur={saveExpr}
            onKeyDown={(e) => {
              if (composing(e)) {
                if (e.key === "Escape") e.stopPropagation();
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                saveExpr();
                onDone(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onDone(true);
              }
            }}
          />
        </label>
        <div className="flex items-center justify-between gap-2 text-[11px] text-faint">
          <span>{t("Tab / Shift+Tab で話者を切り替え")}</span>
          {block.props.speaker && (
            <button type="button" className="inline-flex items-center gap-0.5 hover:underline" onClick={() => choose({ name: "", characterId: "" })}>
              <X size={11} /> {t("話者なし")}
            </button>
          )}
        </div>
        {ctx?.databaseId && !ctx.characters && (
          <div className="text-[11px] text-faint leading-4">{t("シーンのデータベースにキャラクターDBへのリレーションを追加すると、ここにキャラクターが並びます")}</div>
        )}
      </div>
    </div>
  );
}

// =====================================================================
// ト書き
// =====================================================================
export function DirectionView({ contentRef }: { contentRef: ContentRef }) {
  return (
    <div className="kumo-direction">
      <span className="kumo-direction-label" contentEditable={false}>
        {t("ト書き")}
      </span>
      <div className="kumo-direction-text" ref={contentRef} />
    </div>
  );
}

// =====================================================================
// 選択肢
// =====================================================================
export interface ChoiceProps {
  pageId: string;
  condition: string;
}

export function ChoiceView({ block, editor, contentRef }: { block: { id: string; props: ChoiceProps }; editor: AnyEditor; contentRef: ContentRef }) {
  const { pageId, publicToken } = useContext(DocPageContext);
  const editable = editor.isEditable;
  const { pageById } = useApp();
  const ctx = useScenarioContext(pageId, !publicToken);
  const targetId = block.props.pageId;
  const condition = block.props.condition.trim();
  const fromCtx = targetId ? ctx.data?.scenes.find((s) => s.id === targetId) : undefined;
  const fromApp = targetId ? pageById(targetId) : undefined;
  const known = fromCtx ?? (fromApp ? { id: fromApp.id, title: fromApp.title, icon: fromApp.icon } : undefined);
  const looked = usePageTitle(targetId, !known && !publicToken && (ctx.isFetched || ctx.isError));
  const target = known ?? looked.data ?? undefined;
  const missing = !!targetId && !target && (looked.isFetched || ctx.isError);
  const metaRef = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState<null | "target" | "condition">(null);

  useEffect(() => (editable ? subscribePicker("target", block.id, () => setPicker("target")) : undefined), [editable, block.id]);
  const close = useCallback(() => setPicker(null), []);
  const done = useCallback(
    (back: boolean) => {
      setPicker(null);
      if (back) refocus(editor, block.id);
    },
    [editor, block.id],
  );

  const label = target ? pageTitle(target) : missing ? t("見つからないページ") : t("分岐先");
  const chipBody = (
    <>
      <ArrowRight size={12} className="shrink-0" />
      {target?.icon && <span className="shrink-0">{target.icon}</span>}
      <span>{label}</span>
    </>
  );

  return (
    <div className="kumo-choice">
      <span className="kumo-choice-icon" contentEditable={false}>
        <GitBranch size={14} />
      </span>
      <div className="kumo-choice-text" ref={contentRef} />
      <div className="kumo-choice-meta" contentEditable={false} ref={metaRef}>
        {condition ? (
          editable ? (
            <button type="button" className="kumo-chip kumo-chip-cond" title={t("条件を編集")} onMouseDown={(e) => e.preventDefault()} onClick={() => setPicker("condition")}>
              <span>{t("条件: {0}", condition)}</span>
            </button>
          ) : (
            <span className="kumo-chip kumo-chip-cond" title={t("条件: {0}", condition)}>
              <span>{t("条件: {0}", condition)}</span>
            </span>
          )
        ) : (
          editable && (
            <button type="button" className="kumo-chip kumo-chip-ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => setPicker("condition")}>
              <Plus size={11} />
              <span>{t("条件")}</span>
            </button>
          )
        )}
        {targetId ? (
          <span className="inline-flex items-center gap-0.5 min-w-0">
            {publicToken || missing ? (
              <span className="kumo-chip kumo-chip-target">{chipBody}</span>
            ) : (
              <Link to={`/p/${targetId}`} className="kumo-chip kumo-chip-target no-underline" title={t("分岐先のシーンを開く")} onMouseDown={(e) => e.preventDefault()}>
                {chipBody}
              </Link>
            )}
            {editable && (
              <button
                type="button"
                className="kumo-chip kumo-chip-cond !px-1"
                title={t("分岐先を変更（Tab）")}
                aria-label={t("分岐先を変更")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPicker("target")}
              >
                <ChevronDown size={12} />
              </button>
            )}
          </span>
        ) : editable ? (
          <button type="button" className="kumo-chip kumo-chip-empty" title={t("分岐先のシーンを選ぶ（Tab）")} onMouseDown={(e) => e.preventDefault()} onClick={() => setPicker("target")}>
            <ArrowRight size={12} />
            <span>{t("分岐先を選択")}</span>
          </button>
        ) : (
          <span className="kumo-chip kumo-chip-empty">
            <span>{t("分岐先なし")}</span>
          </span>
        )}
      </div>
      {picker && editable && (
        <Popover anchor={metaRef.current} open onClose={close} placement="bottom-end">
          {picker === "condition" ? (
            <ConditionEditor editor={editor} block={block} onDone={done} />
          ) : (
            <TargetPicker editor={editor} block={block} ctx={ctx.data} onDone={done} />
          )}
        </Popover>
      )}
    </div>
  );
}

function ConditionEditor({ editor, block, onDone }: { editor: AnyEditor; block: { id: string; props: ChoiceProps }; onDone: (refocus: boolean) => void }) {
  const [v, setV] = useState(block.props.condition);
  const save = () => {
    if (v.trim() !== block.props.condition) editor.updateBlock(block.id, { props: { condition: v.trim() } });
    onDone(true);
  };
  return (
    <div className="w-[280px] p-2 text-sm space-y-1.5">
      <div className="text-[11px] text-faint">{t("この選択肢を表示する条件（任意・自由記述）")}</div>
      <input
        autoFocus
        className="input py-1"
        placeholder={t("例: 好感度 >= 3 / flag_met_alice")}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (composing(e)) {
            if (e.key === "Escape") e.stopPropagation();
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onDone(true);
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        {block.props.condition && (
          <button
            type="button"
            className="btn text-[12px] py-0.5"
            onClick={() => {
              editor.updateBlock(block.id, { props: { condition: "" } });
              onDone(true);
            }}
          >
            {t("条件を外す")}
          </button>
        )}
        <button type="button" className="btn btn-primary text-[12px] py-0.5" onClick={save}>
          {t("保存")}
        </button>
      </div>
    </div>
  );
}

interface TargetOption {
  id: string;
  title: string;
  icon: string | null;
  group: string;
  create?: boolean;
}

function TargetPicker({ editor, block, ctx, onDone }: { editor: AnyEditor; block: { id: string; props: ChoiceProps }; ctx: ScenarioContext | undefined; onDone: (refocus: boolean) => void }) {
  const { pageId, canEdit } = useContext(DocPageContext);
  const { pages } = useApp();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const debounced = useDebounced(q.trim(), 250);
  const search = useQuery({ queryKey: ["search", debounced], queryFn: () => Api.search(debounced), enabled: debounced.length >= 2, staleTime: 15_000 });

  const options = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const match = (s: string) => !ql || s.toLowerCase().includes(ql);
    const out: TargetOption[] = [];
    const seen = new Set<string>([pageId]);
    const push = (o: TargetOption) => {
      if (seen.has(o.id)) return;
      seen.add(o.id);
      out.push(o);
    };
    const sceneGroup = ctx?.databaseTitle?.trim() ? t("{0} のシーン", ctx.databaseTitle.trim()) : t("同じデータベースのシーン");
    let n = 0;
    for (const s of ctx?.scenes ?? []) {
      if (!match(pageTitle(s))) continue;
      if (n++ >= (ql ? 50 : 30)) break;
      push({ id: s.id, title: pageTitle(s), icon: s.icon, group: sceneGroup });
    }
    n = 0;
    for (const p of pages) {
      if (p.type !== "doc" || p.isTemplate || !match(pageTitle(p))) continue;
      if (n++ >= (ql ? 12 : 6)) break;
      push({ id: p.id, title: pageTitle(p), icon: p.icon, group: t("ページ::複数") });
    }
    for (const r of search.data ?? []) if (r.type === "doc") push({ id: r.id, title: pageTitle(r), icon: r.icon, group: t("検索結果") });
    if (canEdit && ctx?.databaseId && q.trim() && !out.some((o) => o.title === q.trim()))
      out.push({ id: "__create__", title: q.trim(), icon: null, group: "", create: true });
    return out;
  }, [q, ctx, pages, search.data, pageId, canEdit]);
  const nav = useListNav(options.length);

  const choose = async (o: TargetOption) => {
    if (busy) return;
    let id = o.id;
    if (o.create && ctx?.databaseId) {
      setBusy(true);
      try {
        const p = await Api.createPage({ databaseId: ctx.databaseId, title: o.title });
        id = p.id;
        void qc.invalidateQueries({ queryKey: scenarioContextKey(pageId) });
        void qc.invalidateQueries({ queryKey: ["database", ctx.databaseId] });
      } catch (e) {
        toast((e as Error).message, "error");
        setBusy(false);
        return;
      }
    }
    editor.updateBlock(block.id, { props: { pageId: id } });
    onDone(true);
  };

  let lastGroup = "";
  return (
    <div className="w-[320px] text-sm" role="dialog" aria-label={t("分岐先を選ぶ")}>
      <div className="p-2 border-b border-c">
        <div className="relative">
          <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
          <input
            autoFocus
            className="input pl-7 py-1"
            placeholder={ctx?.databaseId ? t("シーンを検索・新しいシーン名") : t("ページを検索")}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              nav.setActive(0);
            }}
            onKeyDown={(e) => {
              if (composing(e)) {
                if (e.key === "Escape") e.stopPropagation();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onDone(true);
                return;
              }
              nav.onKey(e, (i) => void choose(options[i]));
            }}
          />
        </div>
      </div>
      <div className="max-h-[300px] overflow-auto scrollbar-thin p-1" role="listbox">
        {options.length === 0 && <div className="px-2 py-3 text-[13px] text-faint">{search.isFetching ? t("検索中…") : t("見つかりません")}</div>}
        {options.map((o, i) => {
          const header = o.group && o.group !== lastGroup ? o.group : null;
          if (o.group) lastGroup = o.group;
          return (
            <div key={o.id + o.group}>
              {header && <div className="px-2 pt-2 pb-0.5 text-[11px] text-faint">{header}</div>}
              <button
                type="button"
                role="option"
                aria-selected={i === nav.active}
                data-active={i === nav.active}
                disabled={busy}
                className="menu-item"
                onMouseEnter={() => nav.setActive(i)}
                onClick={() => void choose(o)}
              >
                {o.create ? <Plus size={14} className="shrink-0 text-faint" /> : <span className="w-4 shrink-0 text-center">{o.icon ?? "📄"}</span>}
                <span className="flex-1 truncate">{o.create ? t("新しいシーン「{0}」を作成", o.title) : o.title}</span>
                {o.id === block.props.pageId && <span className="text-[11px] text-faint">{t("現在")}</span>}
              </button>
            </div>
          );
        })}
      </div>
      {block.props.pageId && (
        <div className="border-t border-c p-1">
          <button
            type="button"
            className="menu-item text-soft"
            onClick={() => {
              editor.updateBlock(block.id, { props: { pageId: "" } });
              onDone(true);
            }}
          >
            <X size={14} className="shrink-0" /> {t("分岐先を外す")}
          </button>
        </div>
      )}
    </div>
  );
}

/** 書き出し・コピー用（話者：セリフ）。括弧は台本の書式なので訳さない */
export function DialogueExternal({ block, contentRef }: { block: { props: DialogueProps }; contentRef: ContentRef }) {
  const { speaker, expression } = block.props;
  return (
    <p>
      {speaker && <strong>{speaker}</strong>}
      {expression && `（${expression}）` /* i18n-ignore（台本の書式） */}
      {speaker ? "「" : "" /* i18n-ignore（台本の書式） */}
      <span ref={contentRef} />
      {speaker ? "」" : "" /* i18n-ignore（台本の書式） */}
    </p>
  );
}
export function DirectionExternal({ contentRef }: { contentRef: ContentRef }) {
  return (
    <p>
      <em>
        {/* i18n-ignore（台本の書式） */}
        （<span ref={contentRef} />）
      </em>
    </p>
  );
}
export function ChoiceExternal({ block, contentRef }: { block: { props: ChoiceProps }; contentRef: ContentRef }) {
  return (
    <p>
      {"▶ "}
      <span ref={contentRef} />
      {block.props.pageId && (
        <>
          {" → "}
          <a href={appPath(`/p/${block.props.pageId}`)}>{t("分岐先")}</a>
        </>
      )}
      {block.props.condition && t("（条件: {0}）", block.props.condition)}
    </p>
  );
}

