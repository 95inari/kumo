import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Gamepad2 } from "lucide-react";
import { Api } from "../lib/api";
import { Modal, toast } from "./ui";

const todayJst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

const INCLUDES = [
  ["🏁", "マイルストーン", "プロト〜リリースをタイムラインで"],
  ["✅", "タスク", "職種別のガントチャート・ボード・自分のタスク"],
  ["🏃", "スプリント", "2週間ごとの計画"],
  ["🐞", "バグ", "重要度・再現手順つきの管理ボード"],
  ["🎨", "アセット", "制作状況と Google ドライブのリンク"],
  ["👤", "キャラクター", "立ち絵ギャラリー"],
  ["🎬", "シナリオ", "シーン管理と分岐フロー・台本"],
  ["📘", "GDD", "ゲームデザインドキュメントのひな形"],
  ["💡", "アイデアボード", "機能の仕組みをノードで整理"],
] as const;

/** ゲーム開発プロジェクトをワンクリックで作るダイアログ */
export function GameProjectDialog({ open, onClose, parentId }: { open: boolean; onClose: () => void; parentId?: string | null }) {
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(todayJst());
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const create = async () => {
    setBusy(true);
    try {
      const r = await Api.createGameProject({ title: title.trim() || undefined, startDate: start, parentId: parentId ?? null });
      await qc.invalidateQueries({ queryKey: ["pages"] });
      onClose();
      setTitle("");
      navigate(`/p/${r.id}`);
      toast("ゲーム開発プロジェクトを作成しました");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={<span className="flex items-center gap-2"><Gamepad2 size={18} /> ゲーム開発プロジェクトを作成</span>} width={560}>
      <div className="p-4 space-y-4 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
          <label className="block">
            <span className="text-xs text-soft">プロジェクト名</span>
            <input className="input mt-1" autoFocus placeholder="例：放課後ハンドバトル" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && !busy && create()} />
          </label>
          <label className="block">
            <span className="text-xs text-soft">開始日</span>
            <input className="input mt-1" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
        </div>
        <div>
          <div className="text-xs text-soft mb-2">次のページがまとめて作られます（サンプル入り・あとから自由に編集できます）</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {INCLUDES.map(([icon, name, desc]) => (
              <div key={name} className="flex gap-2 rounded-md bg-soft px-2.5 py-1.5">
                <span>{icon}</span>
                <span className="min-w-0">
                  <span className="font-medium">{name}</span>
                  <span className="block text-xs text-faint truncate">{desc}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={create}>
            {busy ? "作成中…" : "作成する"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
