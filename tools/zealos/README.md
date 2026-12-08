# zealos - Zeal 8-bit OS built with sjasmplus

Zeal 8-bit OS (https://github.com/Zeal8bit/Zeal-8-bit-OS) is written for z88dk's assembler. These
two tools build it with sjasmplus, so z88dk is not needed. NTC's `zealos` tests boot the ROM
image they make (`NTC_ZEALOS`); CyborgOS's `tools/zealslot/build.js` uses `zos2sj.js` too.

## What is here

- `zos2sj.js` - Zeal 8-bit OS's source (or a program written for its SDK) turned into one source
  file sjasmplus assembles.
- `zosbuild.js` - the whole OS: the kernel, the shell (init.bin), the romdisk and the ROM image.

## Build

Nothing to build. Needs node, sjasmplus (on the PATH, or `SJASMPLUS` naming it) and a copy of
the Zeal-8-bit-OS source.

## Run

```
node tools/zealos/zosbuild.js --src=Zeal-8-bit-OS --out=zosbuild
export NTC_ZEALOS=zosbuild/zos.rom
bash test/zealosregress.sh
```

Every option is listed at the top of each file.

© 2026 Cyborg Unicorn Pty Ltd - MIT License (the tools; Zeal 8-bit OS is its authors', Apache 2.0).
