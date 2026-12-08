#!/bin/bash
# build.sh - the Zeal Native Emulator (headless) with NTC's test patch, for test/zealrun.js.
#   bash tools/zealemu/build.sh [FOLDER]      (FOLDER: where it is put; default ./zeal-emu)
# Upstream: https://github.com/Zeal8bit/Zeal-NativeEmulator at commit
# d452b134a82ef8e3b12ddc80649255ac57325f00 (29 November 2026). Needs git, meson, ninja, a C compiler.
# Then: export NTC_ZEAL=FOLDER (zealrun.js looks for FOLDER/build-headless/zeal-headless).
# © 2026 Cyborg Unicorn Pty Ltd - MIT License (this script and the patch; the emulator is its authors')
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-zeal-emu}
[ -d "$OUT/.git" ] || git clone https://github.com/Zeal8bit/Zeal-NativeEmulator.git "$OUT"
cd "$OUT"
git checkout -q d452b134a82ef8e3b12ddc80649255ac57325f00
git checkout -q -- hw
patch -p1 < "$HERE/zeal-emu.patch"
[ -d build-headless ] || meson setup build-headless -Dfrontend=headless
meson compile -C build-headless
ls -l build-headless/zeal-headless
