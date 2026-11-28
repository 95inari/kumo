/**
 * ゲーム仕様図のノード種別（定義はサーバーと共有）。
 * ノードは Excalidraw の図形（四角・ひし形・楕円）＋中のラベルで、種別は customData.kumoKind に入れる。
 */
export { NODE_KINDS, NODE_KIND_BY_ID, PALETTE_ORDER, isNodeKindId, type NodeKind, type NodeKindId } from "../../../shared/board";
