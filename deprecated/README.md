# deprecated - the ROM library targets (cpcrom, cpcminrom, cpcfwrom)

Retired on 8 December 2026 (Julian). This folder is local only: it was sent once, as
`ntc-deprecated-<timestamp>.zip`, and no NTC or CyborgOS drop carries it or the files in it.

## What was retired

NTC's three ROM library targets: `cpc`, `cpcmin` and `cpcfw` built with the keyword library in an
expansion ROM instead of in the program (`Option Library ROM`, the IDE's Library: in ROM,
`--library=rom`). The ROMs: NTCCPC.ROM (cpc), NTCMIN.ROM (cpcmin), NTCFW.ROM (cpcfw).

## Why

Julian's instruction of 8 December 2026. It came up when CyborgOS's build/cpcfwrom/CYBORGOS.ASM
could not be built again: today's CyborgOS source does not compile with the ROM library (Hyp.cls
leaves its second half out under `NTC_LIBRARY_ROM` and Main.bas calls it; with that half put in,
NTC stops with "the cpcfw ROM has no mem_count, mem_tend, mem_tport, mem_ttype"). The targets
are commented out, not deleted, so they can come back.

## What is here

- `rom/` - NTCCPC, NTCMIN, NTCFW: `.ROM`, `.ASM`, `.sym`. Built one last time by `test/genrom.js`
  from NTC build 20261208-6 (8 December 2026); each .ROM is 16512 bytes, byte for byte what
  build/rom held. The .sym files are sjasmplus's, from assembling each .ASM (the ROM it makes
  compared equal).
- `build/cpcrom`, `build/cpcminrom`, `build/cpcfwrom` - the examples and self tests built for
  the three targets by `test/genbuild.js` (NTC build 20261208-6), moved here from NTC's build/.
- `build/dsk/` - cpcrom.dsk, cpcromtest.dsk, cpcminrom.dsk, cpcminromtest.dsk, cpcfwrom.dsk,
  cpcfwromtest.dsk: their discs (`test/gendsk.sh`, NTC build 20261208-6), moved from build/dsk.
- `test/out/` - cpc_rom, cpc_turbo_rom, cpcmin_rom, cpcmin_turbo_rom, cpcfw_rom, cpcfw_turbo_rom:
  the regression's output for `--library=rom` (NTC build 20261208-6), moved from test/out.
- `cyborg-os/build/cpcfwrom/CYBORGOS.ASM` - CyborgOS compiled with the ROM library, moved from
  CyborgOS's build/cpcfwrom. Built 18 October 2026 and not since; today's CyborgOS source does not
  compile this way.

## Bringing them back

Everything that built or selected them is marked `DEPRECATED 20261208 - ROM library targets`
(each block ends `END DEPRECATED 20261208 - ROM library targets`). Search NTC for the marker:

- `src/js/ntc_compiler.js` - the test that refuses Library: ROM (and the line it replaces),
  `Option Library ROM`, and the stop at the top of `ntcRomAsm` (the ROM builder). The rest of the
  ROM library code is untouched and simply not reached.
- `src/ntc.html` - the "in ROM (CPC)" choice of the Library list.
- `test/genrom.js` - the whole file, every line commented out.
- `test/genbuild.js`, `test/gendsk.sh` - the three targets in the platform lists.
- `test/regress.sh` - 15 blocks: the ROM builds, the ROM registry check, the ROM tests and the
  keyword ROM sets.
- `tools/ntccheck/romwhy.js` - a note only.
- `docs/` and `README.md` - the notice under each ROM heading.

Then: `node test/genrom.js cpc`, `cpcmin`, `cpcfw` (the ROMs must come out as the ones in `rom/`),
`node test/gen.js`, `node test/genbuild.js`, `bash test/gendsk.sh`, `bash test/regress.sh`.

© 2026 Cyborg Unicorn Pty Ltd - MIT License
