#!/usr/bin/env node
// Replay a full workout history through the app and report what it would do.
// Read-only: it loads app/index.html in a headless browser with the data in that browser's
// local storage, so nothing online is touched.
//
//   node replay.mjs data.json [app.html]               print the snapshot (next weights, day labels, rule results)
//   node replay.mjs data.json new.html --base old.html  compare two versions of the app and list every difference
//
// data.json is a backup or export (lifts, cardio, notes, customs, lineup, plan).
// It fails if the page throws, if any view changes the saved history, or if any past log
// would show under a different day. With --base, changed weights or rule results are
// listed as a plan diff. They don't fail the run unless --strict is given.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => { const i = args.indexOf(f); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const strict = args.includes("--strict"); if (strict) args.splice(args.indexOf("--strict"), 1);
const basePath = flag("--base"), outPath = flag("--out");
const [dataPath, htmlPath = join(here, "../../app/index.html")] = args;
if (!dataPath) { console.log("usage: node replay.mjs data.json [app.html] [--base old.html] [--strict] [--out report.md]"); process.exit(2); }

let chromium;
try { ({ chromium } = await import("playwright")); } catch { ({ chromium } = createRequire(import.meta.url)("playwright")); }

const data = JSON.parse(readFileSync(dataPath, "utf8"));
const seed = {
  lifts: data.lifts || [], cardio: data.cardio || [], notes: data.notes || [], customs: data.customs || [],
  lineup: data.lineup && Array.isArray(data.lineup.days) ? data.lineup.days : (Array.isArray(data.lineup) ? data.lineup : null),
  plan: data.plan || null,
  hidden: (data.hidden || []).map((h) => (typeof h === "string" ? h : h.id)),
  labels: data.labels || {},
};
// Backups mark deleted logs with hidden: true; the app keeps them in a separate hidden list.
for (const k of ["lifts", "cardio"]) for (const x of seed[k]) if (x.hidden) { seed.hidden.push(x.id); delete x.hidden; }

// The app keeps its code inside one { } block. Add a tiny hook at the end of that block, in a
// temp copy only, so the replay can read the app's own state and rules.
function withHook(file) {
  const html = readFileSync(file, "utf8"), end = html.lastIndexOf("\n}\n</script>");
  if (end < 0) throw new Error(file + ": can't find the end of the app's code block");
  const out = join(mkdtempSync(join(tmpdir(), "replay-")), "index.html");
  writeFileSync(out, html.slice(0, end) + "\nwindow.__wt=src=>eval(src);" + html.slice(end));
  return out;
}

async function snapshot(browser, file, seed) {
  file = withHook(file);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  // Block everything online (fonts etc.) so the run is the same every time.
  await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
  await page.addInitScript((s) => {
    if (sessionStorage.getItem("seeded")) return;
    for (const k of ["lifts", "cardio", "notes", "customs"]) localStorage.setItem(k, JSON.stringify(s[k]));
    if (s.lineup) localStorage.setItem("lineup", JSON.stringify(s.lineup));
    if (s.plan) localStorage.setItem("plan", JSON.stringify(s.plan));
    localStorage.setItem("hidden", JSON.stringify(s.hidden));
    localStorage.setItem("labels", JSON.stringify(s.labels));
    sessionStorage.setItem("seeded", "1");
  }, seed);
  await page.goto("file://" + resolve(file));
  await page.waitForFunction(() => window.__wt && window.__wt("ready") === true, null, { timeout: 15000 });
  const before = await page.evaluate(() => JSON.stringify(["lifts", "cardio", "notes"].map((k) => localStorage.getItem(k))));
  // Visit every screen, like opening each tab.
  const snap = await page.evaluate(() => window.__wt(`(() => {
    const visited = [];
    for (const v of [...new Set([...DAYS, "log", "cardio"])]) { try { view = v; render(); visited.push(v); } catch (e) { visited.push(v + " FAILED: " + e.message); } }
    if (typeof SETS !== "undefined") for (const [k] of SETS) { try { view = "settings"; setSec = k; render(); visited.push("settings " + k); } catch (e) { visited.push("settings " + k + " FAILED: " + e.message); } }
    const out = { next: nextLetter(), visited, weights: {}, labels: {}, rules: {}, days: {} };
    for (const d of DAYS) out.days[d] = dayEx(d).map((e) => e.n);
    for (const e of EX) if (!e.off) out.weights[(e.wk ? e.wk + ":" : "") + e.n] = nextFor(e).w;
    // Delete must only hide: hide one log and bring it back, and check nothing was erased.
    const n0 = JSON.parse(localStorage.getItem("lifts")).length, first = lifts.find((x) => !x.skip);
    if (first && store.hide) { store.hide("lifts", first); out.hideOk = JSON.parse(localStorage.getItem("lifts")).length === n0 && !lifts.includes(first); store.unhide("lifts", first); out.hideOk = out.hideOk && lifts.some((x) => x.id === first.id); }
    for (const x of (typeof allLifts === "function" ? allLifts() : lifts)) {
      out.labels[x.id] = wOf(x) || null;
      if (x.skip || !x.reps || !x.reps.length) continue;
      const e = EX.find((y) => y.n === x.ex && (y.wk || "") === (x.wk || "")) || EX.find((y) => y.n === x.ex);
      if (!e) continue;
      const ws = x.ws && x.ws.length === x.reps.length ? x.ws : x.reps.map(() => x.w);
      try { out.rules[x.id] = judgeSets(e, ws, x.reps, x.left).next; } catch (err) { out.rules[x.id] = "error: " + err.message; }
    }
    return out;
  })()`));
  const after = await page.evaluate(() => JSON.stringify(["lifts", "cardio", "notes"].map((k) => localStorage.getItem(k))));
  const finish = await finishCheck(page);
  if (await page.evaluate(() => window.__wt("typeof SETS") !== "undefined")) finish.push(...(await settingsCheck(page)).map((x) => "Settings: " + x));
  const frozen = await page.evaluate(() => JSON.parse(localStorage.getItem("labels") || "{}"));
  await page.close();
  return { ...snap, errors, frozen, finish, historyChanged: before !== after };
}

// Finish must only log what was really done. On each lift day, use the short version, save one exercise,
// change one, leave the rest alone and tap Finish: exactly those two may be logged. Runs in the
// throwaway browser storage, after the history comparison.
async function finishCheck(page) {
  const run = (src) => page.evaluate((s) => window.__wt(s), src), out = [];
  // Two days can use the same workout (Core on Wed and Sat): check each workout once.
  for (const d of await run(`(() => { const seen = new Set(); return DAYS.filter((d) => { const k = dayEx(d).map((e) => e.n).join("|"); if (seen.has(k)) return false; seen.add(k); return dayEx(d).length > 2 && !dayEx(d).some((e) => todayOf(e).length); }); })()`)) {
    const q = JSON.stringify(d);
    const [a, b] = await run(`(() => { view = ${q}; if (!isCore(view)) setShort(view, true); render(); return shownEx(view).slice(0, 2).map((e) => EX.indexOf(e)); })()`);
    const before = await run("lifts.length");
    await page.locator(`[data-left="${a}"]`).first().click();
    await page.locator(`[data-r="${a}"]`).first().fill("8");
    await page.locator(`[data-save="${a}"]`).click();
    await page.locator(`[data-r="${b}"]`).first().fill("8");
    await page.locator("#upd").click();
    // Finish must show what it did, and still show it after the page redraws.
    const conf = await run(`(() => { render(); const f = document.getElementById("fin"); return f ? f.textContent : ""; })()`);
    if (!/finished/.test(conf) || !/2 of \d+ exercises saved/.test(conf)) out.push(`${d}: no clear confirmation after Finish`);
    const got = await run(`lifts.slice(${before}).map((x) => x.ex)`), want = await run(`[${a}, ${b}].map((k) => EX[k].n)`);
    if (JSON.stringify([...got].sort()) !== JSON.stringify([...want].sort())) out.push(`${d}: did ${want.join(", ")} but Finish logged ${got.join(", ") || "nothing"}`);
  }
  // The hold timer must fill the next set, replacing seconds filled in from last time but not ones from today.
  const hold = await run(`(() => {
    const d = DAYS.find((d) => dayEx(d).some((e) => e.u === "sec" && e.s > 1)); if (!d) return "ok";
    const e = dayEx(d).find((e) => e.u === "sec" && e.s > 1), k = EX.indexOf(e); view = d; draft[k] = newDraft(e, nextFor(e), [{ reps: [40, 40], w: 0 }], e.s); render();
    for (const s of [31, 32]) { tHold = k; tHeld = [s]; endHold(); }
    const got = draft[k].reps.slice(0, 2).join(), box = [...document.querySelectorAll('[data-r="' + k + '"]')].slice(0, 2).map((i) => i.value).join();
    return got === "31,32" && box === got ? "ok" : "timer held 31 and 32 sec but the boxes show " + box;
  })()`);
  if (hold !== "ok") out.push("Core: " + hold);
  return out;
}

// Logging an earlier day must save under that day's date, check that day off and never count as newer
// than what was lifted after it. Runs on a made-up Tuesday with its own small history.
async function pastDayCheck(browser, file) {
  const page = await browser.newPage(), out = [];
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(2026, 11, 22, 10, 0));
  await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
  await page.goto("file://" + resolve(withHook(file)));
  await page.waitForFunction(() => window.__wt && window.__wt("ready") === true, null, { timeout: 15000 });
  const run = (s) => page.evaluate((s) => window.__wt(s), s);
  const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
  const checked = (d) => page.locator(`#pills [data-v="${d}"] .dot.ok`).count();
  const log = async (k, reps) => {
    await page.locator(`[data-r="${k}"]`).first().fill(String(reps));
    await page.locator(`[data-left="${k}"]`).nth(1).click();
    await page.locator(`[data-save="${k}"]`).click();
  };
  const [k, k2, k3] = await run(`dayEx("mon").slice(0, 3).map((e) => EX.indexOf(e))`);
  // A newer log of the same lift, from today, with a plan saved after it.
  await run(`(() => { const e = EX[${k}]; store.save("lifts", { id: "new", ex: e.n, date: today(), t: Date.now() - 1000, w: 500, ws: [500], reps: [5], tot: 5, left: 1, next: 500, v: "", k: "", day: "zz", wd: "tue" }); store.savePlan({ weights: { [EX[${k2}].n]: 5 }, updated: Date.now() - 500 }); })()`);
  await page.locator('#pills [data-v="mon"]').click();
  same("Monday before logging", await checked("mon"), 0);
  await log(k, 8); await log(k2, 8);
  same("dates saved from Monday's page", await run(`lifts.filter((x) => x.wd === "mon").map((x) => x.date)`), ["2026-12-21", "2026-12-21"]);
  same("Monday's check", await checked("mon"), 1);
  same("latest log of the lift", await run(`hist(EX[${k}].n).pop().id`), "new");
  same("a late entry beats the older plan", await run(`nextFor(EX[${k2}]).src`), "log");
  await page.locator("#upd").click();
  same("Finish on Monday", await run(`[!!document.getElementById("fin"), plan.done.map((x) => x.date + x.l)]`), [true, ["2026-12-21mon"]]);
  await page.locator('#pills [data-v="tue"]').click();
  same("Tuesday still open", await run(`[!!document.getElementById("fin"), logDay("tue")]`), [false, "2026-12-22"]);
  // Making up a missed day today still logs today.
  await page.locator('#pills [data-v="mon"]').click();
  await page.locator('[data-ld="today"]').click();
  await log(k3, 9);
  same("Monday's workout done today", await run(`lifts[lifts.length - 1].date`), "2026-12-22");
  await page.close();
  return out;
}

// Settings: removing a workout must only hide it. Logs, their day and the workout itself stay, Undo puts the
// week back, and a theme survives a reload with readable text.
async function settingsCheck(page) {
  const out = [], run = (s) => page.evaluate((s) => window.__wt(s), s);
  const state = () => run(`JSON.stringify([localStorage.getItem("lifts"), localStorage.getItem("customs"), allLifts().map((x) => wOf(x)), slots()])`);
  const was = await state(), week = await run("JSON.stringify(slots())");
  const logs = JSON.parse(was).slice(0, 3).join();
  for (const src of await run("ALLSRC()")) {
    await run(`(() => { view = "settings"; setSec = "workouts"; render(); })()`);
    await page.locator(`[data-woff="${src}"]`).click();
    if (JSON.parse(await state()).slice(0, 3).join() !== logs) out.push(`removing ${src} changed past logs or erased the workout`);
    if (await run(`slots().some((x) => x.src === ${JSON.stringify(src)})`)) out.push(`${src} was removed but is still on the week`);
    await run(`(() => { setSec = "week"; render(); })()`);
    if (await page.locator(`.wsel option[value="${src}"]`).count()) out.push(`${src} was removed but is still in the menus`);
    await page.locator("#undo button").click();
    if (await run("JSON.stringify(slots())") !== week || await run("off.size")) out.push(`Undo didn't bring ${src} back`);
  }
  if (await state() !== was) out.push("removing and undoing left something changed");
  const themes = await run("THEMES.map((t) => t.id)");
  for (const id of themes) {
    await run(`(() => { view = "settings"; setSec = "theme"; render(); })()`);
    await page.locator(`[data-theme="${id}"]`).click();
    const low = await run(`(() => {
      const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue("--" + n).trim();
      const px = (c) => { const x = document.createElement("canvas").getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const lum = (c) => { const [r, g, b] = px(c).map((n) => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const cr = (a, b) => { const [x, y] = [lum(v(a)), lum(v(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const pairs = [];
      for (const bg of ["bg", "card", "field", "done"]) for (const t of ["fg", "fg2", "on-surface-v", "primary", "green", "err"]) pairs.push([t, bg]);
      pairs.push(["on-primary", "primary"], ["on-sel", "sel"], ["on-sel2", "sel"], ["fg", "nav-on"], ["fg3", "card"], ["fg4", "pill"], ["ok-t", "card"], ["err-t", "err-bg"], ["fg", "pop"], ["on-btn", "btn"], ["tb-t", "on-primary"]);
      return pairs.map(([a, b]) => [a, b, cr(a, b)]).filter((x) => x[2] < 4.5).map((x) => x[0] + " on " + x[1] + " " + x[2].toFixed(2));
    })()`);
    if (low.length) out.push(`theme ${id} has hard-to-read text: ${low.join(", ")}`);
  }
  const last = themes[themes.length - 1];
  await page.reload();
  if (await page.evaluate(() => localStorage.getItem("theme")) !== last || !(await page.locator("#themecss").count())) out.push("the theme didn't survive a reload");
  return out;
}

// Every timed step in a warmup or cooldown needs a timer, and nothing else should get one.
async function timerCheck(browser, file) {
  const page = await browser.newPage(), out = [];
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date(2026, 11, 22, 10, 0) });
  await page.route("**/*", (r) => r.request().url().startsWith("file:") ? r.continue() : r.abort());
  await page.goto("file://" + resolve(withHook(file)));
  await page.waitForFunction(() => window.__wt && window.__wt("ready") === true, null, { timeout: 15000 });
  const run = (s) => page.evaluate((s) => window.__wt(s), s);
  const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
  const cases = {
    "5 min easy walk or bike; First lift: 8 reps with just the bar, 5 reps at about half your work weight": ["Easy walk or bike 300"],
    "1 min of arm circles, both ways; 10 slow push-ups against a wall": ["Arm circles 60"],
    "10 bodyweight squats and 30 sec jumping jacks": ["Jumping jacks 30"],
    "Stretch your chest, shoulders and triceps for 1 minute.": ["Stretch your chest, shoulders and triceps 60"],
    "Stretch for a minute, then log it": ["Stretch 60"],
    "Easy 10 to 15 min walk. Log it in Cardio.": ["Easy walk 600"],
    "5 minute easy walk or stretch, then log it in Cardio": ["Easy walk or stretch 300"],
    "Child's pose 30 sec, hip stretch 45 sec each side": ["Child's pose 30", "Hip stretch 45 x2"],
    "30 sec per side hip flexor stretch; Plank 3 x 40s": ["Hip flexor stretch 30 x2", "Plank 40"],
    "Stretch 30 sec each: chest, quads, calves": ["Stretch 30"],
    "2 rounds of 20-second high knees; 1.5 min row": ["High knees 20", "Row 90"],
    "Rest about 45–60 sec between sets so it all fits in 30 min; 10 dead bugs, hold 2 sec each; row 400 m; 3 sets of 8": [],
  };
  for (const [t, want] of Object.entries(cases)) same(`timers in "${t}"`, await run(`timedSteps(${JSON.stringify(t)}).map((x) => x.l + " " + x.s + (x.two ? " x2" : ""))`), want);
  same("a 1-2 min exercise", await run(`(() => { const e = parseWorkout("WORKOUT: x\nPlank | 3 x 1-2 min | bodyweight").ex[0]; return [e.u, e.lo, e.hi]; })()`.replace("\n", "\\n")), ["sec", 60, 120]);
  // Run one for real: 5 seconds to get set, side 1, switch, side 2, done.
  await run(`(() => { store.saveCustom({ id: "wt", name: "T", mins: 10, warm: "Hip stretch 20 sec each side", finish: "5 min walk", ex: [{ n: "Test plank", s: 2, lo: 30, hi: 30, u: "sec", bw: 1, w0: 0, st: 0, r: 30, c: "" }], t: 1 }); weekPlan = null; const L = slots().map((x) => ({ ...x })); L.find((x) => x.id === "tue").src = "wt"; store.saveLineup(L); view = "tue"; render(); })()`);
  const bar = () => page.locator("#timer").evaluate((e) => [e.querySelector("#tlbl").textContent, e.querySelector("#tleft").textContent].join(" "));
  same("timer buttons on the page", await page.locator(".tmr:visible").count(), 3);
  await page.locator(".tmr").first().click();
  same("lead-in", await bar(), "Get in position 0:05");
  await page.clock.runFor(6000); same("side 1", (await bar()).split(" · ")[1].slice(0, 6), "side 1");
  await page.clock.runFor(26000); same("side 2", (await bar()).split(" · ")[1].slice(0, 6), "side 2");
  await page.clock.runFor(30000); same("end", await bar(), "Hip stretch · side 2 Done");
  await page.locator("#tstop").click(); same("closed", await page.locator("#timer").isVisible(), false);
  await page.locator("[data-hold]").click(); await page.clock.runFor(37000);
  same("exercise timer fills set 1", await page.locator("[data-r]").first().inputValue(), "30");
  await page.locator("[data-step]").last().click(); same("walk starts right away", await bar(), "Walk 5:00");
  await page.locator("#tadd").click(); same("+1 min", await bar(), "Walk 6:00");
  await page.close();
  return out;
}

const fails = [], diffs = [];
const browser = await chromium.launch();
try {
  // With --base, run the old version first. The day labels it freezes are what the live app would
  // already have saved, so the new version is checked against them.
  let base = basePath ? await snapshot(browser, basePath, seed) : null;
  const cur = await snapshot(browser, htmlPath, base ? { ...seed, labels: { ...seed.labels, ...base.frozen } } : seed);
  if (cur.errors.length) fails.push("page errors: " + cur.errors.join(" | "));
  if (cur.historyChanged) fails.push("opening the app changed the saved history");
  if (cur.hideOk === false) fails.push("Delete erased a log instead of hiding it, or Undo didn't bring it back");
  for (const v of cur.visited) if (/FAILED/.test(v)) fails.push("screen " + v);
  for (const f of await pastDayCheck(browser, htmlPath)) fails.push("Past day check, " + f);
  for (const f of await timerCheck(browser, htmlPath)) fails.push("Timer check, " + f);
  for (const f of cur.finish) fails.push(f.startsWith("Settings: ") ? f : "Logging check, day " + f);
  const lifts = seed.lifts.filter((x) => !x.skip);
  const unlabeled = seed.lifts.filter((x) => !cur.labels[x.id]).map((x) => x.ex);
  if (unlabeled.length) fails.push(`${unlabeled.length} past logs no longer belong to any day: ${[...new Set(unlabeled)].join(", ")}`);
  if (base) {
    for (const [id, l] of Object.entries(base.labels)) if (cur.labels[id] !== l) fails.push(`log ${id} would move from day ${l} to ${cur.labels[id]}`);
    if (base.next !== cur.next) diffs.push(`Next workout: ${base.next} -> ${cur.next}`);
    for (const k of new Set([...Object.keys(base.weights), ...Object.keys(cur.weights)])) if (base.weights[k] !== cur.weights[k]) diffs.push(`Weight for ${k}: ${base.weights[k] ?? "(none)"} -> ${cur.weights[k] ?? "(none)"} lb`);
    for (const [id, w] of Object.entries(base.rules)) if (cur.rules[id] !== w) { const x = seed.lifts.find((y) => y.id === id); diffs.push(`Rules on ${x.ex} (${x.date}): next ${w} -> ${cur.rules[id]} lb`); }
    for (const d of new Set([...Object.keys(base.days), ...Object.keys(cur.days)])) if (JSON.stringify(base.days[d]) !== JSON.stringify(cur.days[d])) diffs.push(`Day ${d} exercises changed: ${(base.days[d] || []).join(", ")} -> ${(cur.days[d] || []).join(", ")}`);
  }
  const lines = [
    `## Replay of ${seed.lifts.length} lift logs (${lifts.length} done, ${seed.lifts.length - lifts.length} skipped), ${seed.cardio.length} cardio, ${seed.notes.length} notes`,
    "", `Next workout: ${cur.next}. Screens opened: ${cur.visited.length}.`, "",
    fails.length ? "### Problems\n" + fails.map((f) => "- " + f).join("\n") : "History check passed: nothing changed, every past log still has its day.",
  ];
  if (basePath) lines.push("", diffs.length ? "### Plan diff\n" + diffs.map((d) => "- " + d).join("\n") : "Plan diff: no weights, rule results or days change.");
  else lines.push("", "### Next weights", ...Object.entries(cur.weights).map(([k, w]) => `- ${k}: ${w}`));
  const report = lines.join("\n");
  console.log(report);
  if (outPath) writeFileSync(outPath, report + "\n");
  if (fails.length || (strict && diffs.length)) process.exitCode = 1;
} finally { await browser.close(); }
