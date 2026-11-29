/**
 * 数式エンジン（eval / Function を使わない手書きのトークナイザ・パーサ・評価器）
 *
 * 例: if(prop("ステータス") == "完了", "✅", concat(prop("名前"), " (", format(prop("数値") * 2), ")"))
 */
import { formatDate, m, t, weekdayShort } from "../lib/i18n";

export type FValue = number | string | boolean | Date | null | FValue[];

export class FormulaError extends Error {}

// ---------- トークナイザ ----------
type Tok =
  | { t: "num"; v: number; pos: number }
  | { t: "str"; v: string; pos: number }
  | { t: "id"; v: string; pos: number }
  | { t: "op"; v: string; pos: number }
  | { t: "eof"; pos: number };

const OPS = ["==", "!=", ">=", "<=", "&&", "||", ">", "<", "+", "-", "*", "/", "%", "^", "(", ")", ",", "!", "="];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ t: "num", v: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    // i18n-ignore: 「」も引用符として受け付ける（入力の解釈）
    if (ch === '"' || ch === "'" || ch === "“" || ch === "”" || ch === "「") {
      const close = ch === "“" || ch === "”" ? /[”“]/ : ch === "「" ? /」/ : new RegExp(ch === '"' ? '"' : "'"); // i18n-ignore
      let s = "";
      let j = i + 1;
      for (;;) {
        if (j >= src.length) throw new FormulaError(t("文字列が閉じられていません（{0}文字目）", i + 1));
        const c = src[j];
        if (c === "\\" && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === "n" ? "\n" : n === "t" ? "\t" : n;
          j += 2;
          continue;
        }
        if (close.test(c)) break;
        s += c;
        j++;
      }
      out.push({ t: "str", v: s, pos: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_぀-ヿ一-鿿]/.test(ch)) {
      const m = /^[A-Za-z_぀-ヿ一-鿿][A-Za-z0-9_぀-ヿ一-鿿]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      out.push({ t: "op", v: op === "=" ? "==" : op, pos: i });
      i += op.length;
      continue;
    }
    // 全角記号のゆるい対応（i18n-ignore: 入力の解釈）
    const wide: Record<string, string> = { "（": "(", "）": ")", "，": ",", "、": ",", "＋": "+", "－": "-", "＊": "*", "／": "/", "＝": "==" };
    if (wide[ch]) {
      out.push({ t: "op", v: wide[ch], pos: i });
      i++;
      continue;
    }
    throw new FormulaError(t("不正な文字「{0}」（{1}文字目）", ch, i + 1));
  }
  out.push({ t: "eof", pos: src.length });
  return out;
}

// ---------- パーサ ----------
export type Node =
  | { k: "lit"; v: FValue }
  | { k: "call"; name: string; args: Node[]; pos: number }
  | { k: "bin"; op: string; l: Node; r: Node }
  | { k: "un"; op: string; e: Node };

export function parse(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const isOp = (v: string) => {
    const t = peek();
    return t.t === "op" && t.v === v;
  };
  const isKw = (v: string) => {
    const t = peek();
    return t.t === "id" && t.v.toLowerCase() === v;
  };
  const expect = (v: string) => {
    const tok = next();
    if (tok.t !== "op" || tok.v !== v) throw new FormulaError(t("「{0}」が必要です（{1}文字目）", v, tok.pos + 1));
  };

  const orExpr = (): Node => {
    let l = andExpr();
    while (isOp("||") || isKw("or")) {
      next();
      l = { k: "bin", op: "or", l, r: andExpr() };
    }
    return l;
  };
  const andExpr = (): Node => {
    let l = notExpr();
    while (isOp("&&") || isKw("and")) {
      next();
      l = { k: "bin", op: "and", l, r: notExpr() };
    }
    return l;
  };
  const notExpr = (): Node => {
    if (isOp("!") || (isKw("not") && !(toks[p + 1]?.t === "op" && (toks[p + 1] as { v: string }).v === "("))) {
      next();
      return { k: "un", op: "not", e: notExpr() };
    }
    return cmpExpr();
  };
  const cmpExpr = (): Node => {
    let l = addExpr();
    for (;;) {
      const t = peek();
      if (t.t === "op" && ["==", "!=", ">", ">=", "<", "<="].includes(t.v)) {
        next();
        l = { k: "bin", op: t.v, l, r: addExpr() };
      } else return l;
    }
  };
  const addExpr = (): Node => {
    let l = mulExpr();
    for (;;) {
      const t = peek();
      if (t.t === "op" && (t.v === "+" || t.v === "-")) {
        next();
        l = { k: "bin", op: t.v, l, r: mulExpr() };
      } else return l;
    }
  };
  const mulExpr = (): Node => {
    let l = unary();
    for (;;) {
      const t = peek();
      if (t.t === "op" && (t.v === "*" || t.v === "/" || t.v === "%")) {
        next();
        l = { k: "bin", op: t.v, l, r: unary() };
      } else return l;
    }
  };
  const unary = (): Node => {
    if (isOp("-")) {
      next();
      return { k: "un", op: "-", e: unary() };
    }
    if (isOp("+")) {
      next();
      return unary();
    }
    return power();
  };
  const power = (): Node => {
    const base = primary();
    if (isOp("^")) {
      next();
      return { k: "bin", op: "^", l: base, r: unary() };
    }
    return base;
  };
  const primary = (): Node => {
    const tok = next();
    if (tok.t === "num") return { k: "lit", v: tok.v };
    if (tok.t === "str") return { k: "lit", v: tok.v };
    if (tok.t === "op" && tok.v === "(") {
      const e = orExpr();
      expect(")");
      return e;
    }
    if (tok.t === "id") {
      const lower = tok.v.toLowerCase();
      if (isOp("(")) {
        next();
        const args: Node[] = [];
        if (!isOp(")")) {
          for (;;) {
            args.push(orExpr());
            if (isOp(",")) {
              next();
              continue;
            }
            break;
          }
        }
        expect(")");
        return { k: "call", name: tok.v, args, pos: tok.pos };
      }
      if (lower === "true") return { k: "lit", v: true };
      if (lower === "false") return { k: "lit", v: false };
      if (lower === "pi") return { k: "lit", v: Math.PI };
      if (lower === "e") return { k: "lit", v: Math.E };
      throw new FormulaError(t('不明な名前「{0}」（{1}文字目）。プロパティは prop("名前") で参照します', tok.v, tok.pos + 1));
    }
    if (tok.t === "eof") throw new FormulaError(t("式が途中で終わっています"));
    throw new FormulaError(t("予期しない「{0}」（{1}文字目）", (tok as { v: string }).v, tok.pos + 1));
  };

  const root = orExpr();
  if (peek().t !== "eof") {
    const tok = peek() as { v?: string; pos: number };
    throw new FormulaError(t("予期しない「{0}」（{1}文字目）", tok.v ?? "", tok.pos + 1));
  }
  return root;
}

// ---------- 値ヘルパ ----------
export const isDate = (v: unknown): v is Date => v instanceof Date && !Number.isNaN(v.getTime());

export function isEmptyValue(v: FValue): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0 || v.every(isEmptyValue);
  if (typeof v === "number") return Number.isNaN(v);
  return false;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function formatDateValue(d: Date, fmt = "YYYY/MM/DD"): string {
  return fmt.replace(/YYYY|YY|MM|M|DD|D|HH|H|hh|h|mm|ss|dddd|ddd|A/g, (tok) => {
    switch (tok) {
      case "YYYY":
        return String(d.getFullYear());
      case "YY":
        return pad(d.getFullYear() % 100);
      case "MM":
        return pad(d.getMonth() + 1);
      case "M":
        return String(d.getMonth() + 1);
      case "DD":
        return pad(d.getDate());
      case "D":
        return String(d.getDate());
      case "HH":
        return pad(d.getHours());
      case "H":
        return String(d.getHours());
      case "hh":
        return pad(d.getHours() % 12 || 12);
      case "h":
        return String(d.getHours() % 12 || 12);
      case "mm":
        return pad(d.getMinutes());
      case "ss":
        return pad(d.getSeconds());
      case "dddd":
        return formatDate(d, { weekday: "long" });
      case "ddd":
        return weekdayShort(d.getDay());
      case "A":
        return d.getHours() < 12 ? t("午前") : t("午後");
      default:
        return tok;
    }
  });
}

export function formatNumberPlain(n: number): string {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? "NaN" : n > 0 ? "∞" : "-∞";
  const r = Math.round(n * 1e10) / 1e10;
  return String(r);
}

/** 表示用の文字列化 */
export function valueToString(v: FValue): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return formatNumberPlain(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (isDate(v)) {
    const hasTime = v.getHours() !== 0 || v.getMinutes() !== 0;
    return formatDateValue(v, hasTime ? "YYYY/MM/DD HH:mm" : "YYYY/MM/DD");
  }
  if (Array.isArray(v)) return v.map(valueToString).filter((s) => s !== "").join(", ");
  return String(v);
}

/** fn: エラーの頭に付ける名前（関数名、または m() で印を付けた文言） */
function toNum(v: FValue, fn = m("数値")): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v == null || v === "") return 0;
  if (isDate(v)) return v.getTime();
  if (typeof v === "string") {
    const n = Number(v.replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
    throw new FormulaError(t("{0}: 「{1}」は数値ではありません", t(fn), v));
  }
  if (Array.isArray(v) && v.length === 1) return toNum(v[0], fn);
  throw new FormulaError(t("{0}: 数値が必要です", t(fn)));
}

function toBool(v: FValue): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "string") return v !== "" && v.toLowerCase() !== "false";
  if (isDate(v)) return true;
  return !!v;
}

function toDate(v: FValue, fn: string): Date {
  if (isDate(v)) return v;
  if (typeof v === "number") return new Date(v);
  if (typeof v === "string") {
    const d = parseDateString(v);
    if (d) return d;
  }
  if (Array.isArray(v) && v.length) return toDate(v[0], fn);
  throw new FormulaError(t("{0}: 日付が必要です", t(fn)));
}

/** "YYYY-MM-DD" はローカル日付の0時、それ以外は Date.parse */
export function parseDateString(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

function equals(a: FValue, b: FValue): boolean {
  if (isDate(a) && isDate(b)) return a.getTime() === b.getTime();
  if (Array.isArray(a) || Array.isArray(b)) return valueToString(a) === valueToString(b);
  if (typeof a === "number" && typeof b === "string") return String(a) === b || a === Number(b);
  if (typeof b === "number" && typeof a === "string") return String(b) === a || b === Number(a);
  if (a == null || b == null) return isEmptyValue(a) && isEmptyValue(b);
  return a === b;
}

function compare(a: FValue, b: FValue): number {
  if (isDate(a) || isDate(b)) return toDate(a, m("比較")).getTime() - toDate(b, m("比較")).getTime();
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return toNum(a, m("比較")) - toNum(b, m("比較"));
}

type Unit = "years" | "quarters" | "months" | "weeks" | "days" | "hours" | "minutes" | "seconds";
function normUnit(u: FValue): Unit {
  const s = String(u ?? "").trim().toLowerCase();
  const map: Record<string, Unit> = {
    year: "years",
    years: "years",
    y: "years",
    年: "years",
    quarter: "quarters",
    quarters: "quarters",
    四半期: "quarters",
    month: "months",
    months: "months",
    m: "months",
    月: "months",
    ヶ月: "months",
    か月: "months",
    week: "weeks",
    weeks: "weeks",
    w: "weeks",
    週: "weeks",
    週間: "weeks",
    day: "days",
    days: "days",
    d: "days",
    日: "days",
    hour: "hours",
    hours: "hours",
    h: "hours",
    時間: "hours",
    minute: "minutes",
    minutes: "minutes",
    分: "minutes",
    second: "seconds",
    seconds: "seconds",
    秒: "seconds",
  };
  const r = map[s];
  if (!r) throw new FormulaError(t('不明な単位「{0}」（"days" "weeks" "months" "years" など）', s));
  return r;
}

/** 月末を超えないように月を加算（1/31 + 1ヶ月 = 2/28） */
function addMonths(d: Date, months: number): Date {
  const r = new Date(d.getTime());
  const day = r.getDate();
  r.setDate(1);
  r.setMonth(r.getMonth() + Math.trunc(months));
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(day, last));
  return r;
}

function addToDate(d: Date, n: number, unit: Unit): Date {
  const r = new Date(d.getTime());
  switch (unit) {
    case "years":
      return addMonths(d, n * 12);
    case "quarters":
      return addMonths(d, n * 3);
    case "months":
      return addMonths(d, n);
    case "weeks":
      r.setDate(r.getDate() + n * 7);
      break;
    case "days":
      r.setDate(r.getDate() + n);
      break;
    case "hours":
      r.setTime(r.getTime() + n * 3600e3);
      break;
    case "minutes":
      r.setTime(r.getTime() + n * 60e3);
      break;
    case "seconds":
      r.setTime(r.getTime() + n * 1e3);
      break;
  }
  return r;
}

function dateBetween(a: Date, b: Date, unit: Unit): number {
  const trunc = (x: number) => (x < 0 ? Math.ceil(x) : Math.floor(x));
  if (unit === "years" || unit === "quarters" || unit === "months") {
    let months = (a.getFullYear() - b.getFullYear()) * 12 + (a.getMonth() - b.getMonth());
    // 端数の月は切り捨て
    const aRest = a.getTime() - new Date(a.getFullYear(), a.getMonth(), 1).getTime();
    const bRest = b.getTime() - new Date(b.getFullYear(), b.getMonth(), 1).getTime();
    if (months > 0 && aRest < bRest) months--;
    if (months < 0 && aRest > bRest) months++;
    return unit === "months" ? months : trunc(months / (unit === "years" ? 12 : 3));
  }
  const ms = a.getTime() - b.getTime();
  if (unit === "days") {
    // 夏時間の影響を避けるためカレンダー日で数える
    const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    let days = (ua - ub) / 86400e3;
    const ta = a.getHours() * 3600e3 + a.getMinutes() * 60e3 + a.getSeconds() * 1e3;
    const tb = b.getHours() * 3600e3 + b.getMinutes() * 60e3 + b.getSeconds() * 1e3;
    if (days > 0 && ta < tb) days--;
    if (days < 0 && ta > tb) days++;
    return days;
  }
  const div = { weeks: 7 * 86400e3, hours: 3600e3, minutes: 60e3, seconds: 1e3 }[unit];
  return trunc(ms / div);
}

const flat = (args: FValue[]): FValue[] => args.flatMap((a) => (Array.isArray(a) ? flat(a) : [a]));

// ---------- 関数一覧（エディタのヘルプにも使う） ----------
export interface FunctionDoc {
  name: string;
  signature: string;
  description: string;
  /** 分類の表示名（論理・数値・文字列・日付・リスト・その他） */
  category: string;
}

export const FUNCTION_DOCS: FunctionDoc[] = [
  { name: "prop", signature: t('prop("名前")'), description: t("プロパティの値を取得します"), category: t("その他") },
  { name: "if", signature: t("if(条件, 真のとき, 偽のとき)"), description: t("条件によって値を切り替えます"), category: t("論理") },
  { name: "and", signature: "a and b", description: t("両方が真なら真"), category: t("論理") },
  { name: "or", signature: "a or b", description: t("どちらかが真なら真"), category: t("論理") },
  { name: "not", signature: "not a", description: t("真偽を反転します"), category: t("論理") },
  { name: "empty", signature: t("empty(値)"), description: t("値が空（\"\"・0・false・空リスト）なら真"), category: t("論理") },
  { name: "concat", signature: "concat(a, b, ...)", description: t("文字列を連結します"), category: t("文字列") },
  { name: "length", signature: t("length(値)"), description: t("文字数またはリストの要素数"), category: t("文字列") },
  { name: "contains", signature: t("contains(値, 検索)"), description: t("文字列やリストに含まれていれば真"), category: t("文字列") },
  { name: "replace", signature: t("replace(文字列, 検索, 置換)"), description: t("すべての一致を置き換えます"), category: t("文字列") },
  { name: "lower", signature: t("lower(文字列)"), description: t("小文字にします"), category: t("文字列") },
  { name: "upper", signature: t("upper(文字列)"), description: t("大文字にします"), category: t("文字列") },
  { name: "slice", signature: t("slice(文字列, 開始, 終了?)"), description: t("部分文字列を取り出します"), category: t("文字列") },
  { name: "format", signature: t("format(値)"), description: t("値を文字列に変換します"), category: t("文字列") },
  { name: "toNumber", signature: t("toNumber(値)"), description: t("値を数値に変換します"), category: t("数値") },
  { name: "round", signature: t("round(数値, 桁?)"), description: t("四捨五入します"), category: t("数値") },
  { name: "floor", signature: t("floor(数値)"), description: t("切り捨てます"), category: t("数値") },
  { name: "ceil", signature: t("ceil(数値)"), description: t("切り上げます"), category: t("数値") },
  { name: "abs", signature: t("abs(数値)"), description: t("絶対値"), category: t("数値") },
  { name: "min", signature: "min(a, b, ...)", description: t("最小値"), category: t("数値") },
  { name: "max", signature: "max(a, b, ...)", description: t("最大値"), category: t("数値") },
  { name: "sum", signature: "sum(a, b, ...)", description: t("合計"), category: t("数値") },
  { name: "sqrt", signature: t("sqrt(数値)"), description: t("平方根"), category: t("数値") },
  { name: "now", signature: "now()", description: t("現在の日時"), category: t("日付") },
  { name: "today", signature: "today()", description: t("今日の日付"), category: t("日付") },
  { name: "dateAdd", signature: t('dateAdd(日付, 数, "days")'), description: t('日付に加算（"days" "weeks" "months" "years"）'), category: t("日付") },
  { name: "dateSubtract", signature: t('dateSubtract(日付, 数, "days")'), description: t("日付から減算"), category: t("日付") },
  { name: "dateBetween", signature: t('dateBetween(日付1, 日付2, "days")'), description: t("日付1 − 日付2 の差"), category: t("日付") },
  { name: "formatDate", signature: t('formatDate(日付, "YYYY/MM/DD")'), description: t("日付を書式化（YYYY MM DD HH mm ddd など）"), category: t("日付") },
  { name: "year", signature: t("year(日付)"), description: t("年"), category: t("日付") },
  { name: "month", signature: t("month(日付)"), description: t("月（1〜12）"), category: t("日付") },
  { name: "day", signature: t("day(日付)"), description: t("日（1〜31）"), category: t("日付") },
  { name: "join", signature: t('join(リスト, ", ")'), description: t("リストを区切り文字で連結します"), category: t("リスト") },
];

// ---------- 評価 ----------
export interface EvalContext {
  /** prop("名前") の解決。見つからなければ FormulaError を投げる */
  prop: (name: string) => FValue;
}

const MAX_DEPTH = 2000;

function evalNode(n: Node, ctx: EvalContext, depth: number): FValue {
  if (depth > MAX_DEPTH) throw new FormulaError(t("式が深すぎます"));
  const ev = (x: Node) => evalNode(x, ctx, depth + 1);
  switch (n.k) {
    case "lit":
      return n.v;
    case "un": {
      const v = ev(n.e);
      if (n.op === "not") return !toBool(v);
      return -toNum(v, m("マイナス"));
    }
    case "bin": {
      if (n.op === "and") return toBool(ev(n.l)) && toBool(ev(n.r));
      if (n.op === "or") return toBool(ev(n.l)) || toBool(ev(n.r));
      const a = ev(n.l);
      const b = ev(n.r);
      switch (n.op) {
        case "+":
          if (typeof a === "string" || typeof b === "string" || Array.isArray(a) || Array.isArray(b)) return valueToString(a) + valueToString(b);
          return toNum(a, "+") + toNum(b, "+");
        case "-":
          return toNum(a, "-") - toNum(b, "-");
        case "*":
          return toNum(a, "*") * toNum(b, "*");
        case "/": {
          const d = toNum(b, "/");
          if (d === 0) throw new FormulaError(t("0 で割ることはできません"));
          return toNum(a, "/") / d;
        }
        case "%": {
          const d = toNum(b, "%");
          if (d === 0) throw new FormulaError(t("0 で割ることはできません"));
          return toNum(a, "%") % d;
        }
        case "^":
          return Math.pow(toNum(a, "^"), toNum(b, "^"));
        case "==":
          return equals(a, b);
        case "!=":
          return !equals(a, b);
        case ">":
          return compare(a, b) > 0;
        case ">=":
          return compare(a, b) >= 0;
        case "<":
          return compare(a, b) < 0;
        case "<=":
          return compare(a, b) <= 0;
      }
      throw new FormulaError(t("不明な演算子 {0}", n.op));
    }
    case "call":
      return callFn(n, ctx, depth);
  }
}

function arity(name: string, args: Node[], min: number, max = min) {
  if (args.length < min || args.length > max) {
    const exp = min === max ? t("{0}個", min) : max === Infinity ? t("{0}個以上", min) : t("{0}〜{1}個", min, max);
    throw new FormulaError(t("{0}() の引数は{1}です（{2}個指定）", name, exp, args.length));
  }
}

function callFn(n: Extract<Node, { k: "call" }>, ctx: EvalContext, depth: number): FValue {
  const name = n.name;
  const lname = name.toLowerCase();
  const ev = (x: Node) => evalNode(x, ctx, depth + 1);
  const args = n.args;
  const all = () => args.map(ev);
  switch (lname) {
    case "prop": {
      arity("prop", args, 1);
      const a = args[0];
      if (a.k !== "lit" || typeof a.v !== "string") throw new FormulaError(t('prop() には "プロパティ名" を指定してください'));
      return ctx.prop(a.v);
    }
    case "if": {
      arity("if", args, 3);
      return toBool(ev(args[0])) ? ev(args[1]) : ev(args[2]);
    }
    case "ifs": {
      if (args.length < 3 || args.length % 2 === 0) throw new FormulaError(t("ifs(条件1, 値1, 条件2, 値2, ..., それ以外) の形で指定してください"));
      for (let i = 0; i + 1 < args.length; i += 2) if (toBool(ev(args[i]))) return ev(args[i + 1]);
      return ev(args[args.length - 1]);
    }
    case "and":
      return all().every(toBool);
    case "or":
      return all().some(toBool);
    case "not":
      arity("not", args, 1);
      return !toBool(ev(args[0]));
    case "empty": {
      arity("empty", args, 1);
      const v = ev(args[0]);
      return isEmptyValue(v) || v === 0 || v === false;
    }
    case "concat":
      return all().map(valueToString).join("");
    case "length": {
      arity("length", args, 1);
      const v = ev(args[0]);
      if (Array.isArray(v)) return v.length;
      return [...valueToString(v)].length;
    }
    case "contains": {
      arity("contains", args, 2);
      const [a, b] = all();
      if (Array.isArray(a)) return a.some((x) => equals(x, b));
      return valueToString(a).includes(valueToString(b));
    }
    case "replace":
    case "replaceall": {
      arity(name, args, 3);
      const [s, f, r] = all().map(valueToString);
      return f === "" ? s : s.split(f).join(r);
    }
    case "lower":
      arity("lower", args, 1);
      return valueToString(ev(args[0])).toLowerCase();
    case "upper":
      arity("upper", args, 1);
      return valueToString(ev(args[0])).toUpperCase();
    case "trim":
      arity("trim", args, 1);
      return valueToString(ev(args[0])).trim();
    case "slice":
    case "substring": {
      arity(name, args, 2, 3);
      const v = ev(args[0]);
      const start = toNum(ev(args[1]), name);
      const end = args[2] ? toNum(ev(args[2]), name) : undefined;
      if (Array.isArray(v)) return v.slice(start, end);
      return [...valueToString(v)].slice(start, end).join("");
    }
    case "format":
      arity("format", args, 1);
      return valueToString(ev(args[0]));
    case "tonumber": {
      arity("toNumber", args, 1);
      const v = ev(args[0]);
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      if (isDate(v)) return v.getTime();
      const num = Number(valueToString(v).replace(/,/g, ""));
      return Number.isFinite(num) ? num : null;
    }
    case "round": {
      arity("round", args, 1, 2);
      const x = toNum(ev(args[0]), "round");
      const d = args[1] ? toNum(ev(args[1]), "round") : 0;
      const f = Math.pow(10, d);
      return Math.round(x * f) / f;
    }
    case "floor":
      arity("floor", args, 1);
      return Math.floor(toNum(ev(args[0]), "floor"));
    case "ceil":
      arity("ceil", args, 1);
      return Math.ceil(toNum(ev(args[0]), "ceil"));
    case "abs":
      arity("abs", args, 1);
      return Math.abs(toNum(ev(args[0]), "abs"));
    case "sqrt": {
      arity("sqrt", args, 1);
      const x = toNum(ev(args[0]), "sqrt");
      if (x < 0) throw new FormulaError(t("sqrt(): 負の数の平方根は計算できません"));
      return Math.sqrt(x);
    }
    case "pow":
      arity("pow", args, 2);
      return Math.pow(toNum(ev(args[0]), "pow"), toNum(ev(args[1]), "pow"));
    case "mod": {
      arity("mod", args, 2);
      const d = toNum(ev(args[1]), "mod");
      if (d === 0) throw new FormulaError(t("0 で割ることはできません"));
      return toNum(ev(args[0]), "mod") % d;
    }
    case "min":
    case "max": {
      const nums = flat(all())
        .filter((v) => !isEmptyValue(v))
        .map((v) => toNum(v, lname));
      if (!nums.length) return null;
      return lname === "min" ? Math.min(...nums) : Math.max(...nums);
    }
    case "sum":
      return flat(all())
        .filter((v) => !isEmptyValue(v))
        .reduce<number>((s, v) => s + toNum(v, "sum"), 0);
    case "now":
      arity("now", args, 0);
      return new Date();
    case "today": {
      arity("today", args, 0);
      const d = new Date();
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }
    case "dateadd":
    case "datesubtract": {
      arity(name, args, 3);
      const v = ev(args[0]);
      if (isEmptyValue(v)) return null;
      const d = toDate(v, name);
      const k = toNum(ev(args[1]), name);
      const u = normUnit(ev(args[2]));
      return addToDate(d, lname === "datesubtract" ? -k : k, u);
    }
    case "datebetween": {
      arity("dateBetween", args, 3);
      const a = ev(args[0]);
      const b = ev(args[1]);
      if (isEmptyValue(a) || isEmptyValue(b)) return null;
      return dateBetween(toDate(a, "dateBetween"), toDate(b, "dateBetween"), normUnit(ev(args[2])));
    }
    case "formatdate": {
      arity("formatDate", args, 1, 2);
      const v = ev(args[0]);
      if (isEmptyValue(v)) return "";
      return formatDateValue(toDate(v, "formatDate"), args[1] ? valueToString(ev(args[1])) : "YYYY/MM/DD");
    }
    case "year":
    case "month":
    case "day":
    case "date": {
      arity(name, args, 1);
      const v = ev(args[0]);
      if (isEmptyValue(v)) return null;
      const d = toDate(v, name);
      return lname === "year" ? d.getFullYear() : lname === "month" ? d.getMonth() + 1 : d.getDate();
    }
    case "join": {
      arity("join", args, 1, 2);
      const v = ev(args[0]);
      const sep = args[1] ? valueToString(ev(args[1])) : ", ";
      return (Array.isArray(v) ? v : [v]).map(valueToString).join(sep);
    }
    case "list":
      return all();
    case "at": {
      arity("at", args, 2);
      const v = ev(args[0]);
      const i = toNum(ev(args[1]), "at");
      if (Array.isArray(v)) return v.at(i) ?? null;
      return [...valueToString(v)].at(i) ?? "";
    }
    case "first":
    case "last": {
      arity(name, args, 1);
      const v = ev(args[0]);
      if (!Array.isArray(v)) return v;
      return (lname === "first" ? v[0] : v[v.length - 1]) ?? null;
    }
    case "tostring":
      arity("toString", args, 1);
      return valueToString(ev(args[0]));
    default:
      throw new FormulaError(t("不明な関数「{0}」", name));
  }
}

// ---------- 公開 API ----------
const cache = new Map<string, Node | FormulaError>();

export function compile(expr: string): Node | FormulaError {
  const hit = cache.get(expr);
  if (hit) return hit;
  let out: Node | FormulaError;
  try {
    out = parse(expr);
  } catch (e) {
    out = e instanceof FormulaError ? e : new FormulaError(String((e as Error)?.message ?? e));
  }
  if (cache.size > 500) cache.clear();
  cache.set(expr, out);
  return out;
}

export type FormulaResult = { ok: true; value: FValue } | { ok: false; error: string };

export function evaluate(expr: string, ctx: EvalContext): FormulaResult {
  if (!expr.trim()) return { ok: true, value: null };
  const ast = compile(expr);
  if (ast instanceof FormulaError) return { ok: false, error: ast.message };
  try {
    const v = evalNode(ast, ctx, 0);
    if (typeof v === "number" && !Number.isFinite(v)) return { ok: true, value: null };
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, error: e instanceof FormulaError ? e.message : t("エラー: {0}", String((e as Error)?.message ?? e)) };
  }
}

/** 数式の中で参照されているプロパティ名 */
export function referencedProps(expr: string): string[] {
  const out: string[] = [];
  const re = /prop\(\s*(["'“「])(.*?)["'”」]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr))) out.push(m[2]);
  return out;
}
