import { createContext } from "react";

/** エディタ内のカスタムブロックが参照する「今開いているページ」（循環 import を避けるため独立したモジュール） */
export const DocPageContext = createContext<{ pageId: string; canEdit: boolean; publicToken?: string }>({ pageId: "", canEdit: false });
