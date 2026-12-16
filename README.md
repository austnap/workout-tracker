# Workout tracker

A phone-first workout tracker for a three-day full-body plan (Workouts A, B and C) plus cardio, with an optional light core day (Workout D) for off days. It shows the weight to use for each exercise, logs every set's weight and reps, and sets next time's weight from what you lifted. It also has a rest timer, a cardio log with a weekly goal and a day-by-day history.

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

1. **Rotation:** Workouts run in order A, B, C. Tapping **Finish & update plan** saves anything you typed in, sets next time's weights and locks that workout until the other two are done. Saving every exercise without tapping Finish doesn't lock the workout, but it counts as done the next day.
2. **Weights:** Log the weight you actually used. Changing a set's weight also fills it into the sets below that you haven't changed. A set you changed yourself keeps its weight and shows a dashed outline.
3. **Progression:** Below the rep range means drop about 10%. In range means keep the weight. Top of the range means add one step, and top of the range with 4 or more reps left means add two. Three workouts with no progress mean drop 10% and build back. Finish also holds weights steady if your note mentions pain or feeling run down, and plans a lighter week every 6th week.
4. **Opening screen:** The app always opens on your next workout in the rotation.
5. **Workout D:** A light core day (about 15 min, all bodyweight) to pair with a 30–45 min walk on an off day. It sits outside the A, B, C rotation, never locks and never changes your lifting weights. Log the walk in Cardio as **Walk**.
