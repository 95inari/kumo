import { useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Paperclip, SendHorizontal, X } from "lucide-react";
import { CHAT_MAX_BODY, CHAT_MAX_FILES, type ChatFile } from "../../shared/chat";
import { uploadFile } from "../lib/api";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";
import { Avatar, Spinner, toast } from "../components/ui";
import { encodeMentions } from "./body";

/**
 * メッセージの入力欄。Enter で送信（Shift+Enter・変換中は改行）、@ でメンションの候補、ファイルの添付・貼り付け。
 * initial / picked: 編集のときの文章と、その中のメンション（名前 → ID）
 */
export function Composer({
  placeholder,
  onSend,
  disabled,
  initial = "",
  picked: initialPicked,
  onCancel,
  autoFocus,
  compact,
}: {
  placeholder: string;
  onSend: (body: string, files: ChatFile[]) => void;
  disabled?: boolean;
  initial?: string;
  picked?: Map<string, string>;
  onCancel?: () => void;
  autoFocus?: boolean;
  compact?: boolean;
}) {
  const { users } = useApp();
  const [text, setText] = useState(initial);
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const picked = useRef(initialPicked ?? new Map<string, string>());
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 高さを文章に合わせる（最大 10 行ほど）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  const candidates = mention
    ? users
        .filter((u) => !mention.query || u.name.toLowerCase().includes(mention.query.toLowerCase()) || u.email.toLowerCase().startsWith(mention.query.toLowerCase()))
        .slice(0, 6)
    : [];

  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    setMention(m ? { start: caret - m[2].length - 1, query: m[2] } : null);
    setActive(0);
  };

  const pick = (u: { id: string; name: string }) => {
    if (!mention || !ref.current) return;
    const caret = ref.current.selectionStart;
    const next = `${text.slice(0, mention.start)}@${u.name} ${text.slice(caret)}`;
    picked.current.set(u.name, u.id);
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      const pos = mention.start + u.name.length + 2;
      ref.current?.setSelectionRange(pos, pos);
      ref.current?.focus();
    });
  };

  const addFiles = async (list: FileList | File[]) => {
    const arr = [...list].slice(0, CHAT_MAX_FILES - files.length);
    for (const f of arr) {
      setUploading((n) => n + 1);
      try {
        const r = await uploadFile(f);
        setFiles((fs) => [...fs, { url: r.url, name: r.name, size: r.size, type: r.type }]);
      } catch (e) {
        toast((e as Error).message, "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const submit = () => {
    const body = encodeMentions(text.trim(), picked.current);
    if ((!body && !files.length) || uploading) return;
    if (body.length > CHAT_MAX_BODY) return toast(t("メッセージが長すぎます（{0} 字まで）", CHAT_MAX_BODY), "error");
    onSend(body, files);
    setText("");
    setFiles([]);
    setMention(null);
  };

  return (
    <div className={clsx("relative rounded-lg border border-c bg-[var(--bg)] focus-within:border-[var(--accent)]", disabled && "opacity-60")}>
      {mention && candidates.length > 0 && (
        <div className="absolute bottom-full left-2 mb-1 popover p-1 w-64 z-20">
          {candidates.map((u, i) => (
            <button
              key={u.id}
              className={clsx("menu-item", i === active && "active-bg")}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(u);
              }}
            >
              <Avatar user={u} size={20} />
              <span className="truncate">{u.name}</span>
              <span className="text-xs text-faint truncate">{u.email}</span>
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-2 pt-2">
          {files.map((f) => (
            <span key={f.url} className="inline-flex items-center gap-1 rounded border border-c px-2 py-0.5 text-xs max-w-[220px]">
              <span className="truncate">{f.name}</span>
              <button className="text-faint hover:text-red-500" onClick={() => setFiles((fs) => fs.filter((x) => x.url !== f.url))} aria-label={t("外す")}>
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
        className={clsx("block w-full resize-none bg-transparent outline-none px-3 text-[14px] leading-relaxed", compact ? "py-1.5" : "py-2.5")}
        onChange={(e) => {
          setText(e.target.value);
          updateMention(e.target.value, e.target.selectionStart);
        }}
        onPaste={(e) => {
          const fs = [...e.clipboardData.files];
          if (fs.length) {
            e.preventDefault();
            void addFiles(fs);
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (mention && candidates.length) {
            if (e.key === "ArrowDown") return (e.preventDefault(), setActive((a) => (a + 1) % candidates.length));
            if (e.key === "ArrowUp") return (e.preventDefault(), setActive((a) => (a - 1 + candidates.length) % candidates.length));
            if (e.key === "Enter" || e.key === "Tab") return (e.preventDefault(), pick(candidates[active]));
            if (e.key === "Escape") return (e.preventDefault(), setMention(null));
          }
          if (e.key === "Escape" && onCancel) return (e.preventDefault(), onCancel());
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center gap-1 px-2 pb-1.5">
        {!initialPicked && (
          <>
            <button className="btn btn-ghost p-1 text-faint" title={t("ファイルを添付")} onClick={() => fileRef.current?.click()} disabled={disabled}>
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
        {uploading > 0 && <Spinner className="h-3.5 w-3.5" />}
        <span className="flex-1" />
        {onCancel && (
          <button className="btn text-xs" onClick={onCancel}>
            {t("キャンセル")}
          </button>
        )}
        <button className="btn btn-primary p-1.5" title={t("送信（Enter）")} onClick={submit} disabled={disabled || uploading > 0 || (!text.trim() && !files.length)}>
          <SendHorizontal size={15} />
        </button>
      </div>
    </div>
  );
}
