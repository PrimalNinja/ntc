#!/bin/bash
# the self tests as Zeal 8-bit OS programs (zealos, Z80): each built with zealbuild.js
# --platform=zealos, put on the machine's host drive (H:), run from the OS's shell in the Zeal
# Native Emulator by zealosrun.js, and its text read back off the video board's picture.
# Then what is the platform's own: typed text and held keys (the program's own keyboard
# interrupt while it runs), the Interrupt hook and interrupt classes (its frame interrupt),
# the screen through the OS's video driver, files (FileSystem), the command line, the Memory
# class's pages (the OS's palloc), and the shell taking keys again afterwards. The Graphics class
# is in gfxregress.sh.
# Needs sjasmplus, NTC_ZEAL (the Zeal-NativeEmulator folder, its headless build made) and
# NTC_ZEALOS (Zeal 8-bit OS's ROM image: node ../tools/zealos/zosbuild.js --src=Zeal-8-bit-OS
# makes zosbuild/zos.rom from the OS's source with sjasmplus).
cd "$(dirname "$0")"
P=../src/bas
mkdir -p t/zealos
fail=0
go() { # name expected-grep typed files...: build and run, the screen's text in $o
  local n=$1 e=$2 k=$3; shift 3
  if [ -n "$k" ]; then o=$(timeout 900 node zealosrun.js "$1" "$k" "${@:2}" 2>&1); else o=$(timeout 900 node zealosrun.js "$@" 2>&1); fi
  echo "$o" | tr '\n' ' ' | grep -q "$e"
}
run() { # name expected-grep typed files...
  local n=$1
  if go "$@"; then echo "ok   $n"; else echo "FAIL $n"; echo "$o" | tail -4; fail=1; fi
}
cpy() { cp "$1" t/zealos/$2; }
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
# typed text: the PS/2 keyboard (the program's own interrupt reads its scan codes; shifted keys)
run ntc_test "36 tests, 0 failed" 'Bob{ENTER}{2}7{ENTER}{2}x' $P/ntc_test.bas
run guide "ANN!" 'Ann{ENTER}' $P/guide.bas
run keys "name Bob7 n21 k120 at ok" 'Bob7{ENTER}{2}7{ENTER}{2}x' x68/Main.bas
run keys-turbo "name Bob7 n21 k120 at ok" 'Bob7{ENTER}{2}7{ENTER}{2}x' x68/Main.bas --turbo

# the Interrupt hook and interrupt classes (the frame interrupt)
cpy hook.bas hook.bas
if go hook "hook ran" "" t/zealos/hook.bas && [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook"; else echo "FAIL hook"; echo "$o" | tail -3; fail=1; fi
run "interrupt classes (60 a second, 10 a second, every frame)" "sixty-1-1 ten-1-1 frames-1 ten<sixty -1 done" "" zeal/isl/Main.bas zeal/isl/Sixty.cls zeal/isl/Ten.cls zeal/isl/Frames.cls

# a long program: 26K (the OS loads it whole)
python3 - <<'PY'
lines = ['Dim n As Integer'] + ['Part%d' % s for s in range(9)] + ['Print "sum "; n', 'End']
k = 0
for s in range(9):
    lines.append('Sub Part%d()' % s)
    for i in range(100):
        lines.append('  n = n + %d : If n > 30000 Then n = n - 30000' % (k * 7 % 100 + 1))
        k += 1
    lines += ['  Print "part %d "; n' % s, 'End Sub']
open('t/zealos/two.bas', 'w').write('\n'.join(lines) + '\n')
PY
run "a 26K program" "part 8 15450 sum 15450" "" t/zealos/two.bas

# the classes: System, StdIO's colours and cursor through the OS's driver, Keys
T="plat ZEALOS hz60 ticks-1 yellow on blue col15 row-1 of8040 joy0 key0"
run "classes: a key held (Q)" "$T joy0 key-1 end" '{+Q}{3}{-Q}' zealos/Classes.bas --wait=20
run "classes: the cursor keys and Space as the joystick (up, right, fire: 41)" "$T joy41 key0 end" '{+UP}{+RIGHT}{+SPACE}{3}{-UP}{-RIGHT}{-SPACE}' zealos/Classes.bas --wait=20

# files through the OS's calls (the host's folder as drive H:), the command line
go files "end" "" zealos/Files.bas --t=300
if [ "$o" == "$(cat ref/zealos_files.txt)" ]; then echo "ok   FileSystem: whole files, a block over a page's edge, lines, Seek, Eof, the folder, the disks"; else echo "FAIL FileSystem"; echo "$o" | diff - ref/zealos_files.txt | head -8; fail=1; fi
printf 'Print "["; System.CommandLine(); "]"; System.HasCapability("FILES"); System.HasCapability("COMMANDLINE")\n' > t/zealos/arg.bas
run "the command line" "\[level 2 fast\]-1-1" "" t/zealos/arg.bas "--args=level 2 fast"

# the Memory class: the CPC's own test on the pages the OS gives (24: 6 banks of 64K, and the
# program's own #4000-#7FFF); a 45K program in pages; then the pages are the OS's again
{ printf 'Option Memory Heap Pages 33\n'; sed 's/&H3000/\&HF800/g' mem_t.bas; } > t/zealos/mem.bas
go mem "done" "" t/zealos/mem.bas --t=300
if [ "$o" == "$(cat ref/mem_zealos.txt)" ]; then echo "ok   memory: the CPC's test on the OS's pages (25 pages, 6 banks)"; else echo "FAIL memory"; echo "$o" | diff - ref/mem_zealos.txt | head -6; fail=1; fi
printf 'Option Memory Heap Pages\nDim a As Integer, b As Integer\na = Memory.FreePages()\nPrint "first"; a > 20\n' > t/zealos/pg.bas
go twice "first-1" '{20}h:/t.bin{ENTER}' t/zealos/pg.bas --all
if [ "$(echo "$o" | grep -c '^first-1$')" == "2" ]; then echo "ok   memory: the pages given back at the end (the program run twice gets them again)"; else echo "FAIL memory: pages given back"; echo "$o" | tail -5; fail=1; fi

# the shell afterwards: the OS has its keyboard back (a command typed after the program ends)
go after "sum 15450" '{30}echo back{ENTER}' t/zealos/two.bas --all
if echo "$o" | grep -q "^back$"; then echo "ok   the shell takes keys again after the program"; else echo "FAIL the shell after the program"; echo "$o" | tail -4; fail=1; fi
# Turbo: keys pressed and let go while the program is busy and asks for none (a waiting scan
# code is taken at every branch: the keyboard sends each once) - A let go again, D still held
run "turbo: keys while busy (A pressed and let go, D held, S pressed and let go)" "go a0 d-1 end" '{6}{+A}{2}{-A}{1}{+D}{2}{+S}{1}{-S}' zealos/TurboKeys.bas --t=150

# the hardware classes: Vdp (tiles, sprites, colours, its memory read back), Psg, Pcm, Pad,
# Stream (a file played through the sample voice), Loader (a file into memory) - files in H:
mkdir -p t/zealos/hw/h
python3 -c "
open('t/zealos/hw/h/DATA.BIN','wb').write(bytes((i*7)&255 for i in range(3000)))
open('t/zealos/hw/h/TUNE.MUS','wb').write(bytes((i*3)&255 for i in range(6000)))"
o=$(timeout 900 node zealosrun.js zealos/Hw.bas --keep=t/zealos/hw --cd --t=260 2>&1 | tail -16)
if [ "$o" == "$(cat ref/zealos_hw.txt)" ]; then echo "ok   Vdp, Psg, Pcm, Pad, Stream, Loader"; else echo "FAIL the hardware classes"; echo "$o" | diff - ref/zealos_hw.txt | head -6; fail=1; fi

# Option Page: the pages example (four page files beside the program, read into RAM pages the
# first time each is called); then the same program running where the OS loads it (Option Org
# &H4020: 48K, #4000-#7FFF also the pages' window), in Turbo
run "Option Page: page files (MAIN.001 ...)" "Level 2: score 114, stars here 1 .*Final score 128" "" zealos/pages/Main.bas zealos/pages/*.cls --cd
mkdir -p t/zealos/po
cp zealos/pages/*.cls t/zealos/po/
{ printf 'Option Org &H4020\nOption Memory Paged 1, &H4000, &H4000\nOption Memory Safe &H8000, &H7E00\n'; cat zealos/pages/Main.bas; } > t/zealos/po/Main.bas
run "Option Page with Option Org &H4020 (the program in place, 48K), turbo" "Level 2: score 114, stars here 1 .*Final score 128" "" t/zealos/po/Main.bas t/zealos/po/*.cls --cd --turbo
if [ $fail == 0 ]; then echo "ALL PASS (zealos)"; else echo "SOME FAILED (zealos)"; fi
