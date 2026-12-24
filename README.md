# Workout tracker

A phone-first workout tracker for a three-day full-body plan (Workouts A, B and C) plus cardio, with an optional light core day (Workout D) for off days. It shows the weight to use for each exercise, logs every set's weight and reps, and sets next time's weight from what you lifted. It also has a hold timer for timed exercises, a cardio log with a weekly goal and a day-by-day history.

Each build is a single HTML file with no build step and no dependencies. Fonts and icons load from Google Fonts.

## Two builds

| Folder | What it is | Where data is stored |
|---|---|---|
| `app/` | The exact source of the Claude artifact version | Claude's artifact storage when it runs inside Claude |
| `standalone/` | A copy labeled **Standalone** that runs in any browser | This browser's `localStorage` only, under keys that start with `wt-standalone:` |

### `app/index.html` (Claude artifact build)

This build needs Claude's artifact runtime. That runtime provides `claude.use("db")` and `claude.use("user")`, and the app stores each person's data privately under `data/users/<id>/`.

If you open it outside Claude, the runtime isn't there. The app then quietly falls back to `localStorage` with unprefixed keys (`lifts`, `cardio`, `notes` and `plan`). Use `standalone/` for running it outside Claude instead.

### `standalone/index.html` (browser-only build)

- Starts empty and never calls Claude's storage.
- Saves only to this browser, on the page's own web address. Clearing site data erases it, and nothing syncs between devices or browsers.
- Has no access to the Claude app's data, since that lives on Claude's servers.
- Behaves the same as the app build for the theme, plan, progression, Save, Finish and lock.

## Run it

Serve the folder over HTTP. Opening the file directly from disk works in most browsers, but a local server is more reliable.

```sh
python3 -m http.server 8000
# then open http://localhost:8000/standalone/
```

To start over in the standalone build, open your browser's developer tools and delete the `wt-standalone:` keys in Local Storage.

## How it works

1. **Rotation:** Workouts run in order A, B, C. Tapping **Finish & update plan** saves anything you typed in, sets next time's weights and locks that workout until the others are done. The card then turns into a confirmation: how many exercises were saved, next time's weights and anything not logged. Saving every exercise without tapping Finish doesn't lock the workout, but it counts as done the next day.
2. **Weights:** Log the weight you actually used. Changing a set's weight also fills it into the sets below that you haven't changed. A set you changed yourself keeps its weight and shows a dashed outline.
3. **Progression:** Below the rep range means drop about 10%. In range means keep the weight. Top of the range means add one step, and top of the range with 4 or more reps left means add two. Three workouts with no progress mean drop 10% and build back. Finish also holds weights steady if your note mentions pain or feeling run down, and plans a lighter week every 6th week.
4. **Opening screen:** The app always opens on your next workout in the rotation.
5. **Workout D:** A light core day (about 15 min, all bodyweight) to pair with a 30–45 min walk on an off day. It sits outside the A, B, C rotation, never locks and never changes your lifting weights. Log the walk in Cardio as **Walk**.

## Timers

Timed exercises have a **Start timer** button that fills in the set when it ends. Warmup and cooldown text is read by `timedSteps()`, which adds a timer button for each timed part ("5 min easy walk", "plank 30 sec each side"). Ranges use the low end. Rests and counts under 10 seconds don't get one.

## Settings

- **Workouts:** paste in a new workout, or remove any workout from the menus. Remove adds its id to `lists/off`. The workout and its past logs stay saved, days that used it become rest days, and **Add back** or Undo reverses it.
- **Week:** pick the workout for each weekday.
- **Theme:** 32 themes, 20 of them in the style of well-known apps (Google, IBM, Uber, GitHub, Notion, Superhuman, Linear, Apple, Spotify, Stripe, Strava and Duolingo). Every color on the page is a CSS variable. `THEMES` holds each theme's main colors, heading font and corner sizes, and `themeVars()` works out the shades in between. The pick is saved to `lists/plan/theme` and kept on the device so the next open starts in it. The replay check fails if a theme's text drops below a 4.5:1 contrast.

## Editing: one source

`app/index.html` is the source. `standalone/index.html` is the same file except two marked parts (`build:head` and `build:connect`, the page head and how it connects to storage). After editing `app/`, run `node tools/sync.mjs` to rebuild `standalone/`. CI fails if they drift.

## History is never deleted

- Every set is saved once and never changed. **Delete** in the app adds the log's id to `lists/hidden` and shows an Undo button. The log stays saved and stays in backups (marked `hidden: true`).
- Logs saved before days had their own `day` field get their day frozen once in `lists/plan/labels`, so changing exercises or days later can't move old workouts to another day.
- `firestore.rules` makes this hold on the server too: past lifts, cardio and notes can be added but not changed or deleted.

## Safety net

- **Export:** Settings has a **Data** page with **Download** and **Copy**. The file holds every lift log, cardio entry, note, custom workout, the removed list, the days lineup and the plan.
- **Daily backup:** a scheduled run saves all site data to a private repo every night with `tools/weekly-review/fs.mjs backup`, then writes the time with `fs.mjs stamp`. Settings > Data shows it as "Last backup". The backup refuses to overwrite itself if a lot of history suddenly vanished.
- **Replay:** `tools/replay/replay.mjs` loads a history file into `app/index.html` in a headless browser and checks that every screen opens, nothing in the history changes and every past log keeps its day. With `--base old.html` it also lists any weight or rule result that would change (the plan diff). Pull requests run it on `tools/replay/sample-data.json`. The real history is replayed in the private backup run, since this repo is public.

```sh
cd tools/replay && npm install --no-save playwright
node replay.mjs sample-data.json ../../app/index.html --base /path/to/old/index.html
```
