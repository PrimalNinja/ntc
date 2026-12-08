#!/bin/bash
# the self tests on the Zeal 8-bit Computer (zeal, Z80): built with zealbuild.js (a ROM image),
# run in the Zeal Native Emulator's headless build by zealrun.js - the machine starts from the
# image as it does from its flash ROM - and the text read back off the video board's picture.
# Then what is the platform's own: a program over 16K and one over 32K built round the window,
# the Interrupt hook, interrupt classes, the Memory class's pages (28: the 448K above the
# program's 64K), the keyboard (typed text, held keys, the cursor keys as a joystick), the
# screen's two text modes and its scroll.
# Needs sjasmplus and NTC_ZEAL (the Zeal-NativeEmulator folder, its headless build made:
# meson setup build-headless -Dfrontend=headless ; meson compile -C build-headless).
cd "$(dirname "$0")"
P=../src/bas
mkdir -p t/zeal
fail=0
go() { # name expected-grep typed files...: build and run, the screen's text in $o
  local n=$1 e=$2 k=$3; shift 3
  if [ -n "$k" ]; then o=$(timeout 900 node zealrun.js "$1" "$k" "${@:2}" 2>&1); else o=$(timeout 900 node zealrun.js "$@" 2>&1); fi
  echo "$o" | tr '\n' ' ' | grep -q "$e"
}
run() { # name expected-grep typed files...
  local n=$1
  if go "$@"; then echo "ok   $n"; else echo "FAIL $n"; echo "$o" | tail -4; fail=1; fi
}
cpy() { cp "$1" t/zeal/$2; }
run vb_test "64 tests, 0 failed" "" $P/vb_test.bas
run vb_test2 "30 tests, 0 failed" "" $P/vb_test2/Main.bas $P/vb_test2/Module2.bas
run vb_test3 "11 tests, 0 failed" "" $P/vb_test3.bas
run long "58 tests, 0 failed" "" $P/vb_test_long.bas
run vb_test4 "16 tests, 0 failed" "" $P/vb_test4.bas
run vb_test5 "18 tests, 0 failed" "" $P/vb_test5/Main.bas $P/vb_test5/Pool.cls
run vb_test6 "22 tests, 0 failed" "" $P/vb_test6.bas
run vb_test7 "16 tests, 0 failed" "" $P/vb_test7.bas
run vb_test8 "5 tests, 0 failed" "" $P/vb_test8.bas
run vb_test9 "34 tests, 0 failed" "" $P/vb_test9.bas
run vb_test10 "33 tests, 0 failed" "" $P/vb_test10/Main.bas $P/vb_test10/Bag.cls
run vb_test11 "17 tests, 0 failed" "" $P/vb_test11.bas
run argfn "123040567080" "" argfn/Main.bas argfn/A2.cls
run class "x=12" "" $P/class_demo/Main.bas $P/class_demo/Counter.cls
run sieve "168 primes" "" $P/sieve.bas
run sieve-turbo "168 primes" "" $P/sieve.bas --turbo
# typed text: the PS/2 keyboard (its scan codes at the interrupt, shifted keys)
run ntc_test "36 tests, 0 failed" 'Bob{ENTER}{2}7{ENTER}{2}x' $P/ntc_test.bas
run guide "ANN!" 'Ann{ENTER}' $P/guide.bas
run keys "name Bob7 n21 k120 at ok" 'Bob7{ENTER}{2}7{ENTER}{2}x' x68/Main.bas
run keys-turbo "name Bob7 n21 k120 at ok" 'Bob7{ENTER}{2}7{ENTER}{2}x' x68/Main.bas --turbo
# the keywords no self test reaches: the whole screen, the same text as the FM Towns'
# (Locate puts "at" at its place on the screen, where the Towns' transcript has it at a line's start)
go extra "zone two three *at end" "" towns/Extra.bas
if [ "$(echo "$o" | sed 's/^ *at$/at/' | grep -v '^$')" == "$(cat towns/Extra.txt)" ]; then echo "ok   extra"; else echo "FAIL extra (not the expected text)"; echo "$o" | sed 's/^ *at$/at/' | grep -v '^$' | diff - towns/Extra.txt | head -6; fail=1; fi

# the Interrupt hook and interrupt classes (the frame interrupt)
cpy hook.bas hook.bas
if go hook "hook ran" "" t/zeal/hook.bas && [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook"; else echo "FAIL hook"; echo "$o" | tail -3; fail=1; fi
run "interrupt classes (60 a second, 10 a second, every frame)" "sixty-1-1 ten-1-1 frames-1 ten<sixty -1 done" "" zeal/isl/Main.bas zeal/isl/Sixty.cls zeal/isl/Ten.cls zeal/isl/Frames.cls

# long programs: 26K, and 45K built round the window with the Memory class's pages
python3 - <<'PY'
def prog(pages):
    lines = []
    if pages:
        lines += ['Option Memory Reserved &H4000, &H4000', 'Option Memory Heap Pages']
    lines += ['Dim n As Integer']
    lines += ['Part%d' % s for s in range(9)]
    lines += ['Print "sum "; n']
    if pages:
        lines += ['Print "pages"; Memory.Pages(); " free"; Memory.FreePages()']
    lines += ['End']
    k = 0
    for s in range(9):
        lines.append('Sub Part%d()' % s)
        for i in range(100):
            lines.append('  n = n + %d : If n > 30000 Then n = n - 30000' % (k * 7 % 100 + 1))
            k += 1
        lines += ['  Print "part %d "; n' % s, 'End Sub']
    return '\n'.join(lines) + '\n'
open('t/zeal/two.bas', 'w').write(prog(False))
open('t/zeal/three.bas', 'w').write(prog(True))
PY
run "a 26K program (two 16K parts copied from the ROM)" "part 8 15450 sum 15450" "" t/zeal/two.bas
run "a 45K program round the window (three parts), pages" "part 8 15450 sum 15450 pages29 free29" "" t/zeal/three.bas

# the Memory class: the CPC's own test, 29 pages (its answers are the CPC 576K's but for the RAM's size)
{ printf 'Option Memory Heap Pages 33\n'; cat mem_t.bas; } > t/zeal/mem.bas
go mem "done" "" t/zeal/mem.bas
if [ "$o" == "$(cat ref/mem_zeal.txt)" ]; then echo "ok   memory: the CPC's test on the 512K (29 pages, 7 banks)"; else echo "FAIL memory"; echo "$o" | diff - ref/mem_zeal.txt | head -6; fail=1; fi

# the classes: System, Memory (every page marked and read back), StdIO's colours, Keys
T="plat ZEAL hz60 own32333435 none-1 pages29 free29 ram512 banks7 taken29 bad0 free0 win33 alloc0-1 page-1 word12345 ticks-1 yellow on blue col15 row8 of8040 joy0 key0"
run "classes: a key held (Q)" "$T joy0 key-1 end" '{+Q}{3}{-Q}' zeal/Classes.bas --wait=40
run "classes: the cursor keys and Space as the joystick (up, right, fire: 41)" "$T joy41 key0 end" '{+UP}{+RIGHT}{+SPACE}{3}{-UP}{-RIGHT}{-SPACE}' zeal/Classes.bas --wait=40

# the screen: 80 x 40, a full line, the scroll, Locate; Mode 1's 40 x 20
go mode "end" "" zeal/Mode.bas
if [ "$o" == "$(cat ref/zeal_mode.txt)" ]; then echo "ok   the screen: 80 x 40, a full line, its scroll, Locate"; else echo "FAIL the screen (80 x 40)"; echo "$o" | diff - ref/zeal_mode.txt | head -8; fail=1; fi
go mode40 "last" "" zeal/Mode40.bas
if [ "$o" == "$(cat ref/zeal_mode40.txt)" ]; then echo "ok   the screen: Mode 1 (40 x 20), its scroll, Locate"; else echo "FAIL the screen (40 x 20)"; echo "$o" | diff - ref/zeal_mode40.txt | head -8; fail=1; fi
# Turbo: keys pressed and let go while the program is busy and asks for none (a waiting scan
# code is taken at every branch: the keyboard sends each once) - A let go again, D still held
run "turbo: keys while busy (A pressed and let go, D held, S pressed and let go)" "go a0 d-1 end" '{6}{+A}{2}{-A}{1}{+D}{2}{+S}{1}{-S}' zealos/TurboKeys.bas --t=150
if [ $fail == 0 ]; then echo "ALL PASS (zeal)"; else echo "SOME FAILED (zeal)"; fi
