#!/usr/bin/env node
// app/index.html is the source. standalone/index.html is the same file except two marked parts:
// <!-- build:head --> ... <!-- /build:head -->  and  /* build:connect ... */ ... /* /build:connect */
//   node tools/sync.mjs          rebuild standalone/index.html from app/index.html, keeping its two parts
//   node tools/sync.mjs --check  fail if standalone/ has drifted from app/ (used in CI)
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = join(root, "app/index.html"), S = join(root, "standalone/index.html");
const REG = [["<!-- build:head", "<!-- /build:head -->"], ["/* build:connect", "/* /build:connect */"]];
function split(html, f) {
  const parts = [], keep = []; let rest = html;
  for (const [o, c] of REG) {
    const i = rest.indexOf(o), j = rest.indexOf(c);
    if (i < 0 || j < i) { console.error(`${f}: missing ${o} ... ${c}`); process.exit(1); }
    parts.push(rest.slice(0, i)); keep.push(rest.slice(i, j + c.length)); rest = rest.slice(j + c.length);
  }
  parts.push(rest);
  return { parts, keep };
}
const app = split(readFileSync(A, "utf8"), "app"), st = split(readFileSync(S, "utf8"), "standalone");
let out = app.parts[0];
for (let k = 0; k < st.keep.length; k++) out += st.keep[k] + app.parts[k + 1];
const cur = readFileSync(S, "utf8");
if (process.argv.includes("--check")) {
  if (out !== cur) {
    const a = cur.split("\n"), b = out.split("\n"); let n = 0; while (a[n] === b[n]) n++;
    console.error(`standalone/index.html differs from app/index.html outside the build parts (first at line ${n + 1}). Edit app/ and run: node tools/sync.mjs`);
    process.exit(1);
  }
  console.log("standalone/ matches app/.");
} else {
  writeFileSync(S, out);
  console.log(out === cur ? "standalone/ already matches app/." : "Rebuilt standalone/index.html from app/index.html.");
}
