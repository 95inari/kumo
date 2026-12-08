import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { AtSign, Bold, Code, Hash, Italic, Link2, List, ListOrdered, Paperclip, SendHorizontal, Smile, SquareCode, Strikethrough, TextQuote, Type, X } from "lucide-react";
import { CHAT_MAX_BODY, CHAT_MAX_FILES, type ChatFile } from "../../shared/chat";
import { uploadFile } from "../lib/api";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";
import { Avatar, EmojiPicker, Popover, Spinner, toast } from "../components/ui";
import { encodeMentions } from "./body";

const DRAFT_PREFIX = "kumo.chat.draft.";
const TYPING_EVERY = 3000;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl+";

/**
 * メッセージの入力欄。Shift+Enter（または ⌘/Ctrl+Enter）で送信し、Enter は改行（変換中の Enter は変換の確定）。
 * 書式のボタン（太字・斜体・取り消し線・コード・リンク・箇条書き・引用）、絵文字、@ でメンション、# でチャンネル、ファイルの添付・貼り付け。
 * 空のときに ↑ で、自分の最後のメッセージを編集する（onEditLast）。
 * initial / picked / pickedChannels: 編集のときの文章と、その中のメンション・チャンネル（名前 → ID）
 * draftKey: 書きかけを覚えておく（チャンネルごと）
 */
export function Composer({
  placeholder,
  onSend,
  disabled,
  initial = "",
  picked: initialPicked,
  pickedChannels: initialChannels,
  onCancel,
  autoFocus,
  compact,
  onTyping,
  onEditLast,
  draftKey,
  channels = [],
  channelId,
}: {
  placeholder: string;
  onSend: (body: string, files: ChatFile[]) => void;
  disabled?: boolean;
  initial?: string;
  picked?: Map<string, string>;
  pickedChannels?: Map<string, string>;
  onCancel?: () => void;
  autoFocus?: boolean;
  compact?: boolean;
  onTyping?: () => void;
  onEditLast?: () => boolean;
  draftKey?: string;
  /** # で選べるチャンネル */
  channels?: { id: string; name: string }[];
  /** 添付をこのチャンネルに結びつける（見られる人にだけ配信される） */
  channelId?: string;
}) {
  const { users } = useApp();
  const editing = !!initialPicked;
  const [text, setText] = useState(() => (draftKey ? (localStorage.getItem(DRAFT_PREFIX + draftKey) ?? initial) : initial));
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const [suggest, setSuggest] = useState<{ kind: "@" | "#"; start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [showTools, setShowTools] = useState(!compact);
  const [emojiAnchor, setEmojiAnchor] = useState<HTMLElement | null>(null);
  const picked = useRef(initialPicked ?? new Map<string, string>());
  const pickedChannels = useRef(initialChannels ?? new Map<string, string>());
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileSlots = useRef(0);
  const dragDepth = useRef(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const lastTyping = useRef(0);

  // 高さを文章に合わせる（最大 10 行ほど）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  // 書きかけを覚えておく
  useEffect(() => {
    if (!draftKey) return;
    const timer = setTimeout(() => {
      try {
        if (text.trim()) localStorage.setItem(DRAFT_PREFIX + draftKey, text);
        else localStorage.removeItem(DRAFT_PREFIX + draftKey);
      } catch {
        /* いっぱいなら覚えない */
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [text, draftKey]);

  // 編集を始めたら、文章の最後にカーソルを置く
  useEffect(() => {
    if (!autoFocus || !ref.current) return;
    const el = ref.current;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  const q = suggest?.query.toLowerCase() ?? "";
  const userCandidates =
    suggest?.kind === "@" ? users.filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().startsWith(q)).slice(0, 6) : [];
  const channelCandidates = suggest?.kind === "#" ? channels.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 6) : [];
  const candidateCount = suggest?.kind === "@" ? userCandidates.length : channelCandidates.length;

  const updateSuggest = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = /(^|\s)([@#])([^\s@#]{0,30})$/.exec(before);
    setSuggest(m ? { kind: m[2] as "@" | "#", start: caret - m[3].length - 1, query: m[3] } : null);
    setActive(0);
  };

  /** 文章を置き換え、カーソル（選択）を決める */
  const replace = (next: string, selStart: number, selEnd = selStart) => {
    setText(next);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(selStart, selEnd);
    });
  };

  const pickSuggestion = (i: number) => {
    if (!suggest || !ref.current) return;
    const caret = ref.current.selectionStart;
    let name: string;
    if (suggest.kind === "@") {
      const u = userCandidates[i];
      if (!u) return;
      name = u.name;
      picked.current.set(u.name, u.id);
    } else {
      const c = channelCandidates[i];
      if (!c) return;
      name = c.name;
      pickedChannels.current.set(c.name, c.id);
    }
    const insert = `${suggest.kind}${name} `;
    setSuggest(null);
    replace(text.slice(0, suggest.start) + insert + text.slice(caret), suggest.start + insert.length);
  };

  /** 選んでいる文字を記号で囲む（選んでいなければ記号の間にカーソル） */
  const wrap = (before: string, after = before) => {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const sel = text.slice(s, e);
    replace(text.slice(0, s) + before + sel + after + text.slice(e), s + before.length, s + before.length + sel.length);
  };

  /** 選んでいる行の頭に記号を付ける（箇条書き・引用など） */
  const prefixLines = (prefix: (i: number) => string) => {
    const el = ref.current;
    if (!el) return;
    const s = text.lastIndexOf("\n", el.selectionStart - 1) + 1;
    const nl = text.indexOf("\n", el.selectionEnd);
    const e = nl === -1 ? text.length : nl;
    const lines = text.slice(s, e).split("\n").map((l, i) => prefix(i) + l);
    const block = lines.join("\n");
    replace(text.slice(0, s) + block + text.slice(e), s + block.length);
  };

  const insertAtCaret = (str: string) => {
    const el = ref.current;
    const s = el?.selectionStart ?? text.length;
    const e = el?.selectionEnd ?? text.length;
    const next = text.slice(0, s) + str + text.slice(e);
    replace(next, s + str.length);
    if (/[@#]$/.test(str)) updateSuggest(next, s + str.length);
  };

  const mentionButton = () => {
    const before = text.slice(0, ref.current?.selectionStart ?? text.length);
    insertAtCaret(before && !/\s$/.test(before) ? " @" : "@");
  };

  const codeOrBlock = () => {
    const el = ref.current;
    if (!el) return;
    if (text.slice(el.selectionStart, el.selectionEnd).includes("\n")) wrap("```\n", "\n```");
    else wrap("`");
  };

  const link = () => {
    const el = ref.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e } = el;
    const sel = text.slice(s, e) || t("リンク");
    const insert = `[${sel}](https://)`;
    // URL の部分を選んでおく
    replace(text.slice(0, s) + insert + text.slice(e), s + sel.length + 3, s + insert.length - 1);
  };

  const addFiles = async (list: FileList | File[]) => {
    if (disabled || editing) return;
    const arr = [...list].slice(0, CHAT_MAX_FILES - fileSlots.current);
    fileSlots.current += arr.length;
    setUploading((n) => n + arr.length);
    for (const f of arr) {
      try {
        const r = await uploadFile(f, { channel: channelId });
        setFiles((fs) => [...fs, { url: r.url, name: r.name, size: r.size, type: r.type }]);
      } catch (e) {
        fileSlots.current -= 1;
        toast((e as Error).message, "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const submit = () => {
    const body = encodeMentions(text.trim(), picked.current, pickedChannels.current);
    if (disabled || (!body && !files.length) || uploading) return;
    if (body.length > CHAT_MAX_BODY) return toast(t("メッセージが長すぎます（{0} 字まで）", CHAT_MAX_BODY), "error");
    onSend(body, files);
    fileSlots.current = 0;
    setText("");
    setFiles([]);
    setSuggest(null);
    lastTyping.current = 0;
    if (draftKey) localStorage.removeItem(DRAFT_PREFIX + draftKey);
  };

  const tools: { icon: ReactNode; label: string; run: () => void }[] = [
    { icon: <Bold size={15} />, label: t("太字（{0}B）", mod), run: () => wrap("**") },
    { icon: <Italic size={15} />, label: t("斜体（{0}I）", mod), run: () => wrap("_") },
    { icon: <Strikethrough size={15} />, label: t("取り消し線（{0}Shift+X）", mod), run: () => wrap("~") },
    { icon: <Link2 size={15} />, label: t("リンク"), run: link },
    { icon: <ListOrdered size={15} />, label: t("番号付きリスト"), run: () => prefixLines((i) => `${i + 1}. `) },
    { icon: <List size={15} />, label: t("箇条書き"), run: () => prefixLines(() => "- ") },
    { icon: <TextQuote size={15} />, label: t("引用"), run: () => prefixLines(() => "> ") },
    { icon: <Code size={15} />, label: t("コード"), run: codeOrBlock },
    { icon: <SquareCode size={15} />, label: t("コードブロック"), run: () => wrap("```\n", "\n```") },
  ];

  return (
    <div
      className={clsx("relative rounded-lg border border-c bg-[var(--bg)] focus-within:border-[color-mix(in_srgb,var(--fg)_35%,transparent)] focus-within:shadow-sm", disabled && "opacity-60")}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current += 1;
        if (!disabled && !editing) setDraggingFiles(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = disabled || editing ? "none" : "copy";
      }}
      onDragLeave={() => {
        if (!dragDepth.current) return;
        dragDepth.current -= 1;
        if (!dragDepth.current) setDraggingFiles(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDraggingFiles(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      {draggingFiles && !disabled && !editing && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[var(--accent)] bg-[var(--bg)] px-3 text-center text-sm font-medium">
          <Paperclip size={16} aria-hidden /> {t("ここにファイルをドロップして添付")}
        </div>
      )}
      {suggest && candidateCount > 0 && (
        <div className="absolute bottom-full left-2 mb-1 popover p-1 w-72 z-20">
          <div className="px-2 py-1 text-[11px] text-faint">{suggest.kind === "@" ? t("メンバー") : t("チャンネル::複数")}</div>
          {suggest.kind === "@"
            ? userCandidates.map((u, i) => (
                <button
                  key={u.id}
                  className={clsx("menu-item", i === active && "active-bg")}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickSuggestion(i);
                  }}
                >
                  <Avatar user={u} size={20} />
                  <span className="truncate">{u.name}</span>
                  <span className="text-xs text-faint truncate">{u.email}</span>
                </button>
              ))
            : channelCandidates.map((c, i) => (
                <button
                  key={c.id}
                  className={clsx("menu-item", i === active && "active-bg")}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickSuggestion(i);
                  }}
                >
                  <Hash size={15} className="text-faint" />
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
        </div>
      )}
      {showTools && (
        <div className="flex items-center gap-0.5 px-1.5 pt-1.5 text-faint overflow-x-auto scrollbar-thin">
          {tools.map((tool, i) => (
            <button
              key={i}
              type="button"
              className="p-1 rounded hover-bg hover:text-[var(--fg)] shrink-0"
              title={tool.label}
              aria-label={tool.label}
              disabled={disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={tool.run}
            >
              {tool.icon}
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-2 pt-2">
          {files.map((f) => (
            <span key={f.url} className="inline-flex items-center gap-1 rounded border border-c px-2 py-0.5 text-xs max-w-[220px]">
              <span className="truncate">{f.name}</span>
              <button
                className="text-faint hover:text-red-500"
                onClick={() => {
                  fileSlots.current -= 1;
                  setFiles((fs) => fs.filter((x) => x.url !== f.url));
                }}
                aria-label={t("外す")}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        rows={1}
        autoFocus={autoFocus}
        disabled={disabled}
        value={text}
        placeholder={placeholder}
        aria-label={placeholder || t("メッセージ")}
        className={clsx("block w-full resize-none bg-transparent outline-none px-3 text-[14px] leading-relaxed", compact ? "py-1.5" : "py-2")}
        onChange={(e) => {
          setText(e.target.value);
          updateSuggest(e.target.value, e.target.selectionStart);
          if (onTyping && e.target.value.trim() && Date.now() - lastTyping.current > TYPING_EVERY) {
            lastTyping.current = Date.now();
            onTyping();
          }
        }}
        onPaste={(e) => {
          const fs = [...e.clipboardData.files];
          if (fs.length && !editing) {
            e.preventDefault();
            void addFiles(fs);
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (suggest && candidateCount) {
            if (e.key === "ArrowDown") return (e.preventDefault(), setActive((a) => (a + 1) % candidateCount));
            if (e.key === "ArrowUp") return (e.preventDefault(), setActive((a) => (a - 1 + candidateCount) % candidateCount));
            if (e.key === "Enter" || e.key === "Tab") return (e.preventDefault(), pickSuggestion(active));
            if (e.key === "Escape") return (e.preventDefault(), setSuggest(null));
          }
          const cmd = e.metaKey || e.ctrlKey;
          if (cmd && !e.shiftKey && e.key.toLowerCase() === "b") return (e.preventDefault(), wrap("**"));
          if (cmd && !e.shiftKey && e.key.toLowerCase() === "i") return (e.preventDefault(), wrap("_"));
          if (cmd && e.shiftKey && e.key.toLowerCase() === "x") return (e.preventDefault(), wrap("~"));
          if (e.key === "Escape" && onCancel) return (e.preventDefault(), onCancel());
          if (e.key === "ArrowUp" && !text && !files.length && onEditLast) {
            if (onEditLast()) e.preventDefault();
            return;
          }
          // Shift+Enter（⌘/Ctrl+Enter も）で送る。Enter だけなら改行
          if (e.key === "Enter" && (e.shiftKey || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center gap-0.5 px-1.5 pb-1.5 text-faint">
        {!editing && (
          <>
            <button className="p-1 rounded hover-bg hover:text-[var(--fg)]" title={t("ファイルを添付")} aria-label={t("ファイルを添付")} onClick={() => fileRef.current?.click()} disabled={disabled}>
              <Paperclip size={15} />
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) void addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </>
        )}
        <button
          className={clsx("p-1 rounded hover-bg hover:text-[var(--fg)]", showTools && "text-[var(--fg)]")}
          title={showTools ? t("書式を隠す") : t("書式を表示")}
          aria-label={showTools ? t("書式を隠す") : t("書式を表示")}
          aria-pressed={showTools}
          onClick={() => setShowTools((v) => !v)}
        >
          <Type size={15} />
        </button>
        <button className="p-1 rounded hover-bg hover:text-[var(--fg)]" title={t("絵文字")} aria-label={t("絵文字")} onClick={(e) => setEmojiAnchor(e.currentTarget)} disabled={disabled}>
          <Smile size={15} />
        </button>
        <button className="p-1 rounded hover-bg hover:text-[var(--fg)]" title={t("メンション")} aria-label={t("メンション")} onClick={mentionButton} disabled={disabled}>
          <AtSign size={15} />
        </button>
        {uploading > 0 && <Spinner className="h-3.5 w-3.5 ml-1" />}
        <span className="flex-1" />
        {onCancel && (
          <button className="btn text-xs" onClick={onCancel}>
            {t("キャンセル")}
          </button>
        )}
        {editing ? (
          <button className="btn btn-primary text-xs" onClick={submit} disabled={disabled || uploading > 0}>
            {t("保存")}
          </button>
        ) : (
          <button
            className={clsx("p-1.5 rounded", text.trim() || files.length ? "bg-[var(--accent)] text-white" : "text-faint")}
            title={t("送信（Shift+Enter）")}
            aria-label={t("送信（Shift+Enter）")}
            onClick={submit}
            disabled={disabled || uploading > 0 || (!text.trim() && !files.length)}
          >
            <SendHorizontal size={15} />
          </button>
        )}
      </div>
      <Popover anchor={emojiAnchor} open={!!emojiAnchor} onClose={() => setEmojiAnchor(null)} placement="top-start">
        <EmojiPicker
          onPick={(emoji) => {
            setEmojiAnchor(null);
            insertAtCaret(emoji);
          }}
        />
      </Popover>
    </div>
  );
}
