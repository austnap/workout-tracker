#!/usr/bin/env node
// Weekly review helper for the workout site's Firestore data. No dependencies.
// Needs WORKOUT_SA_KEY (the service account JSON, or a path to it). Run with NODE_USE_ENV_PROXY=1 behind a proxy.
//   node fs.mjs pull [out.json]              read everything (lifts, cardio, notes, plan) to a JSON file
//   node fs.mjs check data.json update.json  run the safety checks offline
//   node fs.mjs push update.json [--dry-run] check the update, back up the current plan, then save it
//   node fs.mjs backup <dir>                 save everything to <dir>/workout-data.json (refuses if a lot of history vanished)
//   node fs.mjs stamp <dir>                  save "last backup" time and counts to data/users/{uid}/lists/plan/backup
// It never deletes anything. Push only changes the plan doc (data/users/{uid}/lists/plan/targets); stamp only writes the backup status doc.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createSign } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT = "workout-tracker-4a23e";
const UID = process.env.WORKOUT_UID || "xOHSGXe1jOgIh0Ax3Butun3rh5i1";
const BASE_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const U = `data/users/${UID}`;
const PATHS = { lifts: U, cardio: `${U}/lists/cardio`, notes: `${U}/lists/notes`, customs: `${U}/lists/workouts`, hidden: `${U}/lists/hidden`, off: `${U}/lists/off` };
const PLAN = `${U}/lists/plan/targets`;
const LINEUP = `${U}/lists/plan/lineup`;
const STATUS = `${U}/lists/plan/backup`;
const LABELS = `${U}/lists/plan/labels`;
const BACKUPS = `${U}/lists/backups`;
const here = dirname(fileURLToPath(import.meta.url));
const die = (m) => { console.error("ERROR: " + m); process.exit(1); };

function key() {
  let raw = process.env.WORKOUT_SA_KEY || die("WORKOUT_SA_KEY is not set");
  if (!raw.trim().startsWith("{")) raw = readFileSync(raw, "utf8");
  const k = JSON.parse(raw);
  if (k.project_id && k.project_id !== PROJECT) die("key is for project " + k.project_id);
  return k;
}
async function token() {
  const k = key(), now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: k.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = createSign("RSA-SHA256").update(body).sign(k.private_key, "base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: body + "." + sig }) });
  const j = await r.json();
  if (!j.access_token) die("sign-in failed: " + JSON.stringify(j));
  return j.access_token;
}

// Firestore value <-> plain JSON
const fromV = (v) => {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromV);
  if ("mapValue" in v) return fromF(v.mapValue.fields || {});
  return null;
};
const fromF = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromV(v)]));
const toV = (x) => {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === "boolean") return { booleanValue: x };
  if (typeof x === "number") return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (typeof x === "string") return { stringValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(toV) } };
  return { mapValue: { fields: toF(x) } };
};
const toF = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, toV(v)]));

async function api(tok, method, path, body) {
  const r = await fetch(`${BASE_URL}/${path}`, { method, headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (r.status === 404 && method === "GET") return null;
  const j = await r.json();
  if (!r.ok) die(`${method} ${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function list(tok, path) {
  const out = []; let page = "";
  do {
    const j = await api(tok, "GET", `${path}?pageSize=300${page ? "&pageToken=" + encodeURIComponent(page) : ""}`);
    if (!j) break;
    for (const d of j.documents || []) out.push(fromF(d.fields || {}));
    page = j.nextPageToken || "";
  } while (page);
  return out.filter((x) => x && x.id);
}
async function pull(tok) {
  const data = {};
  for (const [k, p] of Object.entries(PATHS)) data[k] = await list(tok, p);
  const pd = await api(tok, "GET", PLAN);
  data.plan = pd ? fromF(pd.fields || {}) : null;
  const ld = await api(tok, "GET", LINEUP);
  data.lineup = ld ? fromF(ld.fields || {}) : null;
  const lb = await api(tok, "GET", LABELS);
  data.labels = lb ? (fromF(lb.fields || {}).m || {}) : {};
  // "Deleted" logs are only hidden in the app. Keep them in the data, but mark them so reviews skip them.
  const gone = new Set(data.hidden.map((h) => h.id));
  for (const k of ["lifts", "cardio"]) for (const x of data[k]) if (gone.has(x.id)) x.hidden = true;
  data.pulledAt = new Date().toISOString();
  return data;
}

// Exercise list straight from the site's code, so checks match what the app shows.
function baseExercises() {
  const html = readFileSync(join(here, "../../standalone/index.html"), "utf8");
  const block = html.slice(html.indexOf("const BASE=["), html.indexOf("\n];", html.indexOf("const BASE=[")));
  const num = (line, f) => { const m = line.match(new RegExp("[{,]" + f + ":(\\d+)")); return m ? +m[1] : undefined; };
  return block.split("\n").filter((l) => /^\s*\{d:"/.test(l)).map((l) => ({ d: l.match(/d:"([A-E])"/)[1], n: l.match(/n:"([^"]+)"/)[1], w0: num(l, "w0"), bw: num(l, "bw") === 1, s: num(l, "s"), lo: num(l, "lo"), hi: num(l, "hi"), st: num(l, "st") }));
}

function check(data, up) {
  const errs = [], base = baseExercises();
  if (base.length < 10) errs.push("could not read the exercise list from standalone/index.html");
  const baseNames = new Set(base.map((e) => e.n));
  const swaps = up.swaps ?? data.plan?.swaps ?? {};
  for (const [old, s] of Object.entries(swaps)) {
    if (!baseNames.has(old)) errs.push(`swap key "${old}" is not an exercise in the app`);
    if (!s || typeof s.n !== "string" || !s.n.trim() || s.n.length > 60) errs.push(`swap for "${old}" needs a name (n) up to 60 chars`);
    if (s && baseNames.has(s.n) && s.n !== old) errs.push(`swap for "${old}" uses "${s.n}", which is already in the plan`);
    if (s && s.c && s.c.length > 400) errs.push(`swap for "${old}": cue (c) over 400 chars`);
    for (const f of ["w0", "s", "lo", "hi", "st"]) if (s && s[f] !== undefined && !(Number.isFinite(s[f]) && s[f] >= 0)) errs.push(`swap for "${old}": ${f} must be a number`);
  }
  const current = new Map(base.map((e) => [swaps[e.n]?.n || e.n, { ...e, ...(swaps[e.n] || {}) }]));
  const lastW = {};
  for (const x of [...data.lifts].filter((x) => !x.skip && !x.hidden).sort((a, b) => a.t - b.t)) lastW[x.ex] = x.w;
  for (const [n, w] of Object.entries(up.weights || {})) {
    const e = current.get(n);
    if (!e) { errs.push(`weight for "${n}": not an exercise in the current plan`); continue; }
    if (!Number.isFinite(w) || w < 0 || w > 1000) { errs.push(`weight for "${n}" must be 0-1000`); continue; }
    if (Math.round(w * 2) !== w * 2) errs.push(`weight for "${n}" (${w}) should be a whole or half pound`);
    const ref = lastW[n] ?? e.w0;
    if (ref > 0 && Math.abs(w - ref) / ref > 0.25) errs.push(`weight for "${n}" moves ${ref} -> ${w} lb, more than 25%. Too big a jump for one week`);
  }
  if (up.coach && (typeof up.coach.text !== "string" || up.coach.text.length > 1500)) errs.push("coach.text must be text up to 1500 chars");
  if (up.note !== undefined && (typeof up.note !== "string" || up.note.length > 600)) errs.push("note must be text up to 600 chars");
  const extra = Object.keys(up).filter((k) => !["weights", "swaps", "coach", "note"].includes(k));
  if (extra.length) errs.push("unknown fields: " + extra.join(", "));
  return errs;
}

const [cmd, file, flag] = process.argv.slice(2);
if (cmd === "pull") {
  const data = await pull(await token());
  const out = file || "workout-data.json";
  writeFileSync(out, JSON.stringify(data, null, 1));
  console.log(`Saved ${out}: ${data.lifts.length} lift logs, ${data.cardio.length} cardio, ${data.notes.length} notes, plan ${data.plan ? "yes" : "none"}`);
} else if (cmd === "push") {
  if (!file) die("give the update JSON file");
  const up = JSON.parse(readFileSync(file, "utf8"));
  const tok = await token(), data = await pull(tok);
  const errs = check(data, up);
  if (errs.length) die("update refused:\n- " + errs.join("\n- "));
  const old = data.plan || {};
  const now = Date.now();
  const next = { ...old, weights: { ...(old.weights || {}), ...(up.weights || {}) }, swaps: up.swaps ?? old.swaps ?? {}, coach: up.coach ? { date: up.coach.date || new Date().toISOString().slice(0, 10), text: up.coach.text } : (old.coach ?? null), updated: now, by: "weekly-review" };
  if (up.note !== undefined) next.note = up.note;
  console.log("Current plan:\n" + JSON.stringify(old, null, 1) + "\n\nNew plan:\n" + JSON.stringify(next, null, 1));
  if (flag === "--dry-run") { console.log("\nDry run: nothing saved."); process.exit(0); }
  const id = "b" + now;
  const dir = process.env.WORKOUT_BACKUP_DIR || join(here, "backups");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `workout-backup-${new Date(now).toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify(data, null, 1));
  await api(tok, "PATCH", `${BACKUPS}/${id}`, { fields: toF({ id, t: now, kind: "plan-before-weekly-review", plan: JSON.stringify(old) }) });
  await api(tok, "PATCH", PLAN, { fields: toF(next) });
  const check2 = await api(tok, "GET", PLAN);
  const saved = fromF(check2.fields || {});
  if (saved.updated !== now) die("saved plan did not read back as expected");
  console.log(`\nSaved. Backup ${BACKUPS}/${id} and a local copy in ${dir}.`);
} else if (cmd === "backup") {
  // Daily backup: one stable, sorted file so git shows exactly what changed each day.
  if (!file) die("give the backup folder");
  const data = await pull(await token());
  const out = join(file, "workout-data.json");
  if (!data.lifts.length) die("got no lift logs at all. Not overwriting the backup");
  if (existsSync(out)) {
    const old = JSON.parse(readFileSync(out, "utf8"));
    for (const k of ["lifts", "cardio", "notes"]) {
      const was = (old[k] || []).length, now = data[k].length, gone = was - now;
      if (gone > 3 && gone > was * 0.1) die(`${k} went from ${was} to ${now}. That's more than a few deletes, so the old backup is kept. Check the app before running again`);
      if (gone > 0) console.log(`Note: ${gone} ${k} entr${gone === 1 ? "y" : "ies"} deleted since the last backup (still in git history).`);
    }
  }
  for (const k of Object.keys(PATHS)) data[k].sort((a, b) => (a.t || 0) - (b.t || 0) || String(a.id).localeCompare(String(b.id)));
  const { pulledAt, ...rest } = data;
  mkdirSync(file, { recursive: true });
  writeFileSync(out, JSON.stringify(rest, null, 1) + "\n");
  writeFileSync(join(file, "last-backup.json"), JSON.stringify({ at: pulledAt, lifts: data.lifts.length, cardio: data.cardio.length, notes: data.notes.length, customs: data.customs.length }, null, 1) + "\n");
  console.log(`Saved ${out}: ${data.lifts.length} lift logs, ${data.cardio.length} cardio, ${data.notes.length} notes, ${data.customs.length} custom workouts`);
} else if (cmd === "stamp") {
  // Run after the backup is safely pushed. The app shows this as "Last backup".
  if (!file) die("give the backup folder");
  const s = JSON.parse(readFileSync(join(file, "last-backup.json"), "utf8"));
  const t = Date.parse(s.at);
  if (!Number.isFinite(t)) die("last-backup.json has no time");
  await api(await token(), "PATCH", STATUS, { fields: toF({ t, lifts: s.lifts, cardio: s.cardio, notes: s.notes }) });
  console.log("Saved backup status: " + s.at);
} else if (cmd === "check") {
  // offline: node fs.mjs check workout-data.json update.json
  const errs = check(JSON.parse(readFileSync(file, "utf8")), JSON.parse(readFileSync(flag, "utf8")));
  if (errs.length) die("update refused:\n- " + errs.join("\n- "));
  console.log("Update passes the checks.");
} else {
  console.log("usage: node fs.mjs pull [out.json] | check data.json update.json | push update.json [--dry-run] | backup <dir> | stamp <dir>");
}
