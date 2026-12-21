# Weekly workout review

Instructions for the scheduled Sunday review of Austin's workout log on https://workout.austin-napierski.com.
The site reads its plan from Firestore, so saving the plan doc is what "pushes it live". No code deploy is needed.

## Hard rules
- Never delete anything. `fs.mjs` only reads, writes one backup doc and rewrites the plan doc.
- Never change Firestore rules, billing or Firebase settings. Stay on the free Spark plan.
- Always run `check` and `push --dry-run` before the real `push`. `push` backs up the old plan first.
- If something looks wrong (sign-in fails, data looks empty or odd, checks refuse twice), save nothing and report.
- Code changes are not part of the weekly run. If one is needed, open a PR (both app/ and standalone/) and say so. Don't merge it.

## Steps
1. `cd tools/weekly-review && NODE_USE_ENV_PROXY=1 node fs.mjs pull /tmp/wt-data.json`
   (needs the `WORKOUT_SA_KEY` environment variable).
2. Review everything, focused on the last 7 days but using the full history for trends:
   - Skip anything marked `hidden: true`: Austin deleted it in the app (logs are never really deleted, only hidden).
   - Each exercise: weights, reps per set, "reps left in the tank" (`left`), skipped days (`skip`), dropped sets (`ws`).
   - End-of-workout comments: `notes[].text` and `plan.comment`. Look for missing or busy equipment, pain, too easy or too hard, low energy.
   - Cardio minutes vs the 150 min weekly goal. Austin's cardio is walking (heart rate around 120-150 bpm). Don't suggest running or stair stepping.
   - Rotation (from 2026-12-18): four lift days in order. In the code they are A, B, C, E; the app shows E as "Workout D". Code letter D is the Core day (light core + walk, about 2x a week, never locks). Notes with workout "D" from before 2026-12-18 mean the core day. Exercises marked `off:1` are retired; keep their history, don't set weights for them. Logs with `skip: true` for a whole day mean Austin skipped that workout on purpose.
   - Body-weight days: exercises marked `m:"bw"` in the app are the travel versions of A, B and C (about 30 min, no gym). They count for that letter in the rotation but say nothing about gym weights. Don't change gym weights because of them.
3. Decide the changes, same spirit as the app's own rules (see `review()` in standalone/index.html):
   - Bottom of the range or 0 reps left: hold or drop ~10%. Top of the range with 3+ left: add one step (5 or 10 lb). Never more than 25% in a week (the checker refuses it).
   - Pain mentioned: nothing goes up for that body part; swap the exercise if it keeps hurting; suggest getting it checked if it's sharp or lasting.
   - Missing equipment: swap to the closest exercise for the same muscles with gear he does have (e.g. no cable machine -> chest-supported dumbbell row, dumbbell face pull / reverse fly, overhead dumbbell triceps extension). Swaps keep the same slot and day.
   - No lifting logged this week: don't change weights. Leave a short, kind coach note.
   - Every 6th week (or broad stalling) is a lighter week; the app already handles this, so don't double up.
4. Write `/tmp/wt-update.json` with only these fields:
   ```json
   {
     "weights": {"Exercise name": 55},
     "swaps": {"Original exercise name": {"n": "New exercise", "w0": 35, "st": 5, "why": "no cable machine", "c": "How to do it, one or two sentences."}},
     "coach": {"text": "Plain-words summary for Austin: what changed and why, 2-6 short lines."}
   }
   ```
   - `weights` keys are the names shown in the app (after swaps). Leave out exercises that don't change.
   - `swaps` is the full set of active swaps: copy the existing `plan.swaps` and add or remove entries. Remove a swap only if a note says the equipment is back.
   - Swaps can also set `s`, `lo`, `hi`, `bw: 1` (bodyweight) when the new exercise needs them.
   - The coach note shows on the site under "Weekly review". High-school level, no jargon, no em dashes.
5. `NODE_USE_ENV_PROXY=1 node fs.mjs check /tmp/wt-data.json /tmp/wt-update.json`, then `push /tmp/wt-update.json --dry-run`. Read the before/after plan and double-check every number against the logs. Fix and repeat if anything is off.
6. `NODE_USE_ENV_PROXY=1 node fs.mjs push /tmp/wt-update.json`. It saves a backup doc under `data/users/{uid}/lists/backups/` first and reads the plan back after.
7. Finish with a short summary for Austin: what changed, why, and anything he should know (pain, equipment, cardio minutes). If nothing was saved, say why.
