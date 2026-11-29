#!/usr/bin/env node
/**
 * 翻訳の文言の管理（仕組みは src/shared/i18n/index.ts）
 *
 *   node scripts/i18n.mjs extract              t("…") と m("…") の文言を集めて src/shared/i18n/source.json に書く
 *   node scripts/i18n.mjs check                各言語の訳の抜け・余り・{0} の食い違いを調べる（問題があれば終了コード 1）
 *   node scripts/i18n.mjs untranslated [dir]   t()/m() で囲んでいない日本語の文字列を一覧する（その行か直前の行に「i18n-ignore」と書けば除外）
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const ts = require("typescript");
const I18N_DIR = join(root, "src/shared/i18n");
const SOURCE_FILE = join(I18N_DIR, "source.json");
const JA = /[぀-ヿ㐀-鿿！-｠　-〿]/;

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts")) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

function parse(file) {
  const src = readFileSync(file, "utf8");
  return { src, sf: ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS) };
}

const isMarkCall = (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "t" || node.expression.text === "m");
const literalText = (node) => (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null);

function extract() {
  const found = new Map();
  for (const file of listFiles(join(root, "src"))) {
    const { sf } = parse(file);
    const visit = (node) => {
      if (isMarkCall(node)) {
        const text = literalText(node.arguments[0]);
        if (text !== null && text !== "") {
          const loc = `${relative(root, file)}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
          if (!found.has(text)) found.set(text, []);
          const locs = found.get(text);
          if (locs.length < 3) locs.push(loc);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  const sorted = Object.fromEntries([...found.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(SOURCE_FILE, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`${found.size} 件の文言を ${relative(root, SOURCE_FILE)} に書きました`);
}

/** 文言の中の {0} などの番号の集まり（plural の中も数える） */
function placeholders(s) {
  const set = new Set();
  for (const m of s.matchAll(/\{\s*(\d+)\s*(?:[,}])/g)) set.add(m[1]);
  return [...set].sort().join(",");
}

function balanced(s) {
  let d = 0;
  for (const ch of s) {
    if (ch === "{") d++;
    else if (ch === "}" && --d < 0) return false;
  }
  return d === 0;
}

function check() {
  const source = JSON.parse(readFileSync(SOURCE_FILE, "utf8"));
  const keys = Object.keys(source);
  let bad = false;
  for (const f of readdirSync(join(I18N_DIR, "messages")).filter((f) => f.endsWith(".json")).sort()) {
    const messages = JSON.parse(readFileSync(join(I18N_DIR, "messages", f), "utf8"));
    const missing = keys.filter((k) => !messages[k]);
    const extra = Object.keys(messages).filter((k) => !(k in source));
    const mismatch = keys.filter((k) => messages[k] && (placeholders(k) !== placeholders(messages[k]) || !balanced(messages[k])));
    console.log(`${f.padEnd(11)} 訳あり ${keys.length - missing.length}/${keys.length}  抜け ${missing.length}  余り ${extra.length}  {0} の食い違い ${mismatch.length}`);
    for (const k of mismatch.slice(0, 10)) console.log(`    食い違い: ${JSON.stringify(k)} → ${JSON.stringify(messages[k])}`);
    if (missing.length || mismatch.length) bad = true;
  }
  process.exitCode = bad ? 1 : 0;
}

function untranslated(dir) {
  let count = 0;
  for (const file of listFiles(join(root, dir ?? "src"))) {
    if (file.startsWith(I18N_DIR)) continue;
    const { src, sf } = parse(file);
    const lines = src.split("\n");
    const ignored = (line) => /i18n-ignore/.test(lines[line] ?? "") || /i18n-ignore/.test(lines[line - 1] ?? "");
    const visit = (node, inside) => {
      const marked = inside || isMarkCall(node);
      let text = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
      else if (ts.isTemplateExpression(node)) text = node.head.text + node.templateSpans.map((s) => s.literal.text).join("");
      else if (ts.isJsxText(node)) text = node.text.trim();
      if (text && JA.test(text) && !marked) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line;
        if (!ignored(line)) {
          count++;
          console.log(`${relative(root, file)}:${line + 1}  ${text.replace(/\s+/g, " ").slice(0, 70)}`);
        }
      }
      ts.forEachChild(node, (child) => visit(child, marked));
    };
    visit(sf, false);
  }
  console.log(`${count} 件`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "extract") extract();
else if (cmd === "check") check();
else if (cmd === "untranslated") untranslated(arg);
else console.log("使い方: node scripts/i18n.mjs extract | check | untranslated [dir]");
