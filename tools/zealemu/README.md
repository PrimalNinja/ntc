# zealemu - the Zeal emulator NTC's Zeal tests run on

The Zeal Native Emulator (https://github.com/Zeal8bit/Zeal-NativeEmulator), its headless build,
with a small patch. `test/zealrun.js`, `test/zealregress.sh`, `test/zealosregress.sh`,
`test/gfxregress.sh` and CyborgOS's `tools/regress/zealregress.js` use it.

## What is here

- `zeal-emu.patch` - the changes, against upstream commit
  `d452b134a82ef8e3b12ddc80649255ac57325f00` (29 November 2026). Five files under `hw/`.
- `build.sh` - gets that commit, puts the patch on, builds the headless program.
- `zeal-headless` - the program as built here (Linux x86-64, 1.2 MB).

## What the patch adds

Nothing changes unless one of these is set in the environment:

- `ZEAL_RAMFILL=1` - RAM starts with mixed bytes instead of all 0, as a real board powers on.
- `ZEAL_KBLOG=file` - each key code and where the Z80 was; a code lost before it was read is marked.
- `ZEAL_SNDLOG=file` - writes to the sound registers.
- `ZEAL_VBLOG=file` - the video board's frame events.
- `ZEAL_PROF=file` (`ZEAL_PROF0`, `ZEAL_PROF1`: from and to, in cycles) - cycles by PC and by SP.
- `ZEAL_LAT=n` - reports an interrupt that waited more than n cycles.

## Build

```
bash tools/zealemu/build.sh [FOLDER]
```

Needs git, meson, ninja and a C compiler. FOLDER defaults to `zeal-emu`.

## Run

```
export NTC_ZEAL=FOLDER
node test/zealrun.js Main.bas
```

`zealrun.js` looks for `FOLDER/build-headless/zeal-headless`. `NTC_ZEALEMU` names the program
itself instead (the copy here: `NTC_ZEALEMU=tools/zealemu/zeal-headless`).

© 2026 Cyborg Unicorn Pty Ltd - MIT License (the script and the patch; the emulator is its authors').
