import { useEffect, useState } from "react";
import type { CaptureSource } from "../../shared/capture";
import { CaptureDialog } from "./CaptureDialog";

/**
 * どの画面からでも「データベースに入れる」ダイアログを開く。
 * Layout に <CaptureHost /> を 1 つ置き、openCapture(文章, 出どころ) で開く。
 */
type Request = { text: string; source: CaptureSource; key: number };
let open: (r: Omit<Request, "key">) => void = () => {};

export function openCapture(text: string, source: CaptureSource) {
  open({ text, source });
}

export function CaptureHost() {
  const [req, setReq] = useState<Request | null>(null);
  useEffect(() => {
    let n = 0;
    open = (r) => setReq({ ...r, key: ++n });
    return () => {
      open = () => {};
    };
  }, []);
  if (!req) return null;
  return <CaptureDialog key={req.key} text={req.text} source={req.source} onClose={() => setReq(null)} />;
}
