// Offline check: JSON Schemas advertised for MCP tool parameters must stay valid for Go's RE2 `regexp`.
// Run: npm run test:mcp-schema  (needs Go for the RE2 check; skipped when absent)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { replaceBefore } from "../src/worker/mcp/text-schema.ts";

const schemas = {
  replace_before: replaceBefore,
  requestId: z.uuid(),
  sourceUrl: z.url().max(2000),
  date: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
};
const patterns = [];
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (node && typeof node === "object") {
    if (typeof node.pattern === "string") patterns.push(node.pattern);
    Object.values(node).forEach(walk);
  }
};
for (const [name, schema] of Object.entries(schemas)) {
  const json = z.toJSONSchema(schema, { target: "draft-7", io: "input", unrepresentable: "any" });
  walk(json);
  if (name === "replace_before") assert.equal(json.pattern, undefined);
}
for (const p of patterns) {
  assert(!/\\u/i.test(p), `pattern contains \\u escape: ${p}`);
  new RegExp(p, "u");
}
// behaviour
assert.equal(replaceBefore.safeParse("hello 世界").success, true);
assert.equal(replaceBefore.safeParse("a￼b").success, false);
assert.equal(replaceBefore.safeParse("").success, false);

let go = "skipped (no go)";
try {
  const dir = mkdtempSync(join(tmpdir(), "re2-"));
  writeFileSync(join(dir, "main.go"), `package main
import ("bufio";"fmt";"os";"regexp")
func main(){s:=bufio.NewScanner(os.Stdin);s.Buffer(make([]byte,1<<20),1<<20);for s.Scan(){if _,e:=regexp.Compile(s.Text());e!=nil{fmt.Println(e);os.Exit(1)}}}`);
  execFileSync("go", ["run", join(dir, "main.go")], { input: patterns.join("\n") + "\n", stdio: ["pipe", "pipe", "pipe"], cwd: dir, env: { ...process.env, GO111MODULE: "off" } });
  go = "ok";
} catch (e) {
  if (e.code !== "ENOENT") throw new Error("Go regexp rejected a pattern: " + (e.stdout ?? "") + (e.stderr ?? ""));
}
console.log(`mcp-schema ok: ${patterns.length} patterns checked, Go RE2 ${go}`);
