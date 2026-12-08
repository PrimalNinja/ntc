# dropcheck - the check before a zip of the repo is handed over

A zip of this repo replaces the whole working copy. A file left out of it is a file deleted.
`check.js` stops that, and stops old built files going out as new.

## What it does

- Lists every file that is in an earlier zip and not in this tree (the zips' top folder is
  dropped, so the name of that folder does not matter).
- Lists every file under `build/`, `hosted/` and `test/out/` written before this drop's build started.
- A name in the allow file is reported as known instead of stopping the check.

## Build

Nothing to build. Needs node.

## Run

```
node tools/dropcheck/check.js --since=2026-12-08T19:30:00+11:00 --built=build,hosted,test/out --allow=tools/dropcheck/known.txt ../old/ntc-202612081439.zip ../old/ntc20261128-1333.zip
```

- `--since=TIME` - when this drop's build started.
- `--built=build,hosted,test/out` - the built folders (the default is build,cards: name them for NTC).
- `--allow=FILE` - `known.txt`: one name a line, `#` starts a comment. Files gone on purpose, with
  the reason beside each.
- Exit status 0: nothing to look at. 1: stop, do not zip.

© 2026 Cyborg Unicorn Pty Ltd - MIT License
