#!/bin/bash
# the self tests on the Colour Maximite 2 platform (cmm2, ARM Cortex-M7): built with cmm2build.js
# (a .app), run by cmm2run.py - the program's ARM code on the Unicorn CPU emulator with a stand-in
# for the firmware's services - and what it printed checked. Needs an ARM toolchain (clang and
# ld.lld, or the Arm GNU Toolchain: cmm2build.js) and python3 with unicorn (NTC_PYTHON can name
# the python).
# Left out: vb_test5, vb_test10, vb_test11 (their #asm is Z80) and ntc_test.
# One test by name: bash cmm2regress.sh vb_test4
cd "$(dirname "$0")"
P=../src/bas
PY=${NTC_PYTHON:-python3}
mkdir -p t/cmm2
fail=0
run() { # name expected-grep keys files...
  local n=$1 e=$2 k=$3; shift 3
  if ! node cmm2build.js "$@" --out=t/cmm2/$n.app >t/cmm2/$n.build 2>&1; then echo "FAIL $n (build)"; tail -5 t/cmm2/$n.build; fail=1; return; fi
  o=$(timeout 300 $PY cmm2run.py t/cmm2/$n.app --secs=${SECS:-60} --anykey ${MIPS:+--mips=$MIPS} ${k:+--keys=$k} 2>&1)
  if echo "$o" | grep -q "$e"; then echo "ok   $n"; else echo "FAIL $n"; echo "$o" | tail -4; fail=1; fi
}
want=${1:-}
t() { if [ -z "$want" ] || [ "$want" == "$1" ]; then run "$@"; fi; }
# vb_test with a slow clock (1 instruction a microsecond): its clock test wants a tick to pass
# during a 2000 turn loop
MIPS=1
t vb_test "64 tests, 0 failed" "" $P/vb_test.bas
MIPS=
t vb_test2 "30 tests, 0 failed" "" $P/vb_test2/Main.bas $P/vb_test2/Module2.bas
t vb_test3 "11 tests, 0 failed" "" $P/vb_test3.bas
t long "58 tests, 0 failed" "" $P/vb_test_long.bas
t vb_test4 "16 tests, 0 failed" "" $P/vb_test4.bas
t vb_test6 "22 tests, 0 failed" "" $P/vb_test6.bas
t vb_test7 "16 tests, 0 failed" "" $P/vb_test7.bas
t vb_test8 "5 tests, 0 failed" "" $P/vb_test8.bas
t vb_test9 "34 tests, 0 failed" "" $P/vb_test9.bas
t argfn "123040567080" "" argfn/Main.bas argfn/A2.cls
t class "x=12" "" $P/class_demo/Main.bas $P/class_demo/Counter.cls
t sieve "168 primes" "" $P/sieve.bas
# the rest of the library: the 68000 self test with its machine code in ARM
t self "154 tests, 0 failed" "" cmm2/self/Main.bas cmm2/self/Counter.cls
# the keywords no self test reaches: the whole transcript, the same on the X68000 and the FM Towns
t extra "^end" "" cmm2/Extra.bas
if [ -z "$want" ] || [ "$want" == extra ]; then
  if ! echo "$o" | grep -v "^\[ended" | diff -q - cmm2/Extra.txt >/dev/null; then echo "FAIL extra (not the expected text)"; echo "$o" | grep -v "^\[ended" | diff - cmm2/Extra.txt | head -6; fail=1; fi
fi
# typed text: the keys through the firmware's console
t guide "ANN!" 'Ann\n' $P/guide.bas
t keys "name Bob7 n21 k120 at ok" 'Bob7\n7\nx' cmm2/Main.bas
# the Memory and Keys classes (the runner holds z and the left Shift down)
if [ -z "$want" ] || [ "$want" == classes ]; then
  if node cmm2build.js cmm2/Classes.bas --out=t/cmm2/classes.app >t/cmm2/classes.build 2>&1; then
    o=$(timeout 300 $PY cmm2run.py t/cmm2/classes.app --secs=60 --held=122 --mods=8 --keys=x 2>&1 | tr '\n' ' ')
    if echo "$o" | grep -q "mem ok none ok key ok shift ok key? key120 end"; then echo "ok   classes"; else echo "FAIL classes"; echo "$o"; fail=1; fi
  else echo "FAIL classes (build)"; tail -5 t/cmm2/classes.build; fail=1; fi
fi
# the Graphics class (test/graphics/gfx.bas, the same on every platform): on the runner's 800 x 600
# page the frame, the two diagonals and the dot are 4385 pixels (the line drawn twice is gone)
if [ -z "$want" ] || [ "$want" == gfx ]; then
  if node cmm2build.js graphics/gfx.bas --out=t/cmm2/gfx.app >t/cmm2/gfx.build 2>&1; then
    o=$(timeout 300 $PY cmm2run.py t/cmm2/gfx.app --secs=60 --until=GFX800600 --pixels 2>&1 | tr '\n' ' ')
    if echo "$o" | grep -q "GFX800600 \[pixels: 4385\]"; then echo "ok   gfx"; else echo "FAIL gfx"; echo "$o"; fail=1; fi
  else echo "FAIL gfx (build)"; tail -5 t/cmm2/gfx.build; fail=1; fi
fi
if [ $fail == 0 ]; then echo "ALL PASS (cmm2)"; fi
