#!/bin/bash
# regression: every program in both modes on the CPC, then on the host platforms (test,
# cpcfw, cpm), then the platform classes (needs python3 + z80 module, sjasmplus, node + acorn)
cd "$(dirname "$0")"
P=../src/bas
fail=0
mkdir -p t/m2 t/cls t/ex
# DEPRECATED 20261208 - ROM library targets
# # the keyword library ROMs (Library: ROM tests below) - build/rom/ is made by genrom.js; a fresh
# # tree has none yet
# for pl in cpc:NTCCPC cpcmin:NTCMIN cpcfw:NTCFW; do [ -f ../build/rom/${pl#*:}.ROM ] || node genrom.js ${pl%%:*} > /dev/null 2>&1; done
# END DEPRECATED 20261208 - ROM library targets
# DEPRECATED 20261210 - cpcmin: the target is retired. Every test that ran on cpcmin runs on cpcfw now (or on cpc
# where it was NTC's own screen or interrupt handler that was tested); in a list of platforms that had both, cpcmin is
# out. The file as it was is deprecated/test/regress-20261209-1.sh (sent once in ntc-deprecated-<timestamp>.zip).
check() { # name expected-grep output - and the program must have ended (not waiting for a key)
  if echo "$3" | grep -q "$2" && echo "$3" | grep -q "^--- halted"; then echo "ok   $1"; else echo "FAIL $1"; echo "$3" | tail -5; fail=1; fi
}
# the small test programs (hook, for, gs ... wrap) are built for every platform and mode: each
# build in a folder of its own, out/PLATFORM[_turbo][_rom] (the .asm, .bin, .sym side by side
# to compare), the .bas copied there for the run and taken away after
outd() { # platform mode: the folder
  local d=out/$1; case "$2" in *turbo*) d=${d}_turbo;; esac; case "$2" in *library=rom*) d=${d}_rom;; esac
  mkdir -p $d; echo $d
}
# Interrupt hook: normal mode only (turbo has no interrupts)
d=$(outd cpc ""); cp hook.bas $d/
o=$(timeout 60 python3 cpcrun.py $d/hook.bas '' 2>&1 | grep -v "^--- "); rm -f $d/hook.bas
if [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook normal"; else echo "FAIL hook normal"; fail=1; fi
for m in --turbo ""; do
  mn=${m:-normal}
  cp $P/vb_test.bas t/vb.bas; o=$(timeout 100 python3 cpcrun.py t/vb.bas 'x' $m 2>&1); check "vb_test $mn" "64 tests, 0 failed" "$o"
  cp $P/ntc_test.bas t/old.bas; o=$(timeout 100 python3 cpcrun.py t/old.bas 'Bob\n7\nx' $m 2>&1); check "ntc_test $mn" "36 tests, 0 failed" "$o"
  cp $P/vb_test2/*.bas t/m2/; o=$(timeout 100 python3 cpcrun.py t/m2/Main.bas 'x' t/m2/Module2.bas $m 2>&1); check "vb_test2 $mn" "30 tests, 0 failed" "$o"
  cp $P/vb_test3.bas t/v3.bas; o=$(timeout 100 python3 cpcrun.py t/v3.bas '~x' $m 2>&1); check "vb_test3 $mn" "11 tests, 0 failed" "$o"
  cp $P/vb_test_long.bas t/lg.bas; o=$(timeout 200 python3 cpcrun.py t/lg.bas 'x' $m 2>&1); check "long $mn" "58 tests, 0 failed" "$o"
  cp $P/vb_test4.bas t/v4.bas; o=$(timeout 200 python3 cpcrun.py t/v4.bas 'x' $m 2>&1); check "vb_test4 $mn" "16 tests, 0 failed" "$o"
  mkdir -p t/v5; cp $P/vb_test5/* t/v5/; o=$(timeout 200 python3 cpcrun.py t/v5/Main.bas 'x' t/v5/Pool.cls $m 2>&1); check "vb_test5 $mn" "18 tests, 0 failed" "$o"
  cp $P/vb_test6.bas t/v6.bas; o=$(timeout 200 python3 cpcrun.py t/v6.bas 'x' $m 2>&1); check "vb_test6 $mn" "22 tests, 0 failed" "$o"
  cp $P/vb_test7.bas t/v7.bas; o=$(timeout 200 python3 cpcrun.py t/v7.bas 'x' $m 2>&1); check "vb_test7 $mn" "16 tests, 0 failed" "$o"
  cp $P/vb_test8.bas t/v8.bas; o=$(timeout 200 python3 cpcrun.py t/v8.bas 'x' $m 2>&1); check "vb_test8 $mn" "5 tests, 0 failed" "$o"
  cp $P/vb_test11.bas t/v11.bas; o=$(timeout 200 python3 cpcrun.py t/v11.bas 'x' $m 2>&1); check "vb_test11 $mn" "17 tests, 0 failed" "$o"
  cp $P/vb_test12.bas t/v12.bas; o=$(timeout 200 python3 cpcrun.py t/v12.bas 'abcdefgh\nx' $m 2>&1); check "vb_test12 $mn" "33 tests, 0 failed" "$o"
  cp $P/vb_test9.bas t/v9.bas; o=$(timeout 200 python3 cpcrun.py t/v9.bas 'x' $m 2>&1); check "vb_test9 $mn" "34 tests, 0 failed" "$o"
  mkdir -p t/v10; cp $P/vb_test10/* t/v10/; o=$(timeout 200 python3 cpcrun.py t/v10/Main.bas 'x' t/v10/Bag.cls $m 2>&1); check "vb_test10 $mn" "33 tests, 0 failed" "$o"
  mkdir -p t/argfn; cp argfn/*.bas argfn/*.cls t/argfn/; o=$(timeout 100 python3 cpcrun.py t/argfn/Main.bas 'x' t/argfn/A2.cls $m 2>&1); o="$(echo "$o" | grep -v "^---" | head -3 | tr "\n" "/")"$'\n'"$(echo "$o" | grep "^--- halted")"; check "fn args $mn" "^123040567080/12345678/123040567080/" "$o"
  cp $P/class_demo/* t/cls/; o=$(timeout 100 python3 cpcrun.py t/cls/Main.bas 'x' t/cls/Counter.cls $m 2>&1); check "class $mn" "x=12" "$o"
  cp $P/sieve.bas t/ex/; o=$(timeout 100 python3 cpcrun.py t/ex/sieve.bas 'x' $m 2>&1); check "sieve $mn" "168 primes" "$o"
  cp $P/shellsort.bas t/ex/; o=$(timeout 100 python3 cpcrun.py t/ex/shellsort.bas '300\ntnx' $m 2>&1); check "shellsort $mn" "^6 8 9 26 26 31 34 34 34 35" "$o"
  cp $P/sievetime.bas t/ex/; o=$(timeout 200 python3 cpcrun.py t/ex/sievetime.bas '1\ntnx' $m 2>&1); check "sievetime $mn" "1007 primes below 8000" "$o"
  cp $P/guide.bas t/ex/; o=$(timeout 100 python3 cpcrun.py t/ex/guide.bas 'Ann\nx' $m 2>&1); check "guide $mn" "ANN!" "$o"
  for f in for gs gs2 scr0 scr2 diag1 diag2 vbprint cmptext tiny wrap; do
    d=$(outd cpc "$m"); cp $f.bas $d/
    o=$(timeout 40 python3 cpcrun.py $d/$f.bas '' $m 2>&1 | grep -v "^--- "); rm -f $d/$f.bas
    if [ "$o" == "$(cat ref/$f.txt)" ]; then echo "ok   $f $mn"; else echo "FAIL $f $mn"; fail=1; fi
  done
done
# the same programs on the host platforms (test harness console, CPC firmware, CP/M)
host() { # platform mode
  pl=$1; m=$2; mn="$pl ${m:-normal}"; R="timeout 200 python3 ntcrun.py"
  cp $P/vb_test.bas t/vb.bas; check "vb_test $mn" "64 tests, 0 failed" "$($R t/vb.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/ntc_test.bas t/old.bas; check "ntc_test $mn" "36 tests, 0 failed" "$($R t/old.bas 'Bob\n7\nx' --platform=$pl $m 2>&1)"
  cp $P/vb_test2/*.bas t/m2/; check "vb_test2 $mn" "30 tests, 0 failed" "$($R t/m2/Main.bas 'x' t/m2/Module2.bas --platform=$pl $m 2>&1)"
  cp $P/vb_test3.bas t/v3.bas; check "vb_test3 $mn" "11 tests, 0 failed" "$($R t/v3.bas '~x' --platform=$pl $m 2>&1)"
  cp $P/vb_test_long.bas t/lg.bas; check "long $mn" "58 tests, 0 failed" "$($R t/lg.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/vb_test4.bas t/v4.bas; check "vb_test4 $mn" "16 tests, 0 failed" "$($R t/v4.bas 'x' --platform=$pl $m 2>&1)"
  mkdir -p t/v5; cp $P/vb_test5/* t/v5/; check "vb_test5 $mn" "18 tests, 0 failed" "$($R t/v5/Main.bas 'x' t/v5/Pool.cls --platform=$pl $m 2>&1)"
  cp $P/vb_test6.bas t/v6.bas; check "vb_test6 $mn" "22 tests, 0 failed" "$($R t/v6.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/vb_test7.bas t/v7.bas; check "vb_test7 $mn" "16 tests, 0 failed" "$($R t/v7.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/vb_test8.bas t/v8.bas; check "vb_test8 $mn" "5 tests, 0 failed" "$($R t/v8.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/vb_test9.bas t/v9.bas; check "vb_test9 $mn" "34 tests, 0 failed" "$($R t/v9.bas 'x' --platform=$pl $m 2>&1)"
  mkdir -p t/v10; cp $P/vb_test10/* t/v10/; check "vb_test10 $mn" "33 tests, 0 failed" "$($R t/v10/Main.bas 'x' t/v10/Bag.cls --platform=$pl $m 2>&1)"
  cp $P/vb_test11.bas t/v11.bas; check "vb_test11 $mn" "17 tests, 0 failed" "$($R t/v11.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/vb_test12.bas t/v12.bas; check "vb_test12 $mn" "33 tests, 0 failed" "$($R t/v12.bas 'abcdefgh\nx' --platform=$pl $m 2>&1)"
  cp $P/class_demo/* t/cls/; check "class $mn" "x=12" "$($R t/cls/Main.bas 'x' t/cls/Counter.cls --platform=$pl $m 2>&1)"
  cp $P/sieve.bas t/ex/; check "sieve $mn" "168 primes" "$($R t/ex/sieve.bas 'x' --platform=$pl $m 2>&1)"
  cp $P/shellsort.bas t/ex/; check "shellsort $mn" "^6 8 9 26 26 31 34 34 34 35" "$($R t/ex/shellsort.bas '300\ntnx' --platform=$pl $m 2>&1)"
  cp $P/sievetime.bas t/ex/; check "sievetime $mn" "1007 primes below 8000" "$($R t/ex/sievetime.bas '1\ntnx' --platform=$pl $m 2>&1)"
  cp $P/guide.bas t/ex/; check "guide $mn" "ANN!" "$($R t/ex/guide.bas 'Ann\nx' --platform=$pl $m 2>&1)"
  L="for gs gs2 scr0 scr2 diag1 diag2 vbprint cmptext tiny wrap"
  [ "$pl" == cpm ] && L="for gs gs2 diag1 diag2 vbprint cmptext tiny"	# a stream: no Locate / Mode
  [ "$pl" == zxndotl ] && L="for gs gs2 scr0 scr2 diag1 diag2 vbprint cmptext tiny"	# BASIC's screen, 80 columns in the harness (NTC_DOTCOLS): no wrap test
  for f in $L; do
    d=$(outd $pl "$m"); cp $f.bas $d/
    o=$($R $d/$f.bas '' --platform=$pl $m 2>&1 | grep -v "^--- "); rm -f $d/$f.bas
    rf=ref/$f.txt; case "$m" in *library=rom*) [ -f ref/${f}_rom.txt ] && rf=ref/${f}_rom.txt;; esac   # ROM: strings up to 255
    if [ "$o" == "$(cat $rf)" ]; then echo "ok   $f $mn"; else echo "FAIL $f $mn"; fail=1; fi
  done
}
for pl in test cpcfw cpm zxn; do for m in --turbo ""; do host $pl "$m"; done; done
# the ZX Spectrum Next dot commands (dotrun.py: a NextZXOS stand-in): the Large Model runs the
# whole suite from #8000 in its own pages; BASIC's screen is taken as 80 columns here
export NTC_DOTCOLS=80
for m in --turbo ""; do host zxndotl "$m"; done
# DEPRECATED 20261208 - ROM library targets
# # Library: ROM (cpcfw): the keywords in NTCFW.ROM (the harness puts its image in slot 6)
# for pl in cpc cpcmin cpcfw; do for m in "--turbo --library=rom" "--library=rom"; do host $pl "$m"; done; done
# END DEPRECATED 20261208 - ROM library targets
# ByRef in place (20261116-2): a ByRef parameter is the caller's variable - the call stub puts the
# argument's address into the body's operands (ld (site), hl), nothing copied in or back. The same
# answers on every RAM platform and mode; a ROM platform (the thread can't be written) keeps the
# copies. Option CompactCalls is gone.
BYREF="a75 b28 c100005 shello5 slit3 shello!6 g35 h228 i10 j11 k1112pt! l1211 m99 nabcdef o7 p231 q9"
for pl in cpc cpcfw cpm zxn; do for m in "" --turbo; do
  o=$(timeout 200 python3 ntcrun.py byref/Main.bas '' --platform=$pl $m 2>&1 | grep -v "^--- " | tr '\n' ' ' | sed 's/ *$//')
  if [ "$o" == "$BYREF" ]; then echo "ok   ByRef in place $pl ${m:-normal}"; else echo "FAIL ByRef in place $pl ${m:-normal}"; echo "$o" | head -3; fail=1; fi
done; done
mkdir -p t/cc
node cli.js byref/Main.bas --platform=cpc > t/cc/br.asm 2>/dev/null
grep -q "ld (ntc_rf1 + 2), hl" t/cc/br.asm && ! grep -q "^var_add2_x:" t/cc/br.asm && ! grep -q "^p_add2_a0" t/cc/br.asm && grep -q "^var_up_t:" t/cc/br.asm && grep -q "^var_asm3_x:" t/cc/br.asm && grep -q "^var_bump_x:" t/cc/br.asm \
  && echo "ok   ByRef in place: the stub fills the operands, no variable (but for a written String, #asm, a value passed)" || { echo "FAIL ByRef in place: the stub's form"; fail=1; }
node cli.js byref/Main.bas --platform=msx > t/cc/brm.asm 2>/dev/null
! grep -q "ntc_rf" t/cc/brm.asm && grep -q "^var_add2_x:" t/cc/brm.asm && echo "ok   ByRef in place: a ROM platform keeps the copies" || { echo "FAIL ByRef in place: a ROM platform"; fail=1; }
printf 'Option CompactCalls\nPrint 1\n' > t/cc/rom.bas; node cli.js t/cc/rom.bas --platform=cpc > /dev/null 2> t/cc/rom.err; grep -q "Option CompactCalls is gone" t/cc/rom.err && echo "ok   Option CompactCalls refused (gone)" || { echo "FAIL Option CompactCalls refused"; fail=1; }
# Option ByVal | ByRef: what a parameter that says neither is, for the file
mkdir -p t/bv
bvsrc() { printf '%bSub Bump(n As Integer%s)\n n = n + 1\nEnd Sub\nDim a As Integer\na = 5\nBump a\nPrint "a"; a\n' "$1" "$2" > t/bv/$3.bas; }
bvsrc '' '' def; bvsrc 'Option ByVal\n' '' val; bvsrc 'Option ByRef\n' '' ref
printf 'Option ByVal\nSub Bump(ByRef n As Integer)\n n = n + 1\nEnd Sub\nDim a As Integer\na = 5\nBump a\nPrint "a"; a\n' > t/bv/mix.bas
bvok=1
for c in def:a6 val:a5 ref:a6 mix:a6; do n=${c%%:*}; w=${c##*:}
  timeout 100 python3 ntcrun.py t/bv/$n.bas '' --platform=cpm 2>&1 | grep -v "^--- " | tr -d ' \r\n' | grep -q "^$w" || { echo "     Option ByVal/ByRef: $n is not $w"; bvok=0; }
done
[ $bvok = 1 ] && echo "ok   Option ByVal | ByRef: sets the parameter that says neither; an explicit one stays" || { echo "FAIL Option ByVal | ByRef"; fail=1; }
# StdIO / System platform classes on every platform, and a project's own StdIO
for pl in cpc test cpcfw cpm zxn zxndot zxndotl; do
  cp stdio.bas t/stdio.bas; o=$(timeout 100 python3 ntcrun.py t/stdio.bas 'Bo\nZ' --platform=$pl 2>&1 | grep -v "^--- \|^WARN ")
  if [ "$o" == "$(cat ref/stdio.$pl.txt)" ]; then echo "ok   stdio $pl"; else echo "FAIL stdio $pl"; fail=1; fi
done
for f in term_vt52 term_ansi term_rt term_adm; do	# CP/M Option Terminal (VT52, ANSI; StdIO.SetTerminal while running; ADM-3A and Televideo)
  cp $f.bas t/; o=$(timeout 100 python3 ntcrun.py t/$f.bas '' --platform=cpm 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/$f.txt)" ]; then echo "ok   $f cpm"; else echo "FAIL $f cpm"; fail=1; fi
done
# FileSystem: CP/M (BDOS files), CPC firmware (Load / Save), no files (test, cpc); both modes
for m in --turbo ""; do
  # test platform ref [harness option]: fs_fw2 without Option ROM Enable - RUN" (tape) and CALLed (disc)
  for c in "fs_cpm cpm fs_cpm" "fs_fw cpcfw fs_fw" "fs_fw2 cpcfw fs_fw2" "fs_fw2 cpcfw fs_fw2c --called" "fs_none test fs_none"; do
    set -- $c; rm -rf t/files; cp $1.bas t/
    o=$(timeout 100 python3 ntcrun.py t/$1.bas '' --platform=$2 $4 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/$3.txt)" ]; then echo "ok   $3 $2 ${m:-normal}"; else echo "FAIL $3 $2 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
  for pl in cpcfw; do   # AMSDOS through the firmware: cpcfw hands back for each file call
    rm -rf t/files; cp $P/amsdos.bas t/ex/
    check "amsdos $pl ${m:-normal}" "^done" "$(timeout 200 python3 ntcrun.py t/ex/amsdos.bas '~x~x~x~b~x' --platform=$pl $m 2>&1)"
  done
  for pl in cpm cpcfw test; do
    rm -rf t/files; cp $P/files.bas t/ex/
    check "files $pl ${m:-normal}" "Press a key" "$(timeout 100 python3 ntcrun.py t/ex/files.bas '~x' --platform=$pl $m 2>&1)"
  done
done
# FileSystem on the CPC with the firmware: one open file (Open / ReadByte / WriteLine ... CAS IN / OUT CHAR)
for m in --turbo ""; do
  for pl in cpcfw; do
    rm -rf t/files; cp seq_t.bas t/
    o=$(timeout 100 python3 ntcrun.py t/seq_t.bas '' --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/seq.txt)" ]; then echo "ok   sequential files $pl ${m:-normal}"; else echo "FAIL sequential files $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Keys class: Down(n) / Joystick(n) from the keyboard matrix ({n} = the harness holds key n)
for m in --turbo ""; do
  for pl in cpc cpcfw; do
    cp keys_t.bas t/
    o=$(timeout 100 python3 ntcrun.py t/keys_t.bas '{47}{69}{77}{73}{50}' --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/keys.txt)" ]; then echo "ok   keys $pl ${m:-normal}"; else echo "FAIL keys $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Keys on the ZX Spectrum Next (zxn): its own key numbers (half row * 8 + bit), Kempston joysticks
for m in --turbo ""; do
  cp keys_zxn.bas t/
  o=$(timeout 100 python3 ntcrun.py t/keys_zxn.bas '{56}{8}{60}{28}{56}' --platform=zxn $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/keys_zxn.txt)" ]; then echo "ok   keys zxn ${m:-normal}"; else echo "FAIL keys zxn ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done
# Inkey on the Next: the cursor keys (Caps Shift + 5, 7, 6, 8) the CPC firmware's codes, Caps + 0 DEL
for m in --turbo ""; do
  cp inkey_zxn.bas t/
  o=$(timeout 100 python3 ntcrun.py t/inkey_zxn.bas '{0+28}~~~{0+35}~~~{0+36}~~~{0+34}~~~{0+32}' --platform=zxn $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/inkey_zxn.txt)" ]; then echo "ok   inkey zxn ${m:-normal}"; else echo "FAIL inkey zxn ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done
# DEPRECATED 20261208 - ROM library targets
# # the same with Library: ROM (the keyword ROMs; cpcmin's sequential file code is not in its ROM -
# # the program has its own copy, @ramonly): banks, keys, sequential files, 8 interrupt classes
# for pl in cpc cpcmin cpcfw; do
#   cp bank_t.bas keys_t.bas seq_t.bas t/
#   o=$(timeout 200 python3 ntcrun.py t/bank_t.bas '' --library=rom --platform=$pl --ram=576 2>&1 | grep -v "^--- ")
#   if [ "$o" == "$(cat ref/bank_576.txt)" ]; then echo "ok   ROM: memory banks $pl"; else echo "FAIL ROM: memory banks $pl"; echo "$o" | head -5; fail=1; fi
#   o=$(timeout 100 python3 ntcrun.py t/keys_t.bas '{47}{69}{77}{73}{50}' --library=rom --platform=$pl 2>&1 | grep -v "^--- ")
#   if [ "$o" == "$(cat ref/keys.txt)" ]; then echo "ok   ROM: keys $pl"; else echo "FAIL ROM: keys $pl"; echo "$o" | head -5; fail=1; fi
#   if [ $pl != cpc ]; then
#     rm -rf t/files
#     o=$(timeout 100 python3 ntcrun.py t/seq_t.bas '' --library=rom --platform=$pl 2>&1 | grep -v "^--- ")
#     if [ "$o" == "$(cat ref/seq.txt)" ]; then echo "ok   ROM: sequential files $pl"; else echo "FAIL ROM: sequential files $pl"; echo "$o" | head -5; fail=1; fi
#   fi
# done
# END DEPRECATED 20261208 - ROM library targets
# Memory class: whole 64K banks - AllocBank, CallBank (the bank as all 64K), FreeBank
for m in --turbo ""; do
  for c in "64 cpc" "128 cpcfw" "576 cpc"; do
    set -- $c; cp bank_t.bas t/
    o=$(timeout 200 python3 ntcrun.py t/bank_t.bas '' --platform=$2 --ram=$1 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/bank_$1.txt)" ]; then echo "ok   memory banks $1K $2 ${m:-normal}"; else echo "FAIL memory banks $1K $2 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Memory class: RAM pages probed on a 64K, 128K, 576K and 4MB CPC; the same on cpcmin / cpcfw; both modes
for m in --turbo ""; do
  for c in "64 cpc" "128 cpc" "576 cpc" "4160 cpc" "128 cpcfw"; do
    set -- $c; cp mem_t.bas t/
    o=$(timeout 200 python3 ntcrun.py t/mem_t.bas '' --platform=$2 --ram=$1 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/mem_$1.txt)" ]; then echo "ok   memory $1K $2 ${m:-normal}"; else echo "FAIL memory $1K $2 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Option Buffer address, size: Memory.Copy 64 bytes at a time (the same results); FileSystem with less than 2K refused
{ printf 'Option Buffer &H9000, 64\n'; cat mem_t.bas; } > t/mem_b.bas
o=$(timeout 200 python3 ntcrun.py t/mem_b.bas '' --platform=cpc --ram=576 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/mem_576.txt)" ]; then echo "ok   Option Buffer address, size: Memory.Copy"; else echo "FAIL Option Buffer address, size: Memory.Copy"; echo "$o" | head -5; fail=1; fi
printf 'Option Buffer &H9000, 128\nPrint FileSystem.Load("A.TXT", &H8000, 10)\n' > t/buf_fs.bas
node cli.js t/buf_fs.bas --platform=cpcfw > t/buf_fs.asm 2>/dev/null; (cd t && ${SJASMPLUS:-sjasmplus} --nologo --msg=err buf_fs.asm 2>&1) | grep -q "FileSystem needs the whole 2K buffer" && echo "ok   Option Buffer address, size: FileSystem refused under 2K" || { echo "FAIL Option Buffer address, size: FileSystem refused under 2K"; fail=1; }
cp $P/memmap.bas t/ex/
check "memmap cpc 64K" "^After Free: 0 pages free" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpc --ram=64 2>&1)"
check "memmap cpc 576K" "^Bank 8 " "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpc --ram=576 2>&1)"
check "memmap cpc 4MB" "^&7E DD---" "$(timeout 300 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpc --ram=4160 2>&1)"
check "memmap cpcfw 128K" "^Pages UCU--" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpcfw 2>&1)"
# a program ending near #4000 with Option Reserve over the window: the page tables go above it (all 4MB)
printf 'Option Memory Reserved &H4000, &H4000\nDim big(5800) As Integer\nIf Memory.Pages() = 257 And Memory.TableEnd() > &H8000 Then Print "tables fit"\n' > t/lim.bas
check "memory tables after Option Reserve" "^tables fit" "$(timeout 200 python3 ntcrun.py t/lim.bas '' --platform=cpc --ram=4160 2>&1)"
# Option Memory Heap Main: a heap in main RAM, on every platform; both modes
for m in --turbo ""; do
  for pl in cpc cpcfw cpm test zxn zxndotl; do
    cp mem_s.bas t/; o=$(timeout 200 python3 ntcrun.py t/mem_s.bas '' --platform=$pl $m 2>&1 | grep -v "^--- \|^WARN ")
    if [ "$o" == "$(cat ref/mem_small.txt)" ]; then echo "ok   memory small $pl ${m:-normal}"; else echo "FAIL memory small $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Option Memory Heap Main with Option Memory Available: the heap is the declared range (no other top),
# and a block is any size that fits (20000 bytes in one, in mem_s.bas above)
printf 'Option Memory Heap Main\nOption Memory Available &H8000, &H1000\nDim p As Long\nPrint "heap"; Hex$(Memory.HeapStart()); " "; Hex$(Memory.HeapEnd())\np = Memory.Alloc(3000)\nPrint "in "; Memory.Address(p) >= &H8000 And Memory.Address(p) < &H9000; " second"; Memory.Alloc(3000) = 0\n' > t/av.bas
o=$(timeout 100 python3 ntcrun.py t/av.bas '' --platform=cpm 2>&1)
echo "$o" | grep -q "^heap8000 9000" && check "Option Memory Heap Main: the heap is the Option Memory Available range" "^in -1 second-1" "$o" || { echo "FAIL Option Memory Heap Main: Available range"; echo "$o" | head -4; fail=1; }
# Option Memory CPCExpansion n caps the pages (1: no probe at all); CPCExpansion is refused off the CPC
printf 'Option Deprecated\nOption Memory Reserved &H4000, &H4000\nOption Memory CPCExpansion 5\nPrint "pages"; Memory.Pages()\n' > t/cap5.bas
check "Option Memory CPCExpansion 5 on 576K" "^pages5" "$(timeout 200 python3 ntcrun.py t/cap5.bas '' --platform=cpc --ram=576 2>&1)"
printf 'Option Deprecated\nOption Memory Reserved &H4000, &H4000\nOption Memory CPCExpansion 1\nPrint "pages"; Memory.Pages()\n' > t/cap1.bas
check "Option Memory CPCExpansion 1 on 576K" "^pages1" "$(timeout 200 python3 ntcrun.py t/cap1.bas '' --platform=cpc --ram=576 2>&1)"
printf 'Option Memory Heap Pages\nPrint Memory.Pages()\n' > t/capx.bas
node cli.js t/capx.bas --platform=cpm > /dev/null 2> t/capx.err; grep -q "Option Memory Heap Pages is for the CPC platforms" t/capx.err && echo "ok   Option Memory CPCExpansion refused on cpm" || { echo "FAIL Option Memory CPCExpansion refused on cpm"; fail=1; }
for pl in test cpm zxn; do check "memmap $pl" "^No paging - heap" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=$pl 2>&1)"; done
check "memmap zxndotl (16 banks from NextZXOS's allocator)" "^1088K, 65 pages: main + 16 banks" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=zxndotl 2>&1)"
# the dot commands themselves: the Small Model's 8K runs the VB self test (5.8K of it), both take
# the command line (--cmdline= in the harness: HL at entry), return to BASIC with 0 OK and - the
# Large Model - give every page back (dotrun.py's "--- exit" line); the Large Model's Memory
# class pages come from the allocator (big.bas: a page written through the window); a command
# over 8K is refused on the Small Model (the assembly's assert), CPCExpansion too
mkdir -p t/dot; cp dot/*.bas t/dot/
cp $P/vb_test.bas t/dot/vb.bas; check "vb_test zxndot (the Small Model's 8K)" "64 tests, 0 failed" "$(timeout 200 python3 ntcrun.py t/dot/vb.bas 'x' --platform=zxndot 2>&1)"
for pl in zxndot zxndotl; do
  o=$(timeout 100 python3 ntcrun.py t/dot/hello.bas '' --platform=$pl --cmdline='one two' 2>&1)
  echo "$o" | grep -q '^Hello from NTC: \[one two\]$' && echo "$o" | grep -q "^--- exit: 0 OK.* - clean$" && echo "ok   dot command $pl: the command line, the clean return to BASIC" || { echo "FAIL dot command $pl: command line / return"; echo "$o" | tail -3; fail=1; }
  o=$(timeout 100 python3 ntcrun.py t/dot/hello.bas '' --platform=$pl --cmdline='"a:b" c:d' 2>&1)
  echo "$o" | grep -q '^Hello from NTC: \["a:b" c\]$' && echo "ok   dot command $pl: the line ends at a : outside quotes" || { echo "FAIL dot command $pl: the : rule"; echo "$o" | head -2; fail=1; }
done
o=$(timeout 100 python3 ntcrun.py t/dot/big.bas '' --platform=zxndotl --cmdline='alpha' 2>&1)
echo "$o" | grep -q "^pages 65 model 4$" && echo "$o" | grep -q "^sum 135$" && echo "$o" | grep -q "^--- exit: 0 OK, pages allocated 134 freed 134 - clean$" && echo "ok   zxndotl: 16 banks allocated, a page used through the window, every page freed" || { echo "FAIL zxndotl: banks"; echo "$o" | tail -3; fail=1; }
o=$(NTC_DOTCOLS=32 timeout 100 python3 ntcrun.py t/dot/hello.bas '' --platform=zxndot --cmdline='a very long command line that wraps the 32 column screen' 2>&1)
echo "$o" | grep -q "^Hello from NTC: \[a very long com$" && echo "ok   zxndot: BASIC's 32 columns wrap (the ROM's print)" || { echo "FAIL zxndot: 32 columns"; echo "$o" | head -3; fail=1; }
printf 'Dim big(4000) As Integer\nbig(0) = 1\nPrint big(0)\n' > t/dot/arr.bas; node cli.js t/dot/arr.bas --platform=zxndot 2>/dev/null > t/dot/arr.asm
( cd t/dot && ${SJASMPLUS:-sjasmplus} --nologo --msg=err arr.asm 2>&1 ) | grep -q "zxndot: the program and its arrays must end by #4000" && echo "ok   zxndot: a command over 8K (an 8000 byte array) is refused, the Large Model named" || { echo "FAIL zxndot: over 8K refused"; fail=1; }
cp t/dot/arr.bas t/dot/arrl.bas; check "zxndotl: the same 8000 byte array runs" "^1$" "$(timeout 100 python3 ntcrun.py t/dot/arrl.bas '' --platform=zxndotl 2>&1)"
# dot_fs_call's buffers are the Option Buffer buffer (20261116-5): runs with it in the 8K; refused with
# no Option Buffer, and (at assembly) with the buffer over the 8K's own code
rm -rf t/dfs; mkdir -p t/dfs; cp dotfs/Main.bas t/dfs/
check "zxndotl: dot_fs_call with its buffers in the Option Buffer buffer" "^cy1" "$(timeout 100 python3 ntcrun.py t/dfs/Main.bas '' --platform=zxndotl 2>&1)"
grep -v "^Option Buffer" t/dfs/Main.bas > t/dfs/N.bas
node cli.js t/dfs/N.bas --platform=zxndotl 2>&1 >/dev/null | grep -q "dot_fs_call needs its buffers placed: Option Buffer address, size" && echo "ok   zxndotl: dot_fs_call refused without Option Buffer" || { echo "FAIL zxndotl: dot_fs_call without Option Buffer"; fail=1; }
sed 's/^Option Buffer.*/Option Buffer \&H2100, 336/' t/dfs/Main.bas > t/dfs/Low.bas
node cli.js t/dfs/Low.bas --platform=zxndotl 2>/dev/null > t/dfs/low.asm
( cd t/dfs && ${SJASMPLUS:-sjasmplus} --nologo --msg=err low.asm 2>&1 ) | grep -q "dot_fs_call: its buffers are the Option Buffer buffer" && echo "ok   zxndotl: dot_fs_call's buffer over the 8K's code refused at assembly" || { echo "FAIL zxndotl: dot_fs_call buffer place"; fail=1; }
node cli.js t/capx.bas --platform=zxndot > /dev/null 2> t/capx2.err; grep -q "Option Memory Heap Pages is for the CPC platforms" t/capx2.err && echo "ok   Option Memory CPCExpansion refused on zxndot" || { echo "FAIL Option Memory CPCExpansion refused on zxndot"; fail=1; }
unset NTC_DOTCOLS
check "memmap cpm main map" "^Free main RAM: [0-9]" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpm 2>&1)"
check "memmap cpcfw summary" "^128K, 5 pages: main + 1 banks" "$(timeout 200 python3 ntcrun.py t/ex/memmap.bas '~x~x' --platform=cpcfw 2>&1)"
# overlay classes (Option Class Overlay): built into .PAG files in the same compile, loaded into
# C pages on the first call; cpcmin / cpcfw, both modes; 64K: no page free, a message
for m in --turbo ""; do
  for pl in cpcfw; do
    rm -rf t/files t/ovl; mkdir -p t/ovl; cp ovl/* t/ovl/
    o=$(timeout 200 python3 ntcrun.py t/ovl/Main.bas '' t/ovl/Level1.cls t/ovl/Level2.cls --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/ovl.txt)" ]; then echo "ok   overlays $pl ${m:-normal}"; else echo "FAIL overlays $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
rm -rf t/files; check "overlays 64K" "^No RAM page free" "$(timeout 200 python3 ntcrun.py t/ovl/Main.bas '~x' t/ovl/Level1.cls t/ovl/Level2.cls --platform=cpcfw --ram=64 2>&1)"
printf 'Option Class Overlay\nPublic Sub X()\nEnd Sub\n' > t/ovl/Bad.cls; printf 'Bad.X\n' > t/ovl/b.bas; printf 'Option Memory Heap Main\nBad.X\n' > t/ovl/b2.bas
node cli.js t/ovl/b.bas t/ovl/Bad.cls --platform=cpc 2>&1 >/dev/null | grep -q "Option Class Overlay needs a platform" && node cli.js t/ovl/b.bas t/ovl/Bad.cls --platform=test 2>&1 >/dev/null | grep -q "Option Class Overlay needs a platform" && echo "ok   overlays refused (cpc, test)" || { echo "FAIL overlays refused"; fail=1; }
# one overlay area (Option Memory Small, CP/M): classes take turns at #4000; a return loads the
# caller's class again; Load / Unload from the area refused; cpm, cpcmin, cpcfw (also 64K)
for m in --turbo ""; do
  for c in "cpm 128" "cpcfw 128" "cpcfw 64"; do
    set -- $c
    rm -rf t/files t/ovls; mkdir -p t/ovls; cp ovls/* t/ovls/
    o=$(timeout 200 python3 ntcrun.py t/ovls/Main.bas '' t/ovls/A.cls t/ovls/B.cls --platform=$1 --ram=$2 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/ovls.txt)" ]; then echo "ok   overlay area $1 ${2}K ${m:-normal}"; else echo "FAIL overlay area $1 ${2}K ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
printf 'Option Memory Heap Main\nPrint "del"; FileSystem.Delete("OVB.PAG")\nPrint B.Chain(1)\nPrint "not here"\nSub Note(ByVal t As String)\nEnd Sub\n' > t/ovls/gone.bas
o=$(timeout 200 python3 ntcrun.py t/ovls/gone.bas 'x' t/ovls/A.cls t/ovls/B.cls --platform=cpm 2>&1)
echo "$o" | grep -q "^Overlay not loaded: OVB.PAG" && echo "$o" | grep -q "^The file didn't load" && ! echo "$o" | grep -q "not here" && echo "ok   overlay area: file gone" || { echo "FAIL overlay area: file gone"; echo "$o" | tail -4; fail=1; }
# pages (Option Page): classes packed into pages, a class copied into two pages (paged variables
# separate per copy; main calls use the home copy), calls inside a page without a page switch,
# a class used by a page but in none (main RAM); RAM pages on cpcmin / cpcfw, one overlay area
# on cpm and cpcmin with Option Memory Small (paged variables are ordinary variables there)
PF="t/pg/Title.cls t/pg/Level1.cls t/pg/Level2.cls t/pg/Shared.cls t/pg/Counter.cls t/pg/Credits.cls t/pg/Util.cls t/pg/OnlyOne.cls"
for m in --turbo ""; do
  for c in "Main cpcfw pages" "Main cpm pages_small" "MainS cpcfw pages_small"; do
    set -- $c
    rm -rf t/files t/pg; mkdir -p t/pg; cp pages/* t/pg/
    sed 's/^Option Memory Reserved/Option Memory Heap Main\nOption Memory Reserved/' t/pg/Main.bas > t/pg/MainS.bas
    o=$(timeout 200 python3 ntcrun.py t/pg/$1.bas '' $PF --platform=$2 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/$3.txt)" ]; then echo "ok   pages $1 $2 ${m:-normal}"; else echo "FAIL pages $1 $2 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
o=$(node cli.js t/pg/Main.bas $PF --platform=cpcfw --layout 2>&1)
echo "$o" | grep -q "dw p_shared_sum_cl__level2" && echo "$o" | grep -q "dw p_shared_sum_c, lit_10" && echo "$o" | grep -q "^p_counter_bump_ct:.db 1" && echo "$o" | grep -q "^LAYOUT Page LEVEL2 (MAIN.003): level2 [0-9]*, shared [0-9]* (copy), counter [0-9]* (copy)" && echo "$o" | grep -q "^LAYOUT Main RAM, called from pages: util" && echo "ok   pages: local calls, layout" || { echo "FAIL pages: local calls, layout"; fail=1; }
# a sub called only from inside its own page keeps its whole call/return stub IN the bank (no main
# cost); a sub reached far from any caller copy keeps its stub in main. Twice is private to Level1
# (local only -> bank); OnlyOne.Ten is called by Shared, which is copied into LEVEL2 where OnlyOne
# is absent (so far -> main). Addresses: bank is >= #4000, main < #4000.
rm -rf t/files t/pg; mkdir -p t/pg; cp pages/* t/pg/
node cli.js t/pg/Main.bas $PF --platform=cpcfw 2>/dev/null > t/pg/lc.asm
( cd t/pg && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=lc.sym lc.asm >/dev/null 2>&1 )
python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/pg/lc.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
ok = s.get('p_level1_twice_c',0)>=0x4000 and s.get('p_level2_twice_c',0)>=0x4000 and 0<s.get('p_onlyone_ten_c',0)<0x4000
sys.exit(0 if ok else 1)" \
  && echo "ok   pages: local-only sub stub in the bank, dual-called sub stays in main" || { echo "FAIL pages: local-only sub stub placement"; fail=1; }
pe() { # name, expected message, main source
  printf "$3" > t/pg/E.bas
  node cli.js t/pg/E.bas $PF --platform=cpcfw 2>&1 >/dev/null | grep -q "$2" && echo "ok   pages refused: $1" || { echo "FAIL pages refused: $1"; fail=1; }
}
pe "no class" "no class Nope in the project" 'Option Page "A" = Nope\n'
pe "twice" 'Option Page "A" is declared twice' 'Option Page "A" = Title\nOption Page "A" = Util\n'
pe "class twice" "title is in it twice" 'Option Page "A" = Title, Title\n'
pe "Option Home (gone)" "Option Home is gone" 'Option Page "L1" = Shared\nOption Page "L2" = Shared\nOption Home Shared = "L2"\n'
pe "empty" 'Option Page "E": no classes in it' 'Option Page "E" = \n'
# Option Safe: Areas = the safe memory (addr,size pairs, like Reserve but built-through), and
# "NAME" = classes that must go there. Refusals: no Areas, odd pair count, "Areas" as a group
# name, a safe class also paged, a safe class that isn't in the project.
pe "safe no areas" 'safe classes need safe memory - give it with Option Memory Safe' 'Option Class Safe "B" = Util\n'
pe "safe odd areas" 'Option Memory Safe start, size' 'Option Memory Safe &H1000, &H3000, &H8000\n'
pe "safe areas as name" 'Areas is the reserved word' 'Option Class Safe "Areas" = Util\n'
pe "safe paged" 'a safe class must stay in safe memory, so it cannot also be in an Option Page' 'Option Page "L1" = Shared\nOption Memory Safe &H1000, &H3000\nOption Class Safe "B" = Shared\n'
pe "safe no class" 'Option Class Safe "B": no class Nope in the project' 'Option Memory Safe &H1000, &H3000\nOption Class Safe "B" = Nope\n'
# Option Safe (Option Memory Safe area + a resident class in a safe group) compiles clean
printf 'Option Page "TITLE" = Title\nOption Memory Safe &H1000,&H3000,&H8000,&H1000\nOption Class Safe "BANK" = Util\nOption Memory Reserved &H4000, &H4000\nDim r As Integer\nr = Util.Hello()\nTitle.Show\nPrint r\nEnd\n' > t/pg/SafeOk.bas
o=$(node cli.js t/pg/SafeOk.bas t/pg/Title.cls t/pg/Util.cls --platform=cpcfw 2>&1 >/dev/null)
echo "$o" | grep -q "^ERR " && { echo "FAIL Option Safe: areas + group"; echo "$o" | grep "^ERR " | head -3; fail=1; } || echo "ok   Option Safe: areas + safe group compiles clean"
# Option Safe placement: Bank's code is placed into the safe area #3000-#37FF, the program built
# round it; and it RUNS from there (Bank.Add(10,20) = 37). Symbol must be in the area; run must halt.
rm -rf t/safe; mkdir -p t/safe; cp safe/* t/safe/
node cli.js t/safe/Main.bas t/safe/Bank.cls --platform=cpcfw 2>/dev/null > t/safe/m.asm
( cd t/safe && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=m.sym m.asm >/dev/null 2>&1 )
python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/safe/m.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
sys.exit(0 if 0x3000<=s.get('p_bank_add',0)<0x3800 else 1)" \
  && echo "ok   Option Safe: safe class code placed in the safe area" || { echo "FAIL Option Safe: placement"; fail=1; }
check "Option Safe: safe class runs from the safe area" "bank add 37" "$(timeout 200 python3 ntcrun.py t/safe/Main.bas '' t/safe/Bank.cls --platform=cpcfw --turbo 2>&1)"
# Option Memory <kind> start,size,...: the unified memory map. The same safe placement, declared
# with Option Memory Safe, places Bank in the area and runs (37). Plus refusals and coexistence
# with the existing scheme form (Option Memory Small | CPCExpansion n).
node cli.js t/safe/MMain.bas t/safe/Bank.cls --platform=cpcfw 2>/dev/null > t/safe/mm.asm
( cd t/safe && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=mm.sym mm.asm >/dev/null 2>&1 )
python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/safe/mm.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
sys.exit(0 if 0x3000<=s.get('p_bank_add',0)<0x3800 else 1)" \
  && echo "ok   Option Memory Safe: places the safe class in the area" || { echo "FAIL Option Memory Safe: placement"; fail=1; }
check "Option Memory Safe: safe class runs" "bank add 37" "$(timeout 200 python3 ntcrun.py t/safe/MMain.bas '' t/safe/Bank.cls --platform=cpcfw --turbo 2>&1)"
printf 'Option Memory Safe &H3000\nEnd\n' > t/safe/E.bas
node cli.js t/safe/E.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "Option Memory Safe start, size" && echo "ok   Option Memory refused: odd pair count" || { echo "FAIL Option Memory refused: odd pairs"; fail=1; }
printf 'Option Memory Bogus &H3000, &H0800\nEnd\n' > t/safe/E2.bas
node cli.js t/safe/E2.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "Option Memory Available | Reserved | Paged | Safe" && echo "ok   Option Memory refused: unknown kind" || { echo "FAIL Option Memory refused: unknown kind"; fail=1; }
# The memory map (docs/memory-map.md). Safe over several ranges: each safe procedure is placed whole,
# first fit, in address order - Big.C (10 bytes) in the 256-byte range at #0100, Big.A in #1000-#11FF,
# Big.B (470 bytes, no room left there) in #2000-#23FF; the fill goes on after the safe code (the
# first part above #0100 - the main thread - starts right after C, at #010A) - a Safe range is not
# a hole. And it runs from there.
node cli.js t/safe/Multi.bas t/safe/Big.cls --platform=cpcfw 2>/dev/null > t/safe/multi.asm
( cd t/safe && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=multi.sym multi.asm >/dev/null 2>&1 )
python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/safe/multi.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
rg=sorted(v for k,v in s.items() if re.match(r'^ntc_rg\d+$',k))
ok = s.get('p_big_c',0)==0x0100 and s.get('p_big_a',0)==0x1000 and s.get('p_big_b',0)==0x2000 and [v for v in rg if v>0x0100][0]==0x010A
sys.exit(0 if ok else 1)" \
  && echo "ok   Option Memory Safe: first fit over three ranges, the fill goes on after the safe code" || { echo "FAIL Option Memory Safe: first fit over ranges"; fail=1; }
o=$(timeout 200 python3 ntcrun.py t/safe/Multi.bas '' t/safe/Big.cls --platform=cpcfw 2>&1)
echo "$o" | grep -q "^a 513" && echo "$o" | grep -q "^b 526" && check "Option Memory Safe: the three safe procedures run from their ranges" "^c 103" "$o" || { echo "FAIL Option Memory Safe: the safe procedures run"; echo "$o" | tail -4; fail=1; }
# a safe procedure that fits in no range is refused at assembly, by name
printf 'Option Memory Safe &H0100, &H0100\nOption Class Safe "BIG" = Big\nPrint Big.A(1)\nEnd\n' > t/safe/NoFit.bas
node cli.js t/safe/NoFit.bas t/safe/Big.cls --platform=cpcfw 2>/dev/null > t/safe/nofit.asm
( cd t/safe && ${SJASMPLUS:-sjasmplus} --nologo --msg=err nofit.asm 2>&1 ) | grep -q "Option Class Safe: p_big_a fits in no Option Memory Safe range" && echo "ok   Option Memory Safe refused at assembly: a procedure that fits in no range, named" || { echo "FAIL Option Memory Safe: no-fit refusal"; fail=1; }
# Reserved has one form (20261116-1): ZeroFill and Skip are gone, the old one-word and short forms refused
pe2() { printf "$3" > t/safe/E3.bas; node cli.js t/safe/E3.bas --platform=${4:-cpcfw} 2>&1 >/dev/null | grep -q "$2" && echo "ok   $1" || { echo "FAIL $1"; fail=1; }; }
pe2 "Option Memory Reserved Skip refused" "there is no Skip" 'Option Memory Reserved Skip &H8000, &H1000\nEnd\n'
pe2 "Option Memory Reserved ZeroFill refused" "there is no ZeroFill" 'Option Memory Reserved ZeroFill &H8000, &H1000\nEnd\n'
pe2 "Option Buffer Size refused" "Option Buffer address, size" 'Option Buffer Size 64\nEnd\n'
pe2 "Option Buffer address alone refused" "Option Buffer address, size" 'Option Buffer &H9000\nEnd\n'
pe2 "Option RomEnable (one word) refused" "now two words" 'Option RomEnable 7\nEnd\n' cpcfw
printf 'Option Deprecated\nOption RomEnable 7\nEnd\n' > t/safe/E3.bas
node cli.js t/safe/E3.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "now two words" && { echo "FAIL Option RomEnable allowed with Option Deprecated"; fail=1; } || echo "ok   Option RomEnable allowed with Option Deprecated"
pe2 "Option Safe NAME (old spelling) refused" "now Option Class Safe" 'Option Memory Safe &H1000, &H3000\nOption Safe "B" = Nope\nEnd\n'
pe2 "Option ClassSize refused" "unknown option" 'Option ClassSize 4\nEnd\n'
printf 'Option Class Resident\nPublic Function F() As Integer\nF = 1\nEnd Function\n' > t/safe/Res.cls
printf 'Print Res.F()\nEnd\n' > t/safe/E3.bas
node cli.js t/safe/E3.bas t/safe/Res.cls --platform=cpcfw 2>&1 >/dev/null | grep -q "Option Class Resident is deprecated" && echo "ok   Option Class Resident refused without Option Deprecated" || { echo "FAIL Option Class Resident refused"; fail=1; }
# Paged is not a hole for code: with the window Paged (not Reserved) and banked pages, what must stay
# in sight of the pages (the stubs, the library, the data, and Helper and Util.Hello, which pages call)
# goes into the safe memory first (Option Memory Safe &H0040, &H3FC0: below the window), and the
# procedures then fill from the bottom through what that left and through #4000-#7FFF (Fill2 straddles
# #4000). With no safe memory given, a part that must stay in sight and lands in the window is refused
# at assembly, by name. On cpm (Option Memory Small: a page is loaded into the window in place) the
# window is a hole for everything, and the program runs as the Reserved build does.
rm -rf t/pw; mkdir -p t/pw; cp pages/*.cls t/pw/; cp pagesw/Main.bas t/pw/Main.bas
PW="t/pw/Title.cls t/pw/Level1.cls t/pw/Level2.cls t/pw/Shared.cls t/pw/Counter.cls t/pw/Credits.cls t/pw/Util.cls t/pw/OnlyOne.cls"
node cli.js t/pw/Main.bas $PW --platform=cpcfw --layout 2>t/pw/w.layout > t/pw/w.asm
( cd t/pw && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=w.sym w.asm >/dev/null 2>&1 )
python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/pw/w.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
ok = s['p_fill2']<0x4000 and 0x4000<=s['p_fill5']<0x8000 and s['p_helper']<0x4000 and s['p_util_hello']<0x4000 and s['p_fill1_c']<0x4000 and s['kw_add']<0x4000 and s['ntc_end']<0x8000 and s['NTC_WINHOLE']==1 and s['NTC_WINPAGED']==1
sys.exit(0 if ok else 1)" \
  && echo "ok   Option Memory Paged: what must stay in sight is in the safe memory; page 0 code fills through the window" || { echo "FAIL Option Memory Paged: fill through the window"; fail=1; }
o=$(timeout 600 python3 ntcrun.py t/pw/Main.bas '' $PW --platform=cpcfw --ram=128 2>&1)
echo "$o" | grep -q "^fill 35293529352935293529$" && echo "$o" | grep -q "^L1 2121$" && echo "$o" | grep -q "^done" && echo "ok   Option Memory Paged on cpcfw: page 0 code under the window runs (page 1, main RAM's own block, is never handed out: NTC_WINPAGED)" || { echo "FAIL Option Memory Paged on cpcfw: page 0 code under the window"; echo "$o" | tail -3; fail=1; }
grep -q "^LAYOUT Must stay in sight of the pages - safe memory (called from a page, or at any time): p_helper, p_util_hello" t/pw/w.layout && echo "ok   Option Memory Paged: the layout names the procedures that need safe memory" || { echo "FAIL Option Memory Paged: layout list"; fail=1; }
grep -v "^Option Memory Safe" t/pw/Main.bas > t/pw/NoSafe.bas
node cli.js t/pw/NoSafe.bas $PW --platform=cpcfw 2>/dev/null > t/pw/nosafe.asm
( cd t/pw && ${SJASMPLUS:-sjasmplus} --nologo --msg=err nosafe.asm 2>&1 ) | grep -q "must stay in sight while a page is in, and it is in the Paged range #4000-#7FFF: give the program safe memory" && echo "ok   Option Memory Paged with no safe memory: a part that must stay in sight, in the window, is refused by name" || { echo "FAIL Option Memory Paged: no safe memory refusal"; fail=1; }
sed 's/^Option ROM Enable 7//' t/pw/Main.bas > t/pw/MainC.bas
o=$(timeout 300 python3 ntcrun.py t/pw/MainC.bas '' $PW --platform=cpm 2>&1)
echo "$o" | grep -q "^fill 35293529352935293529$" && echo "$o" | grep -q "^credits 42" && echo "$o" | grep -q "^done" && echo "ok   Option Memory Paged on cpm (Small): the window is a hole, the pages run" || { echo "FAIL Option Memory Paged on cpm"; echo "$o" | tail -3; fail=1; }
# the platform's own fixed areas are Reserved by default (cpcmin: #A600-#BFFF and the screen): a
# program too big for the RAM below them (the pages test with the window Reserved: nothing under it) is refused at assembly, by the map's own assert
sed 's/^Option Memory Paged.*/Option Memory Reserved \&H4000, \&H4000/' t/pw/Main.bas > t/pw/MainR.bas
# DEPRECATED 20261210 - cpcmin: the platform's own Reserved range (#A600-#BFFF, the firmware's) was cpcmin's alone - cpcfw has none in its map
# node cli.js t/pw/MainR.bas $PW --platform=cpcmin 2>/dev/null > t/pw/big.asm
# ( cd t/pw && ${SJASMPLUS:-sjasmplus} --nologo --msg=err big.asm 2>&1 ) | grep -q "out of memory: the program does not fit below #A600" && echo "ok   platform Reserved (cpcmin #A600-#FFFF): a program past it is refused as out of memory" || { echo "FAIL platform Reserved: out of memory refusal"; fail=1; }
# printf 'Option Deprecated\nOption Memory CPCExpansion 33\nDim r As Integer\nr=1\nPrint r\nEnd\n' > t/safe/S.bas
# END DEPRECATED 20261210 - cpcmin
node cli.js t/safe/S.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "^ERR" && { echo "FAIL Option Memory scheme form still works"; fail=1; } || echo "ok   Option Memory scheme form (CPCExpansion) still works"
node cli.js t/pg/Main.bas $PF --platform=cpc 2>&1 >/dev/null | grep -q "Option Page / Option Class Overlay needs a platform" && echo "ok   pages refused: cpc" || { echo "FAIL pages refused: cpc"; fail=1; }
# pages on the Next (zxn): Option Page Name Loaded n = ... - no page files: each page is built into
# the NEX file's bank for RAM page n (bank 20 + n) and is in RAM from the start (so Loaded() is
# True for all of them); the same test, both modes. Refused: a zxn page without Loaded, Loaded
# elsewhere (so far), two pages on one RAM page
for m in --turbo ""; do
  rm -rf t/pz; mkdir -p t/pz; cp pages/* t/pz/
  sed -i 's/^Option Page "TITLE"   = /Option Page "TITLE" Loaded 20 = /; s/^Option Page "LEVEL1"  = /Option Page "LEVEL1" Loaded 21 = /; s/^Option Page "LEVEL2"  = /Option Page "LEVEL2" Loaded 22 = /; s/^Option Page "CREDITS" = /Option Page "CREDITS" Loaded 23 = /' t/pz/Main.bas
  o=$(timeout 200 python3 ntcrun.py t/pz/Main.bas '' t/pz/Title.cls t/pz/Level1.cls t/pz/Level2.cls t/pz/Shared.cls t/pz/Counter.cls t/pz/Credits.cls t/pz/Util.cls t/pz/OnlyOne.cls --platform=zxn $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/pages_zxn.txt)" ]; then echo "ok   pages zxn (Loaded) ${m:-normal}"; else echo "FAIL pages zxn (Loaded) ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done
PZ="t/pz/Title.cls t/pz/Level1.cls t/pz/Level2.cls t/pz/Shared.cls t/pz/Counter.cls t/pz/Credits.cls t/pz/Util.cls t/pz/OnlyOne.cls"
node cli.js t/pg/Main.bas $PZ --platform=zxn 2>&1 >/dev/null | grep -q "on zxn a page is Option Page Name Loaded n" && echo "ok   pages refused: zxn without Loaded" || { echo "FAIL pages refused: zxn without Loaded"; fail=1; }
# Option Page "FILE" Loaded n where pages are files (the CPC with banked RAM): the file goes into RAM page
# n, its own - TITLE in page 9, LEVEL2 in 12, LEVEL1 in a free one; Unload leaves page 9 TITLE's (AllocPage
# never gives it out), Load puts the file back in it. Refused with Option Memory Heap Main (no pages).
rm -rf t/files t/pl; mkdir -p t/pl; cp pages/* t/pl/
PL="t/pl/Title.cls t/pl/Level1.cls t/pl/Level2.cls t/pl/Shared.cls t/pl/Counter.cls t/pl/Credits.cls t/pl/Util.cls t/pl/OnlyOne.cls"
sed -i 's/^Option Page "TITLE"   = /Option Page "TITLE" Loaded 9 = /; s/^Option Page "LEVEL2"  = /Option Page "LEVEL2" Loaded 12 = /' t/pl/Main.bas
sed -i 's/^Print "done"/Print "at"; Title.Page(); ","; Level2.Page(); " un"; Title.Unload(); Memory.AllocPage(Memory.TypeUser) <> 9; " re"; Title.Load(); Title.Page()\nPrint "done"/' t/pl/Main.bas
for pl in cpcfw; do
  rm -rf t/files; o=$(timeout 200 python3 ntcrun.py t/pl/Main.bas '' $PL --platform=$pl --ram=576 2>&1)
  echo "$o" | grep -q "^at9,12 un0-1 re09" && check "pages $pl: Option Page \"FILE\" Loaded n - the file in its own RAM page" "^done" "$o" || { echo "FAIL pages $pl: Loaded n"; echo "$o" | tail -4; fail=1; }
done
sed 's/^Option Memory Reserved/Option Memory Heap Main\nOption Memory Reserved/' t/pl/Main.bas > t/pl/MainS.bas
node cli.js t/pl/MainS.bas $PL --platform=cpcfw 2>&1 >/dev/null | grep -q "Loaded n needs banked pages" && echo "ok   pages refused: Loaded n with Option Memory Heap Main" || { echo "FAIL pages refused: Loaded n with Heap Main"; fail=1; }
sed 's/^Option Page "LEVEL2" Loaded 22 = /Option Page "LEVEL2" Loaded 21 = /' t/pz/Main.bas > t/pz/Two.bas
# Option Memory Paged startbank, addr, size on the Next (20261116-6): NTC page n is the Next's 16K bank
# n, so there is no start bank to move - 0 or 1 only; another is refused
{ printf 'Option Memory Paged 30, &H4000, &H4000\n'; cat t/pz/Main.bas; } > t/pz/B30.bas
node cli.js t/pz/B30.bas $PZ --platform=zxn 2>&1 >/dev/null | grep -q "on the Next the start bank is 0 or 1" && echo "ok   Option Memory Paged startbank on zxn: only 0 or 1 (page n is Next bank n)" || { echo "FAIL Option Memory Paged startbank on zxn"; fail=1; }
{ printf 'Option Memory Paged 1, &H4000, &H4000\n'; cat t/pz/Main.bas; } > t/pz/B1.bas
node cli.js t/pz/B1.bas $PZ --platform=zxn 2>/dev/null | grep -q "^ZXN_FIRSTBANK	equ 2" && echo "ok   Option Memory Paged 1 on zxn: page n is Next bank n" || { echo "FAIL Option Memory Paged 1 on zxn"; fail=1; }
# the Next's pages (20261116-6): page n is the Next's 16K bank n; all are there for the taking but the
# program's own (0, 1, 2, 5), the DOS's (7, with the FileSystem class), Layer 2's (12-21, with the
# Graphics class) and Option Memory Reserve Pages'. AllocPage gives 4, 6, 7, 8, 9, 10, 11, 12 with page
# 3 reserved; a page of the program's own named by Option SaveNex is refused; a program too big for
# #0040-#B9FF steps over the stack and runs on in the memory at #C000 (the Next's bank 5)
mkdir -p t/nx
printf 'Option Memory Reserve Pages 3, 30 To 31\nDim p As Integer, i As Integer\nPrint "pages"; Memory.Pages()\nFor i = 1 To 8\n  p = Memory.AllocPage(Memory.TypeUser)\n  Print p;\nNext\nPrint\nPrint "t5"; Memory.PageType(5); " t3"; Memory.PageType(3); " t30"; Memory.PageType(30)\ni = Memory.SelectPage(22) : Poke Memory.WindowStart, 77\ni = Memory.SelectPage(23) : Poke Memory.WindowStart, 88\ni = Memory.SelectPage(22) : Print "rd"; Peek(Memory.WindowStart)\nPrint "bank"; Memory.AllocBank()\n' > t/nx/a.bas
o=$(timeout 100 python3 ntcrun.py t/nx/a.bas '' --platform=zxn 2>&1)
echo "$o" | grep -q "^pages113" && echo "$o" | grep -q "^46789101112" && echo "$o" | grep -q "^t567 t367 t3067" && echo "$o" | grep -q "^rd77" && check "zxn pages: page n is Next bank n, Option Memory Reserve Pages, the program's own taken" "^bank4" "$o" || { echo "FAIL zxn pages: numbering / Reserve Pages"; echo "$o" | head -6; fail=1; }
printf 'Option SaveNex "D.BIN", 2\nEnd\n' > t/nx/own.bas
node cli.js t/nx/own.bas --platform=zxn 2>&1 >/dev/null | grep -q "page 2 is taken: the program (#8000-#BFFF)" && echo "ok   zxn pages: a page of the program's own is refused by name" || { echo "FAIL zxn pages: own page refused"; fail=1; }
printf 'Option Memory Reserve Pages 6\nOption SaveNex "D.BIN", 6\nEnd\n' > t/nx/rsv.bas
printf 'Option Memory Reserved Pages 6\nEnd\n' > t/nx/rsd.bas
node cli.js t/nx/rsd.bas --platform=zxn 2>&1 >/dev/null | grep -q "^ERR" && echo "ok   Option Memory Reserved Pages (with a d) is not a spelling" || { echo "FAIL Option Memory Reserved Pages accepted"; fail=1; }
node cli.js t/nx/rsv.bas --platform=zxn 2>&1 >/dev/null | grep -q "is one of Option Memory Reserve Pages" && echo "ok   zxn pages: a reserved page is refused for Option SaveNex" || { echo "FAIL zxn pages: reserved page refused"; fail=1; }
printf 'Option Memory Heap Pages\nOption Memory Reserved &H4000, &H4000\nOption Memory Reserve Pages 2, 3\nDim p As Integer\np = Memory.AllocPage(Memory.TypeUser)\nPrint "first"; Memory.AllocPage(Memory.TypeUser)\n' > t/nx/cpc.bas
check "Option Memory Reserve Pages on the CPC: pages 2 and 3 never handed out" "^first4" "$(timeout 100 python3 ntcrun.py t/nx/cpc.bas '' --platform=cpc --ram=576 2>&1)"
cp nxbig/Main.bas t/nx/big.bas
o=$(timeout 300 python3 ntcrun.py t/nx/big.bas '' --platform=zxn 2>&1)
echo "$o" | grep -q "^sum7794" && python3 -c "
import re,sys
s={m.group(1):int(m.group(2),16) for l in open('t/nx/big.sym') for m in [re.match(r'^(\S+):\s*EQU\s*0x([0-9A-Fa-f]+)',l)] if m}
sys.exit(0 if s['p_p38']>=0xC000 and s['ntc_end']<0xE000 else 1)" && echo "ok   zxn: a big program steps over the stack and runs on at #C000" || { echo "FAIL zxn: program at #C000"; echo "$o" | tail -3; fail=1; }
pq() { printf "$3" > t/pz/E.bas; node cli.js t/pz/E.bas --platform=${4:-zxn} 2>&1 >/dev/null | grep -q "$2" && echo "ok   $1" || { echo "FAIL $1"; fail=1; }; }
pq "Option Memory Paged addr, size (no start bank) refused" "Option Memory Paged startbank, addr, size" 'Option Memory Paged &H4000, &H4000\nEnd\n' cpcfw
pq "Option Memory Paged: a Next start bank 2-10 refused" "on the Next the start bank is 0 or 1" 'Option Memory Paged 5, &H4000, &H4000\nEnd\n'
pq "Option FirstBank refused (gone)" "unknown option" 'Option FirstBank 11\nEnd\n'
pq "Option Next2MB refused (gone)" "unknown option" 'Option Next2MB\nEnd\n'
# Option SaveNex "FILE", page [, page | page To page] ... (20261116-4, in place of Option NexData, which
# is now only with Option Deprecated): a data file's 16K pieces in the pages named, several files,
# reached from BASIC with Memory.SelectPage; the pages are taken (AllocPage gives another)
mkdir -p t/sn; python3 -c "
open('t/sn/D.BIN','wb').write(bytes([11])*16384+bytes([22])*16384)
open('t/sn/E.BIN','wb').write(bytes([33])*16384)"
printf 'Option SaveNex "D.BIN", 6, 7\nOption SaveNex "E.BIN", 11\nOption Memory Reserved &H4000, &H4000\nDim a As Integer\na = Memory.SelectPage(6) : Print "p6"; Peek(Memory.WindowStart)\na = Memory.SelectPage(7) : Print "p7"; Peek(Memory.WindowStart + 100)\na = Memory.SelectPage(11) : Print "pb"; Peek(Memory.WindowStart)\nPrint "new"; Memory.AllocPage(Memory.TypeUser)\nEnd\n' > t/sn/Main.bas
o=$(timeout 200 python3 ntcrun.py t/sn/Main.bas '' --platform=zxn 2>&1)
echo "$o" | grep -q "^p611" && echo "$o" | grep -q "^p722" && echo "$o" | grep -q "^pb33" && check "Option SaveNex: two files in the pages named, read back with Memory.SelectPage" "^new3" "$o" || { echo "FAIL Option SaveNex: two files"; fail=1; }
node cli.js t/sn/Main.bas --platform=zxn 2>/dev/null | grep -q "SAVENEX BANK 5, 2, 0, 1, 6, 7, 11$" && echo "ok   Option SaveNex: the pages' Next banks are in the NEX file" || { echo "FAIL Option SaveNex: the NEX's banks"; fail=1; }
pq "Option SaveNex: two files on one page refused" "page 6 is also" 'Option SaveNex "D.BIN", 6\nOption SaveNex "E.BIN", 6\nEnd\n'
pq "Option SaveNex: no pages refused" "Option SaveNex \"FILE\", page" 'Option SaveNex "D.BIN"\nEnd\n'
pq "Option NexData refused (gone)" "Option NexData is gone" 'Option NexData "D.BIN", 2\nEnd\n'
# Option Memory Heap Main | Pages (were Small / CPCExpansion, now only with Option Deprecated); Option
# Class Default = Main | Page: a class no Option Page names gets a page of its own with Page
pq "Option Memory Small refused (now Heap Main)" "now Option Memory Heap Main" 'Option Memory Small\nEnd\n' cpcfw
pq "Option Memory CPCExpansion refused (deprecated)" "Option Memory CPCExpansion is deprecated" 'Option Memory CPCExpansion 5\nEnd\n' cpcfw
pq "Option Class Default: Main or Page" "Option Class Default = Main | Page" 'Option Class Default = Bank\nEnd\n' cpcfw
mkdir -p t/cd
printf 'Public Function F(ByVal n As Integer) As Integer\n  F = n * 2\nEnd Function\n' > t/cd/A.cls
printf 'Public Function G(ByVal n As Integer) As Integer\n  G = A.F(n) + 1\nEnd Function\n' > t/cd/B.cls
printf 'Option Class Default = Page\nOption Memory Paged 1, &H4000, &H4000\nOption Memory Reserved &H4000, &H4000\nPrint "a"; A.F(5)\nPrint "b"; B.G(5)\nPrint "pg"; A.Page(); B.Page()\nEnd\n' > t/cd/Main.bas
check "Option Class Default = Page on zxn: each class in a page of its own (Loaded 3, 4)" "^pg34" "$(timeout 200 python3 ntcrun.py t/cd/Main.bas '' t/cd/A.cls t/cd/B.cls --platform=zxn 2>&1)"
check "Option Class Default = Page on cpcfw" "^b11" "$(timeout 200 python3 ntcrun.py t/cd/Main.bas '' t/cd/A.cls t/cd/B.cls --platform=cpcfw 2>&1)"
check "Option Class Default = Page on cpm (one overlay area)" "^b11" "$(timeout 200 python3 ntcrun.py t/cd/Main.bas '' t/cd/A.cls t/cd/B.cls --platform=cpm 2>&1)"
sed 's/= Page/= Main/; /^Print "pg"/d' t/cd/Main.bas > t/cd/M.bas
check "Option Class Default = Main: the classes stay in main memory" "^b11" "$(timeout 200 python3 ntcrun.py t/cd/M.bas '' t/cd/A.cls t/cd/B.cls --platform=cpcfw 2>&1)"
node cli.js t/pz/Two.bas $PZ --platform=zxn 2>&1 >/dev/null | grep -q "page 21 is also" && echo "ok   pages refused: two pages on one RAM page" || { echo "FAIL pages refused: two pages on one RAM page"; fail=1; }
o=$(node cli.js t/pz/Main.bas $PZ --platform=zxn 2>/dev/null)
echo "$o" | grep -q "SAVENEX BANK 5, 2, 0, 1, 20, 21, 22, 23$" && echo "$o" | grep -q "^ovl_blk_level1:.dw 21," && echo "$o" | grep -q "^ntc_pgloaded:.db 8" && echo "ok   pages zxn: in the NEX's banks, blocks set, pages taken" || { echo "FAIL pages zxn: banks / blocks"; fail=1; }
mkdir -p t/pu; printf 'Public Function F() As Integer\n  F = 7\nEnd Function\n' > t/pu/C.cls
printf 'Option Page P Loaded 30 = C\nOption Memory Reserved &H4000, &H4000\nPrint "f"; C.F()\nPrint "loaded"; C.Loaded(); " page"; C.Page()\nPrint "unload"; C.Unload(); " loaded"; C.Loaded()\nPrint "load"; C.Load()\nPrint C.F()\nPrint "after"\n' > t/pu/Main.bas
o=$(timeout 100 python3 ntcrun.py t/pu/Main.bas 'x' t/pu/C.cls --platform=zxn 2>&1)
echo "$o" | grep -q "^f7" && echo "$o" | grep -q "^loaded-1 page30" && echo "$o" | grep -q "^unload0 loaded0" && echo "$o" | grep -q "^load-1" && echo "$o" | grep -q "^Overlay not loaded: P" && ! echo "$o" | grep -q "^after" && echo "ok   pages zxn: Unload, then Load says NotSupported and a call stops" || { echo "FAIL pages zxn: Unload / Load"; echo "$o" | tail -4; fail=1; }
mkdir -p t/pn; cp t/pu/C.cls t/pn/C.cls; printf 'Public Function G() As Integer\n  G = 9\nEnd Function\n' > t/pn/D.cls; head -c 150000 /dev/zero > t/pn/DATA.BIN
printf 'Option SaveNex "DATA.BIN", 22 To 30\nOption Page P Loaded 3 = C\nOption Page Q Loaded 40 = D\nOption Memory Reserved &H4000, &H4000\nPrint "pg"; Memory.AllocPage(Memory.TypeUser)\nPrint "f"; C.F()\nPrint "g"; D.G()\nPrint "end"\n' > t/pn/Main.bas
o=$(timeout 100 python3 ntcrun.py t/pn/Main.bas 'x' t/pn/C.cls t/pn/D.cls --platform=zxn 2>&1)
echo "$o" | grep -q "^pg4" && echo "$o" | grep -q "^f7" && echo "$o" | grep -q "^g9" && echo "$o" | grep -q "^end" && grep -q "SAVENEX BANK 5, 2, 0, 1, 3, 22, 23, 24, 25, 26, 27, 28, 29, 30, 40$" t/pn/Main.asm && ! grep -q "^ntc_nexdata:" t/pn/Main.asm && echo "ok   pages zxn: Loaded pages next to a 9-page Option SaveNex, each in its own Next bank" || { echo "FAIL pages zxn: with SaveNex"; echo "$o" | tail -4; fail=1; }
rm -rf t/files t/dv; mkdir -p t/dv; cp drv/* t/dv/
check "pages: a page class with a Tick" "^ticks in a second: \(about 50\| 5[0-5]\)" "$(timeout 300 python3 ntcrun.py t/dv/Main.bas '' t/dv/Drv.cls --platform=cpcfw 2>&1)"
printf 'Option Memory Heap Main\n' | cat - t/dv/Main.bas > t/dv/S.bas
node cli.js t/dv/S.bas t/dv/Drv.cls --platform=cpcfw 2>&1 >/dev/null | grep -q "its Tick would load it from disc" && echo "ok   pages: Tick refused with one overlay area" || { echo "FAIL pages: Tick refused with one overlay area"; fail=1; }
mkdir -p t/st; printf 'Public Function F() As Integer\n  F = 7\nEnd Function\n' > t/st/C.cls; printf 'Option Page "STALE.PAG" = C\nOption Memory Reserved &H4000, &H4000\nPrint C.F()\nPrint "after"\n' > t/st/Main.bas
rm -rf t/files; o1=$(timeout 100 python3 ntcrun.py t/st/Main.bas '' t/st/C.cls --platform=cpm 2>&1); printf 'Option Page "STALE.PAG" = C\nOption Memory Reserved &H4000, &H4000\nPrint "new build"\nPrint C.F()\nPrint "after"\n' > t/st/Main.bas
o=$(NTC_KEEPPAGES=1 timeout 100 python3 ntcrun.py t/st/Main.bas 'x' t/st/C.cls --platform=cpm 2>&1)
echo "$o1" | grep -q "^7" && echo "$o" | grep -q "^The file is from another build" && echo "$o" | grep -q "^Overlay not loaded: STALE.PAG" && ! echo "$o" | grep -q "^after" && echo "ok   pages: a page file from another build refused" || { echo "FAIL pages: a page file from another build refused"; echo "$o" | tail -4; fail=1; }
printf 'Option Page "STALE.PAG" = C\nOption ROM Enable 7\nOption Memory Reserved &H4000, &H4000\nPrint C.F()\nPrint "after"\n' > t/st/Main.bas
rm -rf t/files; o1=$(timeout 100 python3 ntcrun.py t/st/Main.bas '' t/st/C.cls --platform=cpcfw 2>&1)
printf 'Option Page "STALE.PAG" = C\nOption ROM Enable 7\nOption Memory Reserved &H4000, &H4000\nPrint "load"; C.Load()\nPrint C.F()\nPrint "after"\n' > t/st/Main.bas
o=$(NTC_KEEPPAGES=1 timeout 100 python3 ntcrun.py t/st/Main.bas 'x' t/st/C.cls --platform=cpcfw 2>&1)
echo "$o1" | grep -q "^7" && echo "$o" | grep -q "^load-14" && echo "$o" | grep -q "^The file is from another build" && ! echo "$o" | grep -q "^after" && echo "ok   pages: a page file from another build refused (RAM pages, Load -14)" || { echo "FAIL pages: stale page RAM pages"; echo "$o" | tail -4; fail=1; }
rm -rf t/files t/pd; mkdir -p t/pd; cp ../src/bas/pages/* t/pd/
check "pages demo cpcfw (bare page names)" "^Final score 128 - thanks for playing" "$(timeout 200 python3 ntcrun.py t/pd/Main.bas '~x' t/pd/Title.cls t/pd/Level1.cls t/pd/Level2.cls t/pd/Maths.cls t/pd/Stars.cls t/pd/Credits.cls t/pd/Score.cls --platform=cpcfw 2>&1)"
rm -rf t/files; o=$(timeout 100 python3 ntcrun.py t/pd/Main.bas 'x' t/pd/Title.cls t/pd/Level1.cls t/pd/Level2.cls t/pd/Maths.cls t/pd/Stars.cls t/pd/Credits.cls t/pd/Score.cls --platform=cpm 2>&1 | head -0; rm -f t/files/A/MAIN.002; NTC_KEEPPAGES=1 timeout 100 python3 ntcrun.py t/pd/Main.bas 'x' t/pd/Title.cls t/pd/Level1.cls t/pd/Level2.cls t/pd/Maths.cls t/pd/Stars.cls t/pd/Credits.cls t/pd/Score.cls --platform=cpm 2>&1)
echo "$o" | grep -q "^Overlay not loaded: Stage1 (MAIN.002)" && echo "ok   pages: the message names the page and its file" || { echo "FAIL pages: the message names the page and its file"; echo "$o" | tail -4; fail=1; }
mkdir -p t/sj; printf 'Option Class Overlay "LEVEL1"\nPublic Function F() As Integer\n  F = 5\nEnd Function\n' > t/sj/Extra.cls; printf 'Public Function G() As Integer\n  G = Extra.F() + 1\nEnd Function\n' > t/sj/Lv.cls; printf 'Option Page "LEVEL1" = Lv\nOption Memory Reserved &H4000, &H4000\nPrint Lv.G(); Extra.F()\n' > t/sj/Main.bas
rm -rf t/files; o=$(node cli.js t/sj/Main.bas t/sj/Extra.cls t/sj/Lv.cls --platform=cpm --layout 2>&1 >/dev/null; timeout 100 python3 ntcrun.py t/sj/Main.bas '' t/sj/Extra.cls t/sj/Lv.cls --platform=cpm 2>&1)
echo "$o" | grep -q "^LAYOUT Page LEVEL1 (MAIN.001): lv [0-9]*, extra [0-9]*;" && echo "$o" | grep -q "^65" && echo "ok   pages: Option Class Overlay joins an Option Page" || { echo "FAIL pages: Option Class Overlay joins an Option Page"; fail=1; }
# a page class is self-contained: its own asm keyword and inline #asm go in its bank (not
# main memory), reached by its own code with a bare dw. Compile-time: the keyword body sits
# between ovl_pk_start and ovl_pk_end and there is no main "Inline assembly" section. Runtime:
# the bare-dw same-bank keyword call and the inline block run right (cpcmin, both modes)
rm -rf t/files t/pk; mkdir -p t/pk; cp pagekw/* t/pk/
o=$(node cli.js t/pk/Main.bas t/pk/Doubler.cls --platform=cpcfw 2>/dev/null)
echo "$o" | awk '/^ovl_pk_start:/{a=1} /^fn_doubler_dblkw:/{if(a)k=1} /^asm_[0-9].*:/{if(a)b=1} /^ovl_pk_end:/{a=0} END{exit (k&&b)?0:1}' \
  && ! echo "$o" | grep -q "; Inline assembly" \
  && echo "ok   pages: a class keeps its own #asm in its bank" || { echo "FAIL pages: a class keeps its own #asm in its bank"; fail=1; }
for m in --turbo ""; do
  rm -rf t/files; o=$(timeout 200 python3 ntcrun.py t/pk/Main.bas '' t/pk/Doubler.cls --platform=cpcfw $m 2>&1)
  echo "$o" | grep -q "^ANS42" && echo "$o" | grep -q "^DRV7" && echo "ok   pages: class #asm keyword runs in its bank ${m:-normal}" || { echo "FAIL pages: class #asm keyword runs in its bank ${m:-normal}"; echo "$o" | tail -4; fail=1; }
done
# a PUBLIC asm keyword in a page, called straight from main (far): the thread must switch the
# page in first (dw ntc_ovl_kwin, block ... ntc_ovl_kwback) - a bare dw would run whatever is in
# the window. Sub (Fill pokes 42 into #A000) and Function (Val returns 42) forms, both modes.
rm -rf t/files t/pkf; mkdir -p t/pkf; cp pkf/* t/pkf/
o=$(node cli.js t/pkf/Main.bas t/pkf/Art.cls --platform=cpcfw 2>/dev/null)
echo "$o" | grep -q "dw ntc_ovl_kwin, ovl_blk_pk" && echo "$o" | grep -q "dw ntc_ovl_kwback" \
  && echo "ok   pages: far asm keyword is wrapped with a page switch" || { echo "FAIL pages: far asm keyword wrapper"; fail=1; }
for m in --turbo ""; do
  rm -rf t/files; o=$(timeout 200 python3 ntcrun.py t/pkf/Main.bas '' t/pkf/Art.cls --platform=cpcfw $m 2>&1)
  echo "$o" | grep -q "^MEM42" && echo "$o" | grep -q "^VAL42" && echo "ok   pages: far asm keyword runs its page ${m:-normal}" || { echo "FAIL pages: far asm keyword runs its page ${m:-normal}"; echo "$o" | tail -4; fail=1; }
done
# the same on cpm (the Small one-overlay-area model): far keyword switches the class into the area
rm -rf t/files t/pkfs; mkdir -p t/pkfs; cp pkf/* t/pkfs/
o=$(timeout 200 python3 ntcrun.py t/pkfs/Main.bas '' t/pkfs/Art.cls --platform=cpm 2>&1)
echo "$o" | grep -q "^MEM42" && echo "$o" | grep -q "^VAL42" && echo "ok   pages: far asm keyword runs its page (cpm, Small)" || { echo "FAIL pages: far asm keyword (cpm, Small)"; echo "$o" | tail -4; fail=1; }
# page to page: a page class (Caller, PA) calling another page's asm keywords (Art, PK) - the
# caller's thread is in the window while Art's page is in, so kwin runs the call from a main-RAM
# copy of its n words (dw ntc_ovl_kwin, block, n ...), and comes back to the thread after them.
# Both modes on cpcmin (banks) and cpm (Small: the area is loaded over)
rm -rf t/pkp; mkdir -p t/pkp; cp pkp/* t/pkp/
for pl in cpcfw cpm; do for m in --turbo ""; do
  rm -rf t/files; o=$(timeout 200 python3 ntcrun.py t/pkp/Main.bas '' t/pkp/Art.cls t/pkp/Caller.cls --platform=$pl $m 2>&1)
  echo "$o" | grep -q "^VAL42" && echo "$o" | grep -q "^MEM42" && echo "$o" | grep -q "^PAGE43" && echo "ok   pages: page-to-page far asm keyword call $pl ${m:-normal}" || { echo "FAIL pages: page-to-page far asm keyword call $pl ${m:-normal}"; echo "$o" | tail -4; fail=1; }
done; done
# a class copied into two pages, with a procedure nothing calls: the copy table must not name a
# body that was never emitted (was "Label not found" at assembly). It compiles and assembles clean.
rm -rf t/cp; mkdir -p t/cp; cp copypage/* t/cp/
node cli.js t/cp/Main.bas t/cp/Level1.cls t/cp/Level2.cls t/cp/Stars.cls --platform=cpcfw 2>/dev/null > t/cp/out.asm
( cd t/cp && ${SJASMPLUS:-sjasmplus} --nologo --msg=err out.asm >/dev/null 2>&1 ) && echo "ok   pages: copied class with an uncalled procedure assembles" || { echo "FAIL pages: copied class with an uncalled procedure"; fail=1; }
# Option Page <startbank>, <addr>, <size>: like Option Reserve it reserves the window and
# builds the program round it (the program, stubs, library and variables stay out of the
# window), PLUS it sets the banking offset (startbank 0 = the window is page 0). Every startbank
# reserves - NTC_WINHOLE is 1 for 0 and for >=1 alike.
mkdir -p t/pgw
printf 'Option Deprecated\nOption Page 0, #4000, #4000\nPrint "hi"\nEnd\n' > t/pgw/win0.bas
printf 'Option Deprecated\nOption Page 1, #4000, #4000\nPrint "hi"\nEnd\n' > t/pgw/win1.bas
printf 'Option Deprecated\nOption Page 0, #4000, #4000\nOption Page 1, #4000, #4000\nEnd\n' > t/pgw/win2.bas
printf 'Option Deprecated\nOption Page 0, #4000\nEnd\n' > t/pgw/winbad.bas
node cli.js t/pgw/win0.bas --platform=cpc 2>/dev/null | grep -q "^NTC_WINHOLE[[:space:]]*equ 1" && echo "ok   Option Page 0: reserves and builds round (NTC_WINHOLE 1)" || { echo "FAIL Option Page 0: reserves and builds round"; fail=1; }
node cli.js t/pgw/win1.bas --platform=cpc 2>/dev/null | grep -q "^NTC_WINHOLE[[:space:]]*equ 1" && echo "ok   Option Page 1: reserves and builds round (NTC_WINHOLE 1)" || { echo "FAIL Option Page 1: reserves and builds round"; fail=1; }
node cli.js t/pgw/win0.bas --platform=zxn 2>/dev/null | grep -q "^NTC_WINHOLE[[:space:]]*equ 1" && echo "ok   Option Page 0: reserves on zxn too" || { echo "FAIL Option Page 0: reserves on zxn too"; fail=1; }
# with a paged class + Option Page 0, the page call/return stubs must stay out of the window
rm -rf t/pgw2; mkdir -p t/pgw2; cp $P/pages/*.cls t/pgw2/ 2>/dev/null
grep -v "Option Memory Reserved" $P/pages/Main.bas | sed "s/^Option Explicit/Option Explicit\nOption Deprecated\nOption Page 0, \&H4000, \&H4000/" > t/pgw2/Main.bas
node cli.js t/pgw2/Main.bas t/pgw2/*.cls --platform=cpcfw 2>/dev/null > t/pgw2/out.asm
(cd t/pgw2 && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --sym=syms out.asm >/dev/null 2>&1)
python3 -c "
import re,sys
bad=[(m.group(1),m.group(2)) for l in open('t/pgw2/syms') for m in [re.match(r'^(p_\w+_(?:c|in|r)):\s*EQU\s*(0x[0-9a-fA-F]+)',l)] if m and 0x4000<=int(m.group(2),16)<0x8000]
sys.exit(1 if bad else 0)" \
  && echo "ok   Option Page 0: page stubs stay out of the window" || { echo "FAIL Option Page 0: a page stub landed in the window"; fail=1; }
node cli.js t/pgw/win2.bas --platform=cpc 2>&1 >/dev/null | grep -q "given twice" && echo "ok   Option Page <n> refused: twice" || { echo "FAIL Option Page <n> refused: twice"; fail=1; }
node cli.js t/pgw/winbad.bas --platform=cpc 2>&1 >/dev/null | grep -q "three numbers" && echo "ok   Option Page <n> refused: not three numbers" || { echo "FAIL Option Page <n> refused: not three numbers"; fail=1; }
# Option Deprecated: the deprecated directives (Reserve, HighCode, Place, the Option Page window
# form, Option Safe Areas) FAIL without it and are allowed with it.
mkdir -p t/dep
printf 'Option Reserve &H8000, &H4000\nDim r As Integer\nr=1\nPrint r\nEnd\n' > t/dep/r.bas
node cli.js t/dep/r.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "Option Reserve is deprecated" && echo "ok   deprecated: Option Reserve fails without Option Deprecated" || { echo "FAIL deprecated: Option Reserve fails"; fail=1; }
printf 'Option Deprecated\nOption Reserve &H8000, &H4000\nDim r As Integer\nr=1\nPrint r\nEnd\n' > t/dep/rok.bas
node cli.js t/dep/rok.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "^ERR" && { echo "FAIL deprecated: Option Reserve with Option Deprecated"; fail=1; } || echo "ok   deprecated: Option Reserve allowed with Option Deprecated"
printf 'Option Deprecated\nOption HighCode\nDim r As Integer\nr=1\nPrint r\nEnd\n' > t/dep/hc.bas
printf 'Option HighCode\nDim r As Integer\nr=1\nPrint r\nEnd\n' > t/dep/hcno.bas
node cli.js t/dep/hcno.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "Option HighCode is deprecated" && echo "ok   deprecated: Option HighCode fails without Option Deprecated" || { echo "FAIL deprecated: Option HighCode fails"; fail=1; }
printf 'Option Page 1, &H4000, &H4000\nPrint "hi"\nEnd\n' > t/dep/pg.bas
node cli.js t/dep/pg.bas --platform=cpc 2>&1 >/dev/null | grep -q "Option Page <startbank>, <addr>, <size> is deprecated" && echo "ok   deprecated: Option Page window form fails without Option Deprecated" || { echo "FAIL deprecated: Option Page window form fails"; fail=1; }

rm -rf t/files t/od; mkdir -p t/od; cp $P/overlays/* t/od/
check "overlays demo cpcfw" "^Unload level 1: 0 - pages -C" "$(timeout 200 python3 ntcrun.py t/od/Main.bas '~x' t/od/Level1.cls t/od/Level2.cls --platform=cpcfw 2>&1)"
rm -rf t/files; check "overlays demo cpm" "^Unload level 2: 0 - level 2 0" "$(timeout 200 python3 ntcrun.py t/od/Main.bas '~x' t/od/Level1.cls t/od/Level2.cls --platform=cpm 2>&1)"
# interrupt classes (Option Class Interrupt rate | Frame): Tick at safe points, normal mode; cpc / cpcmin
# (NTC's interrupt handler) and cpcfw (a firmware fast ticker event)
for pl in cpc cpcfw; do
  rm -rf t/isl; mkdir -p t/isl; cp isl/* t/isl/
  o=$(timeout 200 python3 ntcrun.py t/isl/Main.bas '' t/isl/Music.cls t/isl/Fast.cls t/isl/Slow.cls t/isl/Frames.cls --platform=$pl 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/isl.txt)" ]; then echo "ok   interrupt classes $pl"; else echo "FAIL interrupt classes $pl"; echo "$o" | head -5; fail=1; fi
done
# more than 4 interrupt classes, and shared ones (Share n: turns, by weight, in the interrupts the fixed ones leave)
I2="t/isl2/F50.cls t/isl2/F10.cls t/isl2/S1a.cls t/isl2/S1b.cls t/isl2/S2a.cls t/isl2/S2b.cls t/isl2/S3a.cls t/isl2/S3b.cls"
for pl in cpc cpcfw; do
  rm -rf t/isl2; mkdir -p t/isl2; cp isl2/* t/isl2/
  o=$(timeout 200 python3 ntcrun.py t/isl2/Main.bas '' $I2 --platform=$pl 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/isl2.txt)" ]; then echo "ok   interrupt classes: 8, shared by weight $pl"; else echo "FAIL interrupt classes: 8, shared $pl"; echo "$o" | head -5; fail=1; fi
# DEPRECATED 20261208 - ROM library targets
#   o=$(timeout 200 python3 ntcrun.py t/isl2/Main.bas '' $I2 --library=rom --platform=$pl 2>&1 | grep -v "^--- ")
#   if [ "$o" == "$(cat ref/isl2.txt)" ]; then echo "ok   interrupt classes: 8, shared by weight $pl ROM"; else echo "FAIL interrupt classes: 8, shared $pl ROM"; echo "$o" | head -5; fail=1; fi
# END DEPRECATED 20261208 - ROM library targets
done
# the ZX Spectrum Next (zxn): the line interrupt every 52 lines (6 a frame, 300 a second, as the
# CPC's); its Frame really waits a frame (50 a second), so the 300 a second class is checked in a
# loop without Frame (Tick runs at safe points: a Frame wait has none); 8 classes; the Interrupt hook
rm -rf t/isl; mkdir -p t/isl; cp isl/* t/isl/; sed -i 's/^Do : Frame : Loop/Do : i = i + 1 : Loop/' t/isl/Main.bas
o=$(timeout 300 python3 ntcrun.py t/isl/Main.bas '' t/isl/Music.cls t/isl/Fast.cls t/isl/Slow.cls t/isl/Frames.cls --platform=zxn 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/isl.txt)" ]; then echo "ok   interrupt classes zxn"; else echo "FAIL interrupt classes zxn"; echo "$o" | head -5; fail=1; fi
rm -rf t/isl2; mkdir -p t/isl2; cp isl2/* t/isl2/; sed -i 's/^Do : Frame : Loop/Do : t0 = t0 + 0 : Loop/' t/isl2/Main.bas
o=$(timeout 300 python3 ntcrun.py t/isl2/Main.bas '' $I2 --platform=zxn 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/isl2.txt)" ]; then echo "ok   interrupt classes: 8, shared by weight zxn"; else echo "FAIL interrupt classes: 8, shared zxn"; echo "$o" | head -5; fail=1; fi
cp hook.bas t/hook.bas; o=$(timeout 60 python3 ntcrun.py t/hook.bas '' --platform=zxn 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook zxn"; else echo "FAIL hook zxn"; echo "$o" | head -3; fail=1; fi
printf 'Dim t0 As Integer, n As Integer\nt0 = Ticks\nDo : Frame : n = n + 1 : Loop Until Ticks - t0 >= 300\nPrint "frames"; n > 45; n < 56\n' > t/zfr.bas
check "Frame and Ticks zxn: 50 frames, 300 ticks a second" "^frames-1-1" "$(timeout 300 python3 ntcrun.py t/zfr.bas '' --platform=zxn 2>&1)"
# the NEX file and the start stub: the NMI buttons off (NextReg 6 bits 3, 4), DivMMC's automatic
# paging left on (10 bit 4: cut to RST 8 by #B8, #B9, #BB - esxDOS's calls), 28MHz (7 = 3), the
# slots (pages 16-21, then bank 5: 10, 11), the tilemap (#6B: on, 40 x 32, text mode), its
# palette, the line interrupt, a soft reset at the end
printf 'Print "Next"\n' > t/znex.bas
o=$(NTC_ZXNREGS=1 timeout 100 python3 ntcrun.py t/znex.bas '' --platform=zxn 2>&1)
python3 -c "
import sys; sys.path.insert(0, '.'); import zxnrun
b, pc, sp, e = zxnrun.read_nex('t/NTC.NEX')
sys.exit(0 if sorted(b) == [0, 1, 2, 5] and pc == 0x7E00 and sp == 0xBFFE else 1)" && echo "$o" | grep -q "^Next$" && echo "$o" | grep -q "^--- mmu 0 1 2 3 4 5 10 11$" \
  && echo "$o" | grep -q "^--- nextregs 02=01 06=00 07=03 0A=10 " && echo "$o" | grep -q " 6B=A9 6C=00 6E=20 6F=2C" && echo "$o" | grep -q "^--- palette 3/0=02 3/1=FC$" \
  && echo "$o" | grep -q "^--- halted (a soft reset: NextReg 2)" && echo "ok   zxn: the NEX file, the start stub (NMI off), the tilemap" || { echo "FAIL zxn: the NEX file, the start stub"; echo "$o" | tail -6; fail=1; }
node cli.js t/isl/Main.bas t/isl/Music.cls --platform=cpm 2>&1 >/dev/null | grep -q "Option Class Interrupt needs a CPC platform" && echo "ok   interrupt classes refused (cpm)" || { echo "FAIL interrupt classes refused"; fail=1; }
cp hook.bas t/hook.bas; o=$(timeout 60 python3 ntcrun.py t/hook.bas '' --platform=cpcfw 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook cpcfw"; else echo "FAIL hook cpcfw"; echo "$o" | head -3; fail=1; fi
# DEPRECATED 20261208 - ROM library targets: the ROM registry check (genrom.js)
# # Library: ROM - the ROM is made from the library and the registry adds nothing (else: run
# # genrom.js, which appends the new entries, then gen.js); the cpcfw demos and tests on the ROM
# for pl in cpcfw cpc cpcmin; do
#   o=$(node genrom.js $pl 2>&1); echo "$o" | grep -q "0 added, 0 gone" && echo "ok   ROM: $pl, registry unchanged" || { echo "FAIL ROM $pl: $o"; fail=1; }
# done
# END DEPRECATED 20261208 - ROM library targets
R="timeout 200 python3 ntcrun.py"
# DEPRECATED 20261208 - ROM library targets: the demos and tests on the ROM
# for pl in cpc cpcmin cpcfw; do
#   rm -rf t/isl; mkdir -p t/isl; cp isl/* t/isl/
#   o=$($R t/isl/Main.bas '' t/isl/Music.cls t/isl/Fast.cls t/isl/Slow.cls t/isl/Frames.cls --platform=$pl --library=rom 2>&1 | grep -v "^--- ")
#   if [ "$o" == "$(cat ref/isl.txt)" ]; then echo "ok   ROM: interrupt classes $pl"; else echo "FAIL ROM: interrupt classes $pl"; echo "$o" | head -5; fail=1; fi
# done
# rm -rf t/files; cp fs_fw.bas t/; o=$($R t/fs_fw.bas '' --platform=cpcmin --library=rom 2>&1 | grep -v "^--- ")
# if [ "$o" == "$(cat ref/fs_fw.txt)" ]; then echo "ok   ROM: files cpcmin"; else echo "FAIL ROM: files cpcmin"; echo "$o" | head -5; fail=1; fi
# rm -rf t/files; check "ROM: pages demo cpcmin" "^Final score 128 - thanks for playing" "$($R t/pd/Main.bas '~x' t/pd/Title.cls t/pd/Level1.cls t/pd/Level2.cls t/pd/Maths.cls t/pd/Stars.cls t/pd/Credits.cls t/pd/Score.cls --platform=cpcmin --library=rom 2>&1)"
# rm -rf t/files; check "ROM: overlays demo cpcmin" "^Unload level 1: 0 - pages -C" "$($R t/od/Main.bas '~x' t/od/Level1.cls t/od/Level2.cls --platform=cpcmin --library=rom 2>&1)"
# cp $P/memmap.bas t/ex/; check "ROM: memmap cpc" "^128K, 5 pages: main + 1 banks" "$($R t/ex/memmap.bas '~x~x' --platform=cpc --library=rom 2>&1)"
# o=$(timeout 60 python3 ntcrun.py t/hook.bas '' --platform=cpcfw --library=rom 2>&1 | grep -v "^--- ")
# if [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   ROM: hook"; else echo "FAIL ROM: hook"; echo "$o" | head -3; fail=1; fi
# rm -rf t/files; cp fs_fw.bas t/; o=$($R t/fs_fw.bas '' --platform=cpcfw --library=rom 2>&1 | grep -v "^--- ")
# if [ "$o" == "$(cat ref/fs_fw.txt)" ]; then echo "ok   ROM: files (AMSDOS)"; else echo "FAIL ROM: files"; echo "$o" | head -5; fail=1; fi
# rm -rf t/files; check "ROM: pages demo" "^Final score 128 - thanks for playing" "$($R t/pd/Main.bas '~x' t/pd/Title.cls t/pd/Level1.cls t/pd/Level2.cls t/pd/Maths.cls t/pd/Stars.cls t/pd/Credits.cls t/pd/Score.cls --platform=cpcfw --library=rom 2>&1)"
# rm -rf t/files; check "ROM: overlays demo" "^Unload level 1: 0 - pages -C" "$($R t/od/Main.bas '~x' t/od/Level1.cls t/od/Level2.cls --platform=cpcfw --library=rom 2>&1)"
# cp $P/memmap.bas t/ex/; check "ROM: memmap" "^128K, 5 pages: main + 1 banks" "$($R t/ex/memmap.bas '~x~x' --platform=cpcfw --library=rom 2>&1)"
# END DEPRECATED 20261208 - ROM library targets
printf 'Print "x"\n' > t/nr.bas
# DEPRECATED 20261208 - ROM library targets: the ROM not fitted, Option Library ROM's jump block. Option Library ROM and --library=rom are refused now:
# check "ROM: not fitted" "^ROM NTC CPCFW (NTCFW.ROM) not found" "$(NTC_XROM=  $R t/nr.bas 'x' --platform=cpcfw --library=rom 2>&1)"
# printf 'Option Library ROM\nPrint "x"\n' > t/nr2.bas
# node cli.js t/nr2.bas --platform=cpcfw 2>/dev/null | grep -q "^ntc_rj_block:" && node cli.js t/nr2.bas --platform=cpm 2>&1 >/dev/null | grep -q "no keyword library ROM for cpm" && echo "ok   ROM: Option Library ROM (cpcfw; refused on cpm)" || { echo "FAIL ROM: Option Library ROM"; fail=1; }
printf 'Option Library ROM\nPrint "x"\n' > t/nr2.bas
node cli.js t/nr2.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "Option Library ROM is deprecated" && node cli.js t/nr.bas --platform=cpcfw --library=rom 2>&1 >/dev/null | grep -q "Library: ROM is deprecated" && ! node cli.js t/nr.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "deprecated" && echo "ok   Library: ROM refused (deprecated)" || { echo "FAIL Library: ROM refused (deprecated)"; fail=1; }
# END DEPRECATED 20261208 - ROM library targets
# DEPRECATED 20261208 - ROM library targets: Graphics in a Library: ROM program, the keyword ROM sets
# # Graphics in a Library: ROM program (the Graphics code is in the program, @ramonly, with the ROM
# # off around its screen work); the sums of #C000 read the ROM there, so only the #4000 ones count
# for pl in cpc cpcmin; do
#   cp gfx/lines.bas t/; o=$($R t/lines.bas '' --platform=$pl --library=rom 2>&1 | grep -v "^--- " | awk '{sub(/:.*/, ":", $1); print $1, $2, $3}')
#   if [ "$o" == "$(awk '{sub(/:.*/, ":", $1); print $1, $2, $3}' ref/gfx_lines.txt)" ]; then echo "ok   ROM: Graphics lines $pl"; else echo "FAIL ROM: Graphics lines $pl"; echo "$o" | head -4; fail=1; fi
# done
# # keyword ROM sets of more than one ROM: forced with --cap (the @far sections move to ROM 2) and
# # --place (4 ROMs, far calls between ROMs 2, 3, 4), the harness fits them in slots 6, 5, 4, 3;
# # Memory, List, banks, interrupt classes while far calls run (normal mode), 8 interrupt classes
# rm -rf t/romset2 t/romset4
# for pl in cpc cpcmin cpcfw; do
#   node genrom.js $pl --cap=13000 --out=t/romset2 > /dev/null || { echo "FAIL ROM set: build $pl --cap"; fail=1; }
#   node genrom.js $pl --out=t/romset4 --place=ntc_memcore2:1,ntc_mem:2,ntc_memcopy:2,ntc_list:3,ntc_listsort:3 > /dev/null || { echo "FAIL ROM set: build $pl --place"; fail=1; }
# done
# cp list_t.bas mem_t.bas bank_t.bas t/; rm -rf t/irqfar t/isl2; cp -r irqfar isl2 t/
# for d in romset2 romset4; do
#   [ -f t/$d/NTCMIN2.ROM ] && [ -f t/$d/NTCFW2.ROM ] && [ -f t/$d/NTCCPC2.ROM ] && echo "ok   ROM set $d: more than one ROM" || { echo "FAIL ROM set $d: one ROM"; fail=1; }
#   for m in --turbo ""; do
#     for c in "cpc 128 list_cpc" "cpcmin 576 list_cpc"; do
#       set -- $c; o=$(NTC_ROMDIR=t/$d timeout 300 python3 ntcrun.py t/list_t.bas '' --library=rom --platform=$1 --ram=$2 $m 2>&1 | grep -v "^--- ")
#       if [ "$o" == "$(cat ref/$3.txt)" ]; then echo "ok   ROM set $d: list $1 ${m:-normal}"; else echo "FAIL ROM set $d: list $1 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
#     done
#     for c in "576 cpc" "128 cpcfw" "128 cpcmin"; do
#       set -- $c; o=$(NTC_ROMDIR=t/$d timeout 300 python3 ntcrun.py t/mem_t.bas '' --library=rom --platform=$2 --ram=$1 $m 2>&1 | grep -v "^--- ")
#       if [ "$o" == "$(cat ref/mem_$1.txt)" ]; then echo "ok   ROM set $d: memory $1K $2 ${m:-normal}"; else echo "FAIL ROM set $d: memory $1K $2 ${m:-normal}"; echo "$o" | head -5; fail=1; fi
#     done
#     for pl in cpc cpcmin cpcfw; do
#       o=$(NTC_ROMDIR=t/$d timeout 200 python3 ntcrun.py t/bank_t.bas '' --library=rom --platform=$pl --ram=576 $m 2>&1 | grep -v "^--- ")
#       if [ "$o" == "$(cat ref/bank_576.txt)" ]; then echo "ok   ROM set $d: banks $pl ${m:-normal}"; else echo "FAIL ROM set $d: banks $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
#     done
#   done
#   for pl in cpc cpcmin cpcfw; do
#     o=$(NTC_ROMDIR=t/$d timeout 300 python3 ntcrun.py t/irqfar/Main.bas '' t/irqfar/Count.cls --library=rom --platform=$pl --ram=576 2>&1 | grep -v "^--- ")
#     if [ "$o" == "$(cat ref/irqfar.txt)" ]; then echo "ok   ROM set $d: interrupts during far calls $pl"; else echo "FAIL ROM set $d: interrupts during far calls $pl"; echo "$o" | head -5; fail=1; fi
#     o=$(NTC_ROMDIR=t/$d timeout 200 python3 ntcrun.py t/isl2/Main.bas '' $I2 --library=rom --platform=$pl 2>&1 | grep -v "^--- ")
#     if [ "$o" == "$(cat ref/isl2.txt)" ]; then echo "ok   ROM set $d: 8 interrupt classes $pl"; else echo "FAIL ROM set $d: 8 interrupt classes $pl"; echo "$o" | head -5; fail=1; fi
#   done
# done
# mkdir -p t/romset1; cp t/romset2/NTCFW.ROM t/romset1/
# check "ROM set: a part missing" "^ROM NTCFW<n>.ROM not found: n = #0002" "$(NTC_ROMDIR=t/romset1 $R t/nr.bas 'x' --platform=cpcfw --library=rom 2>&1)"
# END DEPRECATED 20261208 - ROM library targets
# JS flavour (a flavour preprocessor: JS -> VB5 text -> the one parser): a JS program, a VB main
# with a JS class and module, a JS main with a JS class (#asm, Turbo), on the platforms, both modes;
# the translation itself (JS in, VB5 text out); the refused forms (one message each, the JS line)
rm -rf t/jsf; mkdir -p t/jsf; cp jsf/* t/jsf/
for pl in test cpc cpcfw cpm; do for m in --turbo ""; do
  o=$(timeout 100 python3 ntcrun.py t/jsf/demo.js '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/jsf_demo.txt)" ]; then echo "ok   JS: demo $pl ${m:-normal}"; else echo "FAIL JS: demo $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  o=$(timeout 100 python3 ntcrun.py t/jsf/Mixed.bas '' t/jsf/Counter.js t/jsf/Util.js --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/jsf_mixed.txt)" ]; then echo "ok   JS: VB main, JS class $pl ${m:-normal}"; else echo "FAIL JS: VB main, JS class $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  o=$(timeout 100 python3 ntcrun.py t/jsf/m2.js '' t/jsf/Counter.js --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/jsf_m2.txt)" ]; then echo "ok   JS: JS main, class, #asm $pl ${m:-normal}"; else echo "FAIL JS: JS main, class, #asm $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
o=$(node cli.js t/jsf/demo.js --platform=test --vb 2>&1)
if [ "$o" == "$(cat ref/jsf_demo_vb.txt)" ]; then echo "ok   JS: translation"; else echo "FAIL JS: translation"; diff <(echo "$o") ref/jsf_demo_vb.txt | head -5; fail=1; fi
o=$( (node cli.js t/jsf/bad.js --platform=test; node cli.js t/jsf/arrow.js --platform=test) 2>&1 >/dev/null | sed 's/^ERR [^:]*:/ERR X:/')
if [ "$o" == "$(cat ref/jsf_bad.txt)" ]; then echo "ok   JS: refused forms"; else echo "FAIL JS: refused forms"; echo "$o" | head -5; fail=1; fi
# PHP flavour (a flavour preprocessor: PHP -> VB5 text -> the one parser, like the JS one): a PHP
# program, a VB main with a PHP class and function file, a PHP main with a PHP class (#asm, Turbo),
# on the platforms, both modes; the translation (PHP in, VB5 text out); the refused forms
rm -rf t/phpf; mkdir -p t/phpf; cp phpf/* t/phpf/
for pl in test cpc cpcfw cpm; do for m in --turbo ""; do
  o=$(timeout 100 python3 ntcrun.py t/phpf/demo.php '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/phpf_demo.txt)" ]; then echo "ok   PHP: demo $pl ${m:-normal}"; else echo "FAIL PHP: demo $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  o=$(timeout 100 python3 ntcrun.py t/phpf/Mixed.bas '' t/phpf/Counter.php t/phpf/Util.php --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/phpf_mixed.txt)" ]; then echo "ok   PHP: VB main, PHP class $pl ${m:-normal}"; else echo "FAIL PHP: VB main, PHP class $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  o=$(timeout 100 python3 ntcrun.py t/phpf/m2.php '' t/phpf/Counter.php --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/phpf_m2.txt)" ]; then echo "ok   PHP: PHP main, class, #asm $pl ${m:-normal}"; else echo "FAIL PHP: PHP main, class, #asm $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
o=$(node cli.js t/phpf/demo.php --platform=test --vb 2>&1)
if [ "$o" == "$(cat ref/phpf_demo_vb.txt)" ]; then echo "ok   PHP: translation"; else echo "FAIL PHP: translation"; diff <(echo "$o") ref/phpf_demo_vb.txt | head -5; fail=1; fi
o=$( (node cli.js t/phpf/bad.php --platform=test) 2>&1 >/dev/null | sed 's/^ERR [^:]*:/ERR X:/')
if [ "$o" == "$(cat ref/phpf_bad.txt)" ]; then echo "ok   PHP: refused forms"; else echo "FAIL PHP: refused forms"; echo "$o" | head -5; fail=1; fi
# Locomotive BASIC flavour (the CPC's BASIC -> VB5 text): a type-in style listing (DATA / READ /
# RESTORE, DEF FN, SWAP, a / a% / a$, MID$ on the left, ON GOSUB, line number targets) on the
# platforms, both modes - with its warnings (the lines NTC can't do are left out); the translation
rm -rf t/loc; mkdir -p t/loc; cp loc/* t/loc/
for pl in test cpc cpcfw cpm; do for m in --turbo ""; do
  o=$(timeout 100 python3 ntcrun.py t/loc/classic.loc '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/loc_classic.txt)" ]; then echo "ok   Locomotive: classic $pl ${m:-normal}"; else echo "FAIL Locomotive: classic $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
# Locomotive files and keys: OPENOUT / PRINT #9 / CLOSEOUT, OPENIN / LINE INPUT #9 / EOF, INKEY(n), JOY(n)
for pl in cpcfw; do for m in --turbo ""; do
  rm -rf t/files
  o=$(timeout 100 python3 ntcrun.py t/loc/files.loc '{47}~~{76}' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/loc_files.txt)" ]; then echo "ok   Locomotive: files and keys $pl ${m:-normal}"; else echo "FAIL Locomotive: files and keys $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
o=$(node cli.js t/loc/classic.loc --platform=test --vb 2>/dev/null)
if [ "$o" == "$(cat ref/loc_classic_vb.txt)" ]; then echo "ok   Locomotive: translation"; else echo "FAIL Locomotive: translation"; diff <(echo "$o") ref/loc_classic_vb.txt | head -5; fail=1; fi
# Natural flavour (sentences -> VB5 text): a file natural all through (#ntc ... #endntc for the
# plain parts) with a class as its noun, on the platforms, both modes; #natural ... #endnatural
# parts in a plain file and inside a class's Sub; the translation; the messages for mistakes
rm -rf t/nat; mkdir -p t/nat; cp natural/* ../src/bas/natural_demo/* t/nat/
for pl in test cpc cpcfw cpm; do for m in --turbo ""; do
  o=$(timeout 100 python3 ntcrun.py t/nat/Main.nat '' t/nat/Door.cls --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/nat_demo.txt)" ]; then echo "ok   Natural: sentences $pl ${m:-normal}"; else echo "FAIL Natural: sentences $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  o=$(timeout 100 python3 ntcrun.py t/nat/Blocks.bas '' t/nat/Tally.cls --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/nat_blocks.txt)" ]; then echo "ok   Natural: #natural parts $pl ${m:-normal}"; else echo "FAIL Natural: #natural parts $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
# the examples: primes, Fibonacci, guess the number (typed), a bank (the class is the vocabulary),
# a turtle (words of your own), a robot in a maze (words of several words, state words)
for pl in test cpc cpcfw cpm; do for m in --turbo ""; do
  for e in "primes Primes.nat" "fib Fibonacci.nat" "bank Bank.nat Account.cls" "draw Draw.nat Turtle.cls" "maze Maze.nat Robot.cls"; do
    set -- $e
    o=$(timeout 100 python3 ntcrun.py t/nat/$2 '' ${3:+t/nat/$3} --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/nat_$1.txt)" ]; then echo "ok   Natural: $1 $pl ${m:-normal}"; else echo "FAIL Natural: $1 $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
  o=$(timeout 100 python3 ntcrun.py t/nat/Guess.nat '50\n25\n37\n31\n34\n32\n33\n' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/nat_guess.txt)" ]; then echo "ok   Natural: guess $pl ${m:-normal}"; else echo "FAIL Natural: guess $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
o=$(node cli.js t/nat/Words.nat t/nat/Tally.cls --platform=test 2>&1 | grep "^ERR")
if [ "$o" == "$(cat ref/nat_words.txt)" ]; then echo "ok   Natural: messages (a class's words, words of your own)"; else echo "FAIL Natural: messages (words)"; diff <(echo "$o") ref/nat_words.txt | head -5; fail=1; fi
o=$(node cli.js t/nat/Main.nat t/nat/Door.cls --platform=test --vb 2>/dev/null)
if [ "$o" == "$(cat ref/nat_demo_vb.txt)" ]; then echo "ok   Natural: translation"; else echo "FAIL Natural: translation"; diff <(echo "$o") ref/nat_demo_vb.txt | head -5; fail=1; fi
o=$(node cli.js t/nat/Errors.nat --platform=test 2>&1 | grep "^ERR")
if [ "$o" == "$(cat ref/nat_errors.txt)" ]; then echo "ok   Natural: messages"; else echo "FAIL Natural: messages"; diff <(echo "$o") ref/nat_errors.txt | head -5; fail=1; fi
# The ROM disc: the ROMDiscFS class (20261116-5: no longer volume R of FileSystem) - read-only files in
# ROMs, made by ntcRomDisc / genromdisc.js, here 2 ROMs with a file across them, in slots 10, 11:
# directory, Load, Open / ReadLine / Read / Eof, Exists, Size; cpc, cpcmin, cpcfw, both modes, Library:
# ROM; beside FileSystem (cpcmin, cpcfw: a disc file and a ROM file open at once); a part of the disc
# missing: no disc; no ROM disc fitted at all: NotFound; and cpc has no FileSystem class any more
sed 's/FileSystem\./ROMDiscFS./g' fs_none.bas > t/fs_rdnone.bas
for m in --turbo ""; do
  o=$(timeout 100 python3 ntcrun.py t/fs_rdnone.bas '' --platform=cpc $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/fs_none_cpc.txt)" ]; then echo "ok   ROMDiscFS with no ROM disc fitted cpc ${m:-normal}"; else echo "FAIL ROMDiscFS with no ROM disc cpc ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done
cp fs_none.bas t/fs_nonec.bas
node cli.js t/fs_nonec.bas --platform=cpc 2>&1 >/dev/null | grep -q "FileSystem (.*) is a library class this platform (cpc) hasn't" && echo "ok   cpc has no FileSystem class (the ROM disc is ROMDiscFS)" || { echo "FAIL cpc: FileSystem still there"; fail=1; }
pq2() { printf "$3" > t/E9.bas; node cli.js t/E9.bas --platform=cpcfw 2>&1 >/dev/null | grep -q "$2" && echo "ok   $1" || { echo "FAIL $1"; fail=1; }; }
pq2 "Option NoRomDisc refused (gone)" "Option NoRomDisc is gone" 'Option NoRomDisc\nEnd\n'
rm -rf t/rddisc t/rdhalf; node genromdisc.js t/rddisc rd/HELLO.TXT rd/BIG.BIN rd/SMALL.DAT > /dev/null
[ -f t/rddisc/NTCDISC2.ROM ] && echo "ok   ROMDISC: two ROMs" || { echo "FAIL ROMDISC: two ROMs"; fail=1; }
cp rd/rd_t.bas rd/rd_m.bas t/
# DEPRECATED 20261208 - ROM library targets: the --library=rom pass. As it was:
# for pl in cpc cpcmin cpcfw; do for m in --turbo "" "--library=rom"; do
for pl in cpc cpcfw; do for m in --turbo ""; do
# END DEPRECATED 20261208 - ROM library targets
  o=$(NTC_ROMDISC=t/rddisc/NTCDISC.ROM timeout 120 python3 ntcrun.py t/rd_t.bas '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/romdisc.txt)" ]; then echo "ok   ROMDiscFS $pl ${m:-normal}"; else echo "FAIL ROMDiscFS $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
# DEPRECATED 20261208 - ROM library targets: the --library=rom pass. As it was:
# for pl in cpcmin cpcfw; do for m in "" "--library=rom"; do
for pl in cpcfw; do for m in ""; do
# END DEPRECATED 20261208 - ROM library targets
  rm -rf t/files; o=$(NTC_ROMDISC=t/rddisc/NTCDISC.ROM timeout 120 python3 ntcrun.py t/rd_m.bas '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/romdisc_m.txt)" ]; then echo "ok   ROMDiscFS beside FileSystem $pl ${m:-normal}"; else echo "FAIL ROMDiscFS beside FileSystem $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
mkdir -p t/rdhalf; cp t/rddisc/NTCDISC.ROM t/rdhalf/
check "ROMDISC: a part missing" "^select R -2" "$(NTC_ROMDISC=t/rdhalf/NTCDISC.ROM timeout 120 python3 ntcrun.py t/rd_t.bas '' --platform=cpc 2>&1)"
# Option PressAnyKeyOnEnd "message": at End (here in a Sub), Error and the last line, the message
# and a key; without a key it waits (not halted)
printf 'Option PressAnyKeyOnEnd "Done - press a key"\nPrint "a";\nQuit\nPrint "b"\nSub Quit()\n  End\nEnd Sub\n' > t/pak1.bas
printf 'Option PressAnyKeyOnEnd\nPrint "c"\n' > t/pak2.bas
printf 'Option PressAnyKeyOnEnd "Oops - a key"\nError "bad"\n' > t/pak3.bas
for pl in test cpc cpcfw cpm; do
  check "PressAnyKeyOnEnd End in a Sub $pl" "^Done - press a key" "$(timeout 60 python3 ntcrun.py t/pak1.bas 'x' --platform=$pl 2>&1)"
  check "PressAnyKeyOnEnd last line $pl" "^Press any key" "$(timeout 60 python3 ntcrun.py t/pak2.bas 'x' --platform=$pl 2>&1)"
  check "PressAnyKeyOnEnd Error $pl" "^Oops - a key" "$(timeout 60 python3 ntcrun.py t/pak3.bas 'x' --platform=$pl 2>&1)"
done
o=$(NTC_NOENDKEY=1 timeout 60 python3 ntcrun.py t/pak1.bas '' --platform=cpm 2>&1)
echo "$o" | grep -q "^--- NOT halted" && ! echo "$o" | grep -q "^b" && echo "ok   PressAnyKeyOnEnd waits for the key" || { echo "FAIL PressAnyKeyOnEnd waits for the key"; fail=1; }
# DEPRECATED 20261208 - ROM library targets
# check "PressAnyKeyOnEnd ROM cpcfw" "^Done - press a key" "$(timeout 60 python3 ntcrun.py t/pak1.bas 'x' --platform=cpcfw --library=rom 2>&1)"
# END DEPRECATED 20261208 - ROM library targets
# Option NoTurbo: one copy of everything (normal mode), Turbo On / Off do nothing; still runs
(echo "Option NoTurbo"; cat $P/shellsort.bas) > t/ssn.bas; cp $P/shellsort.bas t/ss.bas
node cli.js t/ss.bas > t/ss.asm 2>/dev/null; node cli.js t/ssn.bas > t/ssn.asm 2> t/ssn.err
if [ $(grep -c "^p_shellsort" t/ssn.asm) -lt $(grep -c "^p_shellsort" t/ss.asm) ] && grep -q "Turbo On does nothing" t/ssn.err; then echo "ok   Option NoTurbo one copy"; else echo "FAIL Option NoTurbo one copy"; fail=1; fi
check "Option NoTurbo runs" "^6 8 9 26 26 31 34 34 34 35" "$(timeout 100 python3 cpcrun.py t/ssn.bas '300\ntnx' 2>&1)"
# List class: linked lists in the heap (D pages, or Small's main RAM); both modes
for m in --turbo ""; do
  for c in "cpc 128 list_cpc" "cpcfw 576 list_cpc" "cpc 64 list_64" "cpm 128 list_cpm" "test 128 list_test"; do
    set -- $c; cp list_t.bas t/
    o=$(timeout 300 python3 ntcrun.py t/list_t.bas '' --platform=$1 --ram=$2 $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/$3.txt)" ]; then echo "ok   list $1 ${2}K ${m:-normal}"; else echo "FAIL list $1 ${2}K ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
cp $P/lists.bas t/ex/
for pl in cpc cpcfw cpm test; do check "lists demo $pl" "^235 players with 5000 or more" "$(timeout 300 python3 ntcrun.py t/ex/lists.bas '~x' --platform=$pl 2>&1)"; done
# Function calls inside expressions: the caller's temps survive (both modes, cpc and cpm)
for m in --turbo ""; do for pl in test cpm; do
  cp temps.bas t/; o=$(timeout 60 python3 ntcrun.py t/temps.bas '' --platform=$pl $m 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/temps.txt)" ]; then echo "ok   temps across calls $pl ${m:-normal}"; else echo "FAIL temps across calls $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
done; done
# System.HasCapability / CommandLine: CP/M has the command tail (kept over a disc call), the CPC asks
cp $P/cmdline.bas t/ex/
check "command line cpm" "^3 words" "$(timeout 60 python3 ntcrun.py t/ex/cmdline.bas '' --platform=cpm --cmdline='hello there  world' 2>&1)"
check "command line cpc asks" "^2 words" "$(timeout 60 python3 ntcrun.py t/ex/cmdline.bas 'a bb\n' --platform=cpc 2>&1)"
printf 'Dim cl As String\ncl = System.CommandLine\nPrint FileSystem.Exists("NONE.TXT"); "["; cl; "]"; System.HasCapability("files"); System.HasCapability("x")\n' > t/cl2.bas
check "command line after a disc call" "^0\[FILE.TXT\]-10" "$(timeout 60 python3 ntcrun.py t/cl2.bas '' --platform=cpm --cmdline='file.txt' 2>&1)"
# the tutorial's examples compile, and print what the pages say
o=$(timeout 900 python3 tutcheck.py 2>&1); if [ $? -eq 0 ]; then echo "ok   tutorial examples ($(echo "$o" | tail -1))"; else echo "FAIL tutorial examples"; echo "$o" | tail -12; fail=1; fi
# interrupt classes at the real CPC's speed (cpctime.py): no interrupts lost while text is drawn
# (it held them off: 1 tick in 4 got through), and the frame class runs 50 times a second
rm -rf t/ir; mkdir -p t/ir; cp $P/interrupts/*.cls t/ir/; sed 's/^Loop Until Inkey <> 0/Loop Until Ticks >= 600/' $P/interrupts/Main.bas > t/ir/Main.bas
o=$(timeout 600 python3 cpctime.py t/ir/Main.bas '' t/ir/Clock.cls t/ir/Star.cls --platform=cpc 2>&1)   # (20261210-1: was cpcmin - NTC's own interrupt handler, as cpc's)
st=$(echo "$o" | sed -n 's/^Clock ticked 2 times, the star \([0-9]*\).*/\1/p'); tm=$(echo "$o" | sed -n 's/.*CPC time \([0-9.]*\) s/\1/p')
if [ -n "$st" ] && [ "$st" -ge 85 ] && awk "BEGIN { exit !($tm < 2.1) }"; then echo "ok   interrupt classes on time (star $st in ${tm}s)"; else echo "FAIL interrupt classes on time"; echo "$o" | tail -3; fail=1; fi
# Vector3D (bas/cube3d): turns and perspective to known pixels; the demo runs on cpc and, with
# Spin as an overlay class in a RAM page, on cpcmin
cp v3d/proj.bas t/; o=$(timeout 60 python3 ntcrun.py t/proj.bas '' $P/cube3d/Vector3D.cls --platform=cpc 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/v3d.txt)" ]; then echo "ok   Vector3D projection"; else echo "FAIL Vector3D projection"; echo "$o" | head -4; fail=1; fi
rm -rf t/c3 t/files; mkdir -p t/c3; cp $P/cube3d/* t/c3/
for pl in cpc cpcfw; do check "cube3d demo $pl" "^Bye" "$(timeout 300 python3 ntcrun.py t/c3/Main.bas '3~~~D~~~A~~~C~~~T~~~4~~~X' t/c3/Vector3D.cls t/c3/Spin.cls --platform=$pl 2>&1)"; done
# cpm (an Amstrad CPC): CP/M 2.2 draws on #C000, CP/M Plus on block 1 from its copy in common
# memory (C1 / C2); the shape off again at the end: no screen byte left set
for v in 22 31; do o=$(NTC_CPMVER=$v NTC_GFXCHK=1 timeout 300 python3 ntcrun.py t/c3/Main.bas '3~~~D~~~A~~~C~~~T~~~4~~~X' t/c3/Vector3D.cls t/c3/Spin.cls --platform=cpm 2>&1)
  check "cube3d demo cpm $v" "^Bye" "$o"; check "cube3d demo cpm $v screen clean" "screen bytes set: 0$" "$o"; done
# CITY3D (bas/city3d): a few frames on cpcfw with the keys held (turn, climb, roll), then Q
rm -rf t/city; mkdir -p t/city; cp $P/city3d/* t/city/
check "city3d demo cpcfw" "^Bye" "$(timeout 300 python3 ntcrun.py t/city/Main.bas " {8}{8}{63}{63}{31}{31}~~~~{67}" t/city/City.cls --platform=cpcfw 2>&1)"
# AUCKLAND (bas/auckland, tools/s3dmake): a made-up town (s3d/mkcut.py) through the converter
# (s3d/make.js runs s3dmake.html's code), then the demo reads it (4MB) and flies a few frames: view
# 2, a pause (P, P), then Q - the frames and the most lines drawn in one
python3 s3d/mkcut.py t/syn.txt.gz && node s3d/make.js ../tools/s3dmake/s3dmake.html t/syn.txt.gz t/SYN.DAT TESTTOWN > t/syn.log 2>&1
check "s3dmake test town" "576 buildings" "$(cat t/syn.log)
--- halted"
# made smaller ("At most" 22K): minor roads, then small buildings, then trees go (the 1MB Next's 528K)
check "s3dmake fitted: trees last" "to fit: 6 minor road pieces, 109 small buildings and 81 trees left out" "$(node s3d/make.js ../tools/s3dmake/s3dmake.html t/syn.txt.gz t/SYN2.DAT TESTTOWN 22 2>&1)
--- halted"
# a start of one's own: a street's name (s3dmake's "Start at")
check "s3dmake start at a street" "start: Test Street (its end at 0, 900)" "$(node s3d/make.js ../tools/s3dmake/s3dmake.html t/syn.txt.gz t/SYN3.DAT TESTTOWN 3968 'test street' 2>&1)
--- halted"
# an area of its own (s3dmake's "Only the area round"): a 1 km square round Test Hill, every detail
check "s3dmake area" "world 1.2 x 1.2 km: 3 x 3 tiles" "$(node s3d/make.js ../tools/s3dmake/s3dmake.html t/syn.txt.gz t/SYN4.DAT TESTTOWN 3968 '' 'test hill' 1 2>&1)
--- halted"
rm -rf t/akm t/s3df; mkdir -p t/akm t/s3df/A; cp $P/auckland/* t/akm/; cp t/SYN.DAT t/s3df/A/AUCKLAND.DAT
o=$(NTC_FILES=$PWD/t/s3df NTC_AMSDOS=1 timeout 300 python3 ntcrun.py t/akm/Main.bas " ~~~~~~~~~~~~~~~~~~~~~~~~2~~~~~~~~~~~~p~~~~~~~~p~~~~~~~~~~~~{67}{67}{67}" t/akm/S3d.cls --platform=cpcfw --ram=4160 2>&1)
check "auckland demo cpcfw" "^Bye - [3-9][0-9]* frames, up to [1-9][0-9][0-9][0-9]* lines" "$o"
# the same on the ZX Spectrum Next (zxn): the town's 2 blocks in the NEX file (Option NexData), Layer 2,
# Q held at the end ({16*}); a picture of view 2 with lines on it
rm -rf t/akn; mkdir -p t/akn; cp $P/auckland/Main.bas $P/auckland/S3d.cls t/akn/; cp t/SYN.DAT t/akn/AUCKLAND.DAT
sed -i 's/^Option SaveNex "AUCKLAND.DAT", 3, 4, 6 To 11, 22 To 107/Option SaveNex "AUCKLAND.DAT", 3, 4/; s/^Const NEX_BLOCKS = 94/Const NEX_BLOCKS = 2/' t/akn/Main.bas
o=$(NTC_LIMIT=40000 timeout 600 python3 ntcrun.py t/akn/Main.bas " ~~~~~~~~~~~~~~~~~~~~~~~~2~~~~~~~~~~~~p~~~~~~~~p~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~{16*}" t/akn/S3d.cls --platform=zxn 2>&1)
check "auckland demo zxn" "^Bye - [3-9][0-9]* frames, up to [1-9][0-9][0-9][0-9]* lines" "$o"
# the ternary back-face test's copy (bas/auckland_tern): the same flight, walls facing away left out
rm -rf t/akt; mkdir -p t/akt; cp $P/auckland_tern/Main.bas $P/auckland_tern/S3d.cls t/akt/; cp t/SYN.DAT t/akt/AUCKLAND.DAT
sed -i 's/^Option SaveNex "AUCKLAND.DAT", 3, 4, 6 To 11, 22 To 107/Option SaveNex "AUCKLAND.DAT", 3, 4/; s/^Const NEX_BLOCKS = 94/Const NEX_BLOCKS = 2/' t/akt/Main.bas
o=$(NTC_PEEK=w_cull NTC_LIMIT=40000 timeout 600 python3 ntcrun.py t/akt/Main.bas " ~~~~~~~~~~~~~~~~~~~~~~~~2~~~~~~~~~~~~p~~~~~~~~p~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~{16*}" t/akt/S3d.cls --platform=zxn 2>&1)
if echo "$o" | grep -qE "^Bye - [3-9][0-9]* frames" && echo "$o" | grep -qE "^--- peek w_cull = [1-9][0-9]*"; then echo "ok   auckland_tern zxn: walls left out"; else echo "FAIL auckland_tern zxn"; echo "$o" | tail -5; fail=1; fi
# the blocks' copy (bas/auckland_block, the Next): the buildings as solid blocks over a floating
# horizon, nearest first - the same flight; Layer 2 well covered (the blocks' fills)
rm -rf t/akb; mkdir -p t/akb; cp $P/auckland_block/Main.bas $P/auckland_block/S3d.cls t/akb/; cp t/SYN.DAT t/akb/AUCKLAND.DAT
sed -i 's/^Option SaveNex "AUCKLAND.DAT", 3, 4, 6 To 11, 22 To 107/Option SaveNex "AUCKLAND.DAT", 3, 4/; s/^Const NEX_BLOCKS = 94/Const NEX_BLOCKS = 2/' t/akb/Main.bas
o=$(NTC_LIMIT=40000 timeout 600 python3 ntcrun.py t/akb/Main.bas " ~~~~~~~~~~~~~~~~~~~~~~~~2~~~~~~~~~~~~p~~~~~~~~p~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~{16*}" t/akb/S3d.cls --platform=zxn 2>&1)
o2=$(NTC_SHOT=t/akb/s.png NTC_LIMIT=6000 timeout 600 python3 ntcrun.py t/akb/Main.bas " ~~~~~~~~~~~~2" t/akb/S3d.cls --platform=zxn 2>&1)
if echo "$o" | grep -qE "^Bye - [3-9][0-9]* frames" && echo "$o2" | grep -qE "^--- layer 2: [1-9][0-9]{3,} pixels set"; then echo "ok   auckland_block zxn: blocks"; else echo "FAIL auckland_block zxn"; echo "$o" | tail -4; echo "$o2" | tail -3; fail=1; fi
# the wall masks' copy (bas/auckland_mask): S3D2 data (s3dmake's masks: a byte a wall, the directions
# it is seen from); the same flight, walls facing away left out, and the original refuses S3D2
node s3d/make.js ../tools/s3dmake/s3dmake.html t/syn.txt.gz t/SYN2M.DAT TESTTOWN 3968 '' '' 3 masks > /dev/null 2>&1
rm -rf t/akk; mkdir -p t/akk; cp $P/auckland_mask/Main.bas $P/auckland_mask/S3d.cls t/akk/; cp t/SYN2M.DAT t/akk/AUCKLAND.DAT
sed -i 's/^Option SaveNex "AUCKLAND.DAT", 3, 4, 6 To 11, 22 To 107/Option SaveNex "AUCKLAND.DAT", 3, 4/; s/^Const NEX_BLOCKS = 94/Const NEX_BLOCKS = 2/' t/akk/Main.bas
o=$(NTC_PEEK=w_cull NTC_LIMIT=40000 timeout 600 python3 ntcrun.py t/akk/Main.bas " ~~~~~~~~~~~~~~~~~~~~~~~~2~~~~~~~~~~~~p~~~~~~~~p~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~{16*}" t/akk/S3d.cls --platform=zxn 2>&1)
rm -rf t/akr; mkdir -p t/akr; cp t/akn/Main.bas t/akn/S3d.cls t/akr/; cp t/SYN2M.DAT t/akr/AUCKLAND.DAT
o2=$(NTC_LIMIT=8000 timeout 600 python3 ntcrun.py t/akr/Main.bas " ~~" t/akr/S3d.cls --platform=zxn 2>&1)
if echo "$o" | grep -qE "^Bye - [3-9][0-9]* frames" && echo "$o" | grep -qE "^--- peek w_cull = [1-9][0-9]*" && echo "$o2" | grep -q "not S3D data"; then echo "ok   auckland_mask zxn: wall masks (S3D2)"; else echo "FAIL auckland_mask zxn"; echo "$o" | tail -5; echo "$o2" | tail -3; fail=1; fi
o=$(NTC_SHOT=t/akn/s.png NTC_LIMIT=6000 timeout 600 python3 ntcrun.py t/akn/Main.bas " ~~~~~~~~~~~~2" t/akn/S3d.cls --platform=zxn 2>&1)
echo "$o" | grep -qE "^--- layer 2: [1-9][0-9]{3,} pixels set" && echo "$o" | grep -q "^SPEED [0-9]*M  HEIGHT 150M  FPS" && echo "ok   auckland zxn: Layer 2 drawn" || { echo "FAIL auckland zxn: Layer 2 drawn"; echo "$o" | tail -4; fail=1; }
# AUCKLINK (tools/s3dpi, bas/aucklink): the coprocessor's engine in C - the link simulated (packets,
# the status block, the lists in the card's ROM) on the made-up town; then the CPC side, with no
# card, draws the list sim wrote (FRAME.LST)
gcc -O2 -o t/s3dsim ../tools/s3dpi/sim.c ../tools/s3dpi/card.c ../tools/s3dpi/s3dpi.c 2> t/s3dsim.err
o=$(t/s3dsim t/SYN.DAT 1 3 t/syn 2>&1; echo "--- halted")
check "s3dpi: the link simulated" "^frame 2: seq 3, list 1, [1-9][0-9]* lines" "$o"
rm -rf t/alk; mkdir -p t/alk/A; cp $P/aucklink/* t/alk/; cp t/syn.LST t/alk/A/FRAME.LST
o=$(NTC_LIMIT=4000 NTC_FILES=$PWD/t/alk NTC_AMSDOS=1 NTC_GFXCHK=1 timeout 300 python3 ntcrun.py t/alk/Main.bas "" t/alk/Link.cls --platform=cpcfw 2>&1)
check "aucklink: a card's list drawn (no card)" "drawing FRAME.LST" "$(echo "$o"; echo '--- halted')"
# CHIP-8 (bas/chip8): the interpreter run headless on the test console - the embedded demo ROM
# draws the font digits 1 2 3 (FX29 / DXYN), does ADD-with-carry (VF) and BCD (FX33 / FX65), and
# stops in a jump-to-itself; the printed display and registers checked against ref/chip8.txt
o=$(timeout 60 python3 ntcrun.py $P/chip8/Main.bas "" --platform=test 2>&1 | grep -avE "^--- |WARN")
if [ "$o" == "$(cat ref/chip8.txt)" ]; then echo "ok   CHIP-8 interpreter"; else echo "FAIL CHIP-8 interpreter"; diff <(echo "$o") ref/chip8.txt | head; fail=1; fi
# Option Reserve builds round the range: a program too big for #0040-#3FFF goes on above #8000
cp hole.bas t/
for pl in cpc cpcfw; do check "Option Reserve round the hole $pl" "^a3 7 big at .* end [89]" "$(timeout 60 python3 ntcrun.py t/hole.bas '' --platform=$pl 2>&1)"; done
# msxdos (MSX-DOS 2 / Nextor, msxrun.py: the mapper, the frame interrupt): the language tests, the
# Interrupt hook, the Memory class on a 512K mapper (the CPC 576K's results: the same pages and banks)
for f in vb_test sieve; do cp $P/$f.bas t/m_$f.bas; done
check "vb_test msxdos" "64 tests, 0 failed" "$(timeout 200 python3 msxrun.py t/m_vb_test.bas 'x' 2>&1)"
check "sieve msxdos" "168 primes" "$(timeout 200 python3 msxrun.py t/m_sieve.bas 'x' 2>&1)"
cp hook.bas t/hook_msx.bas; o=$(timeout 100 python3 msxrun.py t/hook_msx.bas '' 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/hook.txt)" ]; then echo "ok   hook msxdos"; else echo "FAIL hook msxdos"; fail=1; fi
{ printf 'Option Deprecated\nOption Memory CPCExpansion 33\n'; cat mem_t.bas; } > t/mem_msx.bas; o=$(timeout 200 python3 msxrun.py t/mem_msx.bas '' 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/mem_576.txt)" ]; then echo "ok   memory msxdos 576K"; else echo "FAIL memory msxdos 576K"; echo "$o" | head -5; fail=1; fi
# colecovision (a cartridge, bare metal + the ROM keys): the ball test (coleco/ball) built by
# tools/coleco/build.js and walked round the screen by run.mjs (a model of the hardware: no NMI on,
# VDP timing, no ROM writes) - when its z80-emulator is installed (npm install in tools/coleco)
if [ -d ../tools/coleco/node_modules ]; then
  o=$(node ../tools/coleco/build.js t/ball.col coleco/ball/Main.bas coleco/ball/Coleco.cls 2>&1 && timeout 300 node ../tools/coleco/run.mjs t/ball.col 2>&1)
  if [ $? == 0 ] && echo "$o" | grep -q "^PASS"; then echo "ok   ball colecovision"; else echo "FAIL ball colecovision"; echo "$o" | tail -5; fail=1; fi
else
  echo "skip ball colecovision (npm install in tools/coleco)"
fi
# Option HighCode (cpcfw): code past #4000 to #C000 (copied up from the file's #4000-#7FFF), Option Place
# keeps a class's code low, the data from #8000
mkdir -p t/hc; cp hcode/*.bas hcode/*.cls t/hc/
check "Option HighCode / Option Place cpcfw" "^a3 7 b1 \([0-9A-F]\{1,3\}\|[1-3][0-9A-F]\{3\}\) b2 C000 low [0-9A-F]\{1,3\} arr 8" "$(timeout 60 python3 ntcrun.py t/hc/Main.bas '' t/hc/Low.cls --platform=cpcfw 2>&1)"
# Option HighCode with Option Buffer at an address under the window: no code in the buffer (20261208-6)
check "Option HighCode + Option Buffer &H3F80 cpcfw" "^sum 210" "$(timeout 60 python3 ntcrun.py t/hc/Buf.bas '' --platform=cpcfw 2>&1)"
# Rnd(variable), Randomize variable: their keywords on their own (they share Rnd(literal)'s and Randomize literal's code)
cp rndv_t.bas t/
for pl in cpm cpcfw; do
  o=$(timeout 100 python3 ntcrun.py t/rndv_t.bas '' --platform=$pl 2>&1 | grep -v "^--- " | tr '\n' ' ')
  if [ "$o" == "rnd-1-1 " ]; then echo "ok   Rnd, Randomize with variables $pl"; else echo "FAIL Rnd, Randomize with variables $pl: $o"; fail=1; fi
done
# FileSystem ForReadRaw: a headerless file read to its last record, #1A bytes kept; Eof reads ahead
for pl in cpcfw; do
  rm -rf t/files; mkdir -p t/files/A; cp raw_t.bas t/
  python3 -c "d = bytearray((i * 7 + 1) & 0x7F for i in range(300)); d[10] = 0x1A; d[200] = 0x1A; d[299] = 0x55; open('t/files/A/RAW.COM', 'wb').write(d)"
  o=$(timeout 120 python3 ntcrun.py t/raw_t.bas '' --platform=$pl 2>&1 | grep -v "^--- " | tr '\n' ' ')
  if echo "$o" | grep -q "text10 raw38426782685 eof384-1"; then echo "ok   FileSystem ForReadRaw $pl"; else echo "FAIL FileSystem ForReadRaw $pl: $o"; fail=1; fi
done
# Option Memory in a #If: only the one that is on counts (CyborgOS: fewer pages with Library: ROM)
printf 'Option Deprecated\n#If NTC_LIBRARY_ROM Then\nOption Memory CPCExpansion 33\n#Else\nOption Memory CPCExpansion 193\n#End If\nPrint 1\n' > t/memif.bas
# DEPRECATED 20261208 - ROM library targets: the #If NTC_LIBRARY_ROM side (equ 8) is not built; the #Else side is still checked. As it was:
# a1=$(node cli.js t/memif.bas --platform=cpcfw 2>/dev/null | grep "^NTC_MEMBANKS"); a2=$(node cli.js t/memif.bas --platform=cpcfw --library=rom 2>/dev/null | grep "^NTC_MEMBANKS")
# if echo "$a1" | grep -q "equ 48" && echo "$a2" | grep -q "equ 8"; then echo "ok   Option Memory in #If"; else echo "FAIL Option Memory in #If: $a1 / $a2"; fail=1; fi
a1=$(node cli.js t/memif.bas --platform=cpcfw 2>/dev/null | grep "^NTC_MEMBANKS")
if echo "$a1" | grep -q "equ 48"; then echo "ok   Option Memory in #If"; else echo "FAIL Option Memory in #If: $a1"; fail=1; fi
# END DEPRECATED 20261208 - ROM library targets
# Graphics: XOR lines in modes 0, 1, 2 on #C000 and on #4000 (double buffering), cpc and cpcmin
for pl in cpc cpcfw; do
  cp gfx/lines.bas t/; o=$(timeout 300 python3 ntcrun.py t/lines.bas '' --platform=$pl 2>&1 | grep -v "^--- ")
  if [ "$o" == "$(cat ref/gfx_lines.txt)" ]; then echo "ok   Graphics lines $pl"; else echo "FAIL Graphics lines $pl"; echo "$o" | head -4; fail=1; fi
done
# Graphics on the ZX Spectrum Next (zxn, Layer 2): the pixels of the buffer shown - one buffer: 518;
# double buffering, a line drawn twice (off again), one of 91 flipped: 91
for c in "1 518 0" "2 91 -1"; do
  set -- $c; cp gfx/lines_zxn.bas t/
  o=$(NTC_SHOT=t/lz.png timeout 120 python3 ntcrun.py t/lines_zxn.bas "$1" --platform=zxn 2>&1)
  echo "$o" | grep -q "^--- layer 2: $2 pixels set" && echo "$o" | grep -q "^width320 back0 buffering$3" && echo "ok   Graphics lines zxn ($2)" || { echo "FAIL Graphics lines zxn ($2)"; echo "$o" | tail -4; fail=1; }
done
# For loops up to 32767 / down to -32768 end (they looped for ever when the step wrapped)
for m in --turbo ""; do
  cp for_end.bas t/; o=$(timeout 60 python3 ntcrun.py t/for_end.bas '' --platform=test $m 2>&1 | grep -v "^--- " | tr '\n' ' ')
  if [ "$o" == "a8-32768 b3 c8 d9 e2 f3 g55 h22 " ]; then echo "ok   for at the Integer ends ${m:-normal}"; else echo "FAIL for at the Integer ends ${m:-normal}: $o"; fail=1; fi
done
# the sort timing demo: 300 nodes, a turbo and a normal sort, both in order
cp $P/sorttime.bas t/ex/
for pl in cpc cpcfw cpm test; do
  o=$(timeout 300 python3 ntcrun.py t/ex/sorttime.bas '300\nTNX' --platform=$pl 2>&1)
  if [ "$(echo "$o" | grep -c '^in order')" == "2" ] && ! echo "$o" | grep -q "NOT IN"; then echo "ok   sorttime $pl"; else echo "FAIL sorttime $pl"; echo "$o" | tail -5; fail=1; fi
done
# Private Paged variables and local memory in an overlay class (with a List); both modes
for m in --turbo ""; do
  for pl in cpcfw; do
    rm -rf t/files t/pvar; mkdir -p t/pvar; cp pvar/* t/pvar/
    o=$(timeout 300 python3 ntcrun.py t/pvar/Main.bas '' t/pvar/Shop.cls --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/pvar.txt)" ]; then echo "ok   paged variables $pl ${m:-normal}"; else echo "FAIL paged variables $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
# Loader: one method, Load, from where the program was run (cpcfw / cpcmin: the firmware's CAS IN
# calls, with and without Option ROM Enable 7; cpm: its own FCB; no files: NotSupported; zxn: builds)
ldchk() { # name, expected (one line), the run's output
  if [ "$(echo "$3" | tr '\n' ' ' | sed 's/ --- halted.*//')" == "$2" ] && echo "$3" | grep -q "^--- halted"; then echo "ok   $1"; else echo "FAIL $1"; echo "$3" | tail -6; fail=1; fi
}
for pl in cpcfw; do
  for o in "" "Option ROM Enable 7"; do
    rm -rf t/files; mkdir -p t/files/A t/files/TAPE; cp loader/DATA.CPC t/files/A/DATA.BIN; [ -z "$o" ] && cp loader/DATA.CPC t/files/TAPE/DATA.BIN
    { echo "$o"; cat loader/Main.bas; } > t/ldm.bas
    ldchk "Loader $pl ${o:-no ROM option}" "len200310116 none-2 big-8 bad-4 low20038" "$(timeout 200 python3 ntcrun.py t/ldm.bas '' --platform=$pl 2>&1)"
  done
done
# DEPRECATED 20261208 - ROM library targets: the Loader with the keyword ROM
# for pl in cpcfw cpcmin; do
#   rm -rf t/files; mkdir -p t/files/A t/files/TAPE; cp loader/DATA.CPC t/files/A/DATA.BIN
#   { echo "Option ROM Enable 7"; cat loader/Main.bas; } > t/ldm.bas
#   ldchk "Loader $pl with the keyword ROM" "len200310116 none-2 big-8 bad-4 low20038" "$(timeout 200 python3 ntcrun.py t/ldm.bas '' --platform=$pl --library=rom 2>&1)"
# done
# END DEPRECATED 20261208 - ROM library targets
rm -rf t/files; mkdir -p t/files/A; cp loader/DATA.BIN t/files/A/DATA.BIN
ldchk "Loader cpm" "len256310116 none-2 big100 bad-4 low25638" "$(timeout 200 python3 ntcrun.py loader/Main.bas '' --platform=cpm 2>&1)"
ldchk "Loader test platform (no files)" "len-1000 none-1 big-1 bad-1 low-10" "$(timeout 200 python3 ntcrun.py loader/Main.bas '' --platform=test 2>&1)"
for pl in zxn cpc msx sc3000 baremetal; do
  if node cli.js loader/Main.bas --platform=$pl > t/ldz.asm 2> t/ldz.err && ! grep -q . t/ldz.err && [ -z "$(sjasmplus --nologo --msg=err --raw=t/ldz.bin t/ldz.asm 2>&1 | grep -i error)" ]; then echo "ok   Loader builds on $pl"; else echo "FAIL Loader builds on $pl"; fail=1; fi
done
printf 'Dim r As Integer\nr = 1\n' > t/ld0.bas; printf 'Dim r As Integer\nr = Loader.Load("DATA.BIN", &H8000, &H1000)\n' > t/ld1.bas; printf 'Dim r As Integer\nr = FileSystem.Load("DATA.BIN", &H8000, &H1000)\n' > t/ld2.bas
ldok=1
for c in cpcfw:200 cpm:320 zxn:700; do pl=${c%%:*}; mx=${c##*:}
  for f in ld0 ld1 ld2; do node cli.js t/$f.bas --platform=$pl > t/$f.asm 2>/dev/null; sjasmplus --nologo --msg=err --sym=t/$f.sym --raw=t/$f.bin t/$f.asm >/dev/null 2>&1; eval "$f=$((0x$(grep -i '^ntc_free: EQU' t/$f.sym | sed 's/.*0x//')))"; done
  n=$((ld1 - ld0)); [ $pl = cpcfw -o $pl = cpcfw ] && n=$((n - 2048))
  [ $n -gt 0 -a $n -le $mx -a $((ld1 - ld0)) -lt $((ld2 - ld0)) ] || { echo "     Loader on $pl costs $n bytes (limit $mx; FileSystem $((ld2 - ld0)))"; ldok=0; }
done
[ $ldok = 1 ] && echo "ok   Loader is small on every platform (and smaller than FileSystem.Load)" || { echo "FAIL Loader size"; fail=1; }
# a class in a page: its number parameters are in the page, side by side, filled by one LDIR
# (ntc_pkbuf, ntc_pkin); the caller's page is back before an argument is copied back
for m in --turbo ""; do
  for pl in cpcfw; do
    rm -rf t/files t/pkpar; mkdir -p t/pkpar; cp pkpar/* t/pkpar/
    o=$(timeout 300 python3 ntcrun.py t/pkpar/Main.bas '' t/pkpar/Calc.cls t/pkpar/Other.cls --platform=$pl $m 2>&1 | grep -v "^--- ")
    if [ "$o" == "$(cat ref/pkpar.txt)" ]; then echo "ok   page parameters $pl ${m:-normal}"; else echo "FAIL page parameters $pl ${m:-normal}"; echo "$o" | head -5; fail=1; fi
  done
done
node cli.js t/pkpar/Main.bas t/pkpar/Calc.cls t/pkpar/Other.cls --platform=cpcfw > t/pkpar/m.asm 2>/dev/null
if grep -q "^var_calc_mix_x[[:space:]]*equ ovl_pk_001_end + 4" t/pkpar/m.asm && grep -q "^var_calc_mix_y[[:space:]]*equ ovl_pk_001_end + 6" t/pkpar/m.asm && grep -q "^var_calc_mix_k[[:space:]]*equ ovl_pk_001_end + 8" t/pkpar/m.asm && grep -q "dw var_calc_mix_x, 8" t/pkpar/m.asm && grep -q "^var_calc_mix_t:" t/pkpar/m.asm && [ "$(grep -c 'jp ntc_pkin_n' t/pkpar/m.asm)" -ge 10 ]; then echo "ok   page parameters: side by side in the page in the order declared, a String stays in the program"; else echo "FAIL page parameters layout"; fail=1; fi
printf 'Private Paged x As Integer\nPublic Sub A()\nx = 1\nEnd Sub\n' > t/pvar/Rx.cls; printf 'Rx.A\n' > t/pvar/rmain.bas
node cli.js t/pvar/rmain.bas t/pvar/Rx.cls --platform=cpcfw 2>&1 >/dev/null | grep -q "go in a class in a page" && echo "ok   paged variables refused outside an overlay class" || { echo "FAIL paged variables refused"; fail=1; }
# arrays after the program (not in its file): the file stays small, too big a set stops with a message
printf 'Dim a(5000) As Integer\na(4999) = 7\nPrint "a"; a(4999); a(0)\n' > t/bss1.bas
node cli.js t/bss1.bas --platform=cpm > t/bss1.asm && (cd t && ${SJASMPLUS:-sjasmplus} --nologo --msg=err --raw=bss1.com bss1.asm > /dev/null)
if [ $(stat -c %s t/bss1.com) -lt 2000 ]; then echo "ok   arrays not in the file ($(stat -c %s t/bss1.com) bytes)"; else echo "FAIL arrays not in the file"; fail=1; fi
check "arrays after the program run" "^a70" "$(timeout 60 python3 ntcrun.py t/bss1.bas '' --platform=cpm 2>&1)"
printf 'Dim a(30000) As Integer\nPrint "ran"\n' > t/bss2.bas
for pl in cpm cpcfw; do check "arrays too big $pl" "^GURU 001" "$(timeout 60 python3 ntcrun.py t/bss2.bas '' --platform=$pl 2>&1)"; done
# on cpc the screen #C000-#FFFF is Reserved by the platform: arrays that would reach it go above it,
# past #FFFF - caught when assembling, not at run time
node cli.js t/bss2.bas --platform=cpc > t/bss2.asm && (cd t && ${SJASMPLUS:-sjasmplus} --nologo --msg=err bss2.asm 2>&1 | grep -q "out of memory: the arrays") && echo "ok   arrays too big cpc (refused at assembly: past the platform's reserved screen)" || { echo "FAIL arrays too big cpc"; fail=1; }
mkdir -p t/via; cp via/* t/via/; o=$(timeout 100 python3 ntcrun.py t/via/Main.bas 'Bo\n7\n' t/via/StdIO.cls --platform=test 2>&1 | grep -v "^--- ")
if [ "$o" == "$(cat ref/via.txt)" ]; then echo "ok   own StdIO"; else echo "FAIL own StdIO"; fail=1; fi
# build/: regenerate, then check every file assembles the way build.bat does it
SJ=${SJASMPLUS:-sjasmplus}
node genbuild.js > /dev/null || fail=1
# DEPRECATED 20261208 - ROM library targets: As it was:
# rm -rf t/bc; mkdir -p t/bc; cp -r ../build/cpc ../build/cpcmin ../build/cpcfw ../build/cpm ../build/test ../build/cpcrom ../build/cpcminrom ../build/cpcfwrom ../build/rom t/bc/
rm -rf t/bc; mkdir -p t/bc; cp -r ../build/cpc ../build/cpcfw ../build/cpm ../build/test t/bc/
# END DEPRECATED 20261208 - ROM library targets
b=0; n=0
# DEPRECATED 20261208 - ROM library targets: build/cpcrom, cpcminrom, cpcfwrom and build/rom are not checked. As it was:
# for p in cpc cpcmin cpcfw cpcrom cpcminrom cpcfwrom cpm test rom; do
for p in cpc cpcfw cpm test; do
# END DEPRECATED 20261208 - ROM library targets
  for f in t/bc/$p/*.ASM; do
    g=$(basename $f .ASM); n=$((n+1))
    case $p in cpm) o="--raw=$g.COM";; test) o="--raw=$g.BIN";; *) o="";; esac
    (cd t/bc/$p && $SJ --nologo --msg=err $o $g.ASM > /dev/null) || { echo "FAIL build $p/$g"; b=1; }
  done
  if [ $p == cpm ]; then x=COM; elif [ $p == rom ]; then x=ROM; else x=BIN; fi
  [ $(ls t/bc/$p/*.$x 2>/dev/null | wc -l) == $(ls t/bc/$p/*.ASM | wc -l) ] || { echo "FAIL build $p: not every file written"; b=1; }
done
if [ $b == 0 ]; then echo "ok   build/ ($n files assemble)"; else echo "FAIL build/"; fail=1; fi
# the overlay files from an AMSDOS build carry an AMSDOS header (AMSDOS won't CAS IN DIRECT a file without one)
o=$(python3 -c "import ntcrun; print([ntcrun.amsdos_header_of(open('t/bc/cpcfw/'+f,'rb').read()) for f in ('OVERLAYS.001','OVERLAYS.002')])" 2>&1)
if echo "$o" | grep -q "^\[(16384, [0-9]*), (16384, [0-9]*)\]"; then echo "ok   overlay files have AMSDOS headers"; else echo "FAIL overlay files have AMSDOS headers: $o"; fail=1; fi
# build/dsk/: a CPC data format disc per platform with its programs (needs cpmtools + libdsk)
if command -v dskform > /dev/null && command -v cpmcp > /dev/null; then
  SJASMPLUS=$SJ bash gendsk.sh > t/dsk.txt 2>&1 && echo "ok   build/dsk ($(grep -c files t/dsk.txt) images)" || { echo "FAIL build/dsk"; cat t/dsk.txt; fail=1; }
else
  echo "skip build/dsk (no cpmtools / libdsk)"
fi
# Option Reserve: a range above the program assembles, one at its start stops the assembly, one
# inside it is built round (res4: the program goes on after #02FF and runs)
printf 'Option Memory Reserved &HC000, &H4000\nPrint 1\n' > t/res1.bas; printf 'Option Memory Reserved &H0100, &H100\nPrint 1\n' > t/res2.bas
printf 'Option Memory Reserved &H0200, &H100\nPrint 1\n' > t/res4.bas
check "Option Reserve built round" "^1$" "$(timeout 100 python3 ntcrun.py t/res4.bas '' --platform=cpm 2>&1)"
node cli.js t/res1.bas --platform=cpm > t/res1.asm && (cd t && $SJ --nologo --msg=err --raw=res1.com res1.asm > /dev/null) && r1=ok || r1=bad
node cli.js t/res2.bas --platform=cpm > t/res2.asm && (cd t && $SJ --nologo --msg=err --raw=res2.com res2.asm 2>&1 | grep -q "Option Memory Reserved #0100-#01FF") && r2=ok || r2=bad
if [ $r1 == ok ] && [ $r2 == ok ]; then echo "ok   Option Reserve"; else echo "FAIL Option Reserve ($r1 $r2)"; fail=1; fi
# Option Stack: End comes back to the caller's stack on every host platform; a stack in the program stops the assembly
printf 'Option Stack &H9000\nPrint "stack ok"\n' > t/stk1.bas
for pl in test cpm cpcfw; do check "Option Stack $pl" "stack ok" "$(timeout 60 python3 ntcrun.py t/stk1.bas '' --platform=$pl 2>&1)"; done
printf 'Option Stack &H0150\nPrint 1\n' > t/stk2.bas
node cli.js t/stk2.bas --platform=cpm > t/stk2.asm && (cd t && $SJ --nologo --msg=err --raw=stk2.com stk2.asm 2>&1 | grep -q "Option Stack #0150") && echo "ok   Option Stack in the program" || { echo "FAIL Option Stack in the program"; fail=1; }
# the Small C sieve (compare/smallc) runs on the CP/M host and finds 1007 primes
o=$(timeout 200 python3 -c "import ntcrun; h = ntcrun.Host('cpm', open('t/bc/cpm/SIEVEC.COM', 'rb').read(), 0x100, 'xx'); h.run(); print(h.scr.text()); print('--- halted' if h.m.halted else '--- NOT halted')" 2>&1)
check "Small C sieve cpm" "^01007" "$o"
# the platforms nothing above runs (2026-11-01): the language test built and assembled for each (the
# ColecoVision has no System class: a small program there); a change to a shared runtime file is at
# least built for them
cp $P/vb_test.bas t/pb_vb.bas; printf 'Dim i As Integer\nFor i = 1 To 3\n  Print "hello"; i\nNext\n' > t/pb_hello.bas
for pl in sc3000 msx msxcard msx9990 baremetal cyborgos cyborgoshh colecovision cpc9990 cpccard; do
  src=t/pb_vb.bas; [ $pl == colecovision ] && src=t/pb_hello.bas
  e=$(node cli.js $src --platform=$pl 2>&1 >t/pb_$pl.asm | grep -c '^ERR')
  a=$( (cd t && $SJ --nologo --msg=err pb_$pl.asm 2>&1) | grep -ci error)
  if [ "$e" == 0 ] && [ "$a" == 0 ]; then echo "ok   builds on $pl"; else echo "FAIL builds on $pl (compile $e, assembly $a)"; fail=1; fi
done
# Float: 200 results within 1 ulp of IEEE single, and exact ties rounded as the engine's rule says
o=$(timeout 1200 python3 float/chk.py 2>&1)
if echo "$o" | grep -q "off by more than 1 ulp: 0 ;" && echo "$o" | grep -q "ties checked 20 of 20 ; wrong: 0" && ! echo "$o" | grep -q FAIL; then echo "ok   Float chk"; else echo "FAIL Float chk"; echo "$o" | tail -5; fail=1; fi
# Trit: the single trit operations (Z80), every answer against the BASIC they replaced (worked out in tritchk.py)
o=$(timeout 2000 python3 tritchk.py 2>&1)
if echo "$o" | grep -q "wrong lines: 0" && ! echo "$o" | grep -q FAIL; then echo "ok   Trit chk"; else echo "FAIL Trit chk"; echo "$o" | tail -5; fail=1; fi
# Fixed: Add16 / Sub16 / Mul16 / Div16 (Z80) and Float.MulDiv, every answer and Ok() / Overflow() against exact integer arithmetic
o=$(timeout 3000 python3 float/fixchk.py 2>&1)
if echo "$o" | grep -q "wrong: 0" && ! echo "$o" | grep -q FAIL; then echo "ok   Fixed chk"; else echo "FAIL Fixed chk"; echo "$o" | tail -5; fail=1; fi
# a library class the platform hasn't is named as such (Keys on cpm); msxdos has the MSX's Keys
printf 'Print "shift"; Keys.Down(Keys.KeyShift)\n' > t/keysdos.bas
node cli.js t/keysdos.bas --platform=cpm 2>&1 >/dev/null | grep -q "Keys (keys.down) is a library class this platform (cpm) hasn't" && echo "ok   library class not on this platform" || { echo "FAIL library class not on this platform"; fail=1; }
check "Keys msxdos" "shift0" "$(timeout 200 python3 msxrun.py t/keysdos.bas 'x' 2>&1)"
# a push in an inline #asm block while SP is the thread is warned (it writes over the thread)
node cli.js asmsp.bas --platform=test 2>&1 >/dev/null | grep -q "while SP is the thread" && echo "ok   #asm push on the thread warned" || { echo "FAIL #asm push on the thread warned"; fail=1; }
# Trit, Tiny, Tree (lib/z80): ternary values packed 4 a byte, 8-bit scaled numbers with tables,
# the gated behaviour tree - each class's self test prints "NAME bad 0" when every check matched
for tt in trit tiny tree; do
  cp ${tt}_t.bas t/; check "$(echo $tt | tr a-z A-Z) class" "^$(echo $tt | tr a-z A-Z) bad0" "$(NTC_LIMIT=100000 timeout 300 python3 ntcrun.py t/${tt}_t.bas '' --platform=test --turbo 2>&1)"
done
# Net (lib/z80): the ternary GRU - the small model net_t.mdl generates the 48 characters the PC's
# integer reference gave (net_t.txt, both from tools/gen/mktest.py), byte for byte
rm -rf t/files; mkdir -p t/files/A; cp net_t.mdl t/files/A/NETT.MDL; cp net_t.bas t/
o=$(NTC_LIMIT=300000 timeout 600 python3 ntcrun.py t/net_t.bas '' --platform=cpm --turbo 2>&1)
if echo "$o" | grep -q "^NET ok" && [ "$(echo "$o" | grep '^NET ' | sed -n 2p | cut -c5-)" == "$(tr '\n' '|' < net_t.txt)" ]; then echo "ok   Net GRU bit-exact"; else echo "FAIL Net GRU bit-exact"; echo "$o" | grep "^NET" | head -3; fail=1; fi
# the program's own sizes (20261215-4): a Const from a #Const; Tree with 1000 nodes (numbers above 255);   <--- NEW
# CP/M's FileSystem with 6 files open (Option Files 6); the CPC firmware's with one read and one written at once
# (#Const FS_HANDLES = 2: the same thing said the other way)
cp const_def.bas tree_big.bas fs_handles.bas fs_fw3.bas t/
check "Const from #Const" "^CONSTDEF3006017300" "$(timeout 100 python3 ntcrun.py t/const_def.bas '' --platform=test 2>&1)"
check "Tree #Const TREE_NODES" "^TREEBIG count951 visited950 last5250" "$(NTC_LIMIT=100000 timeout 300 python3 ntcrun.py t/tree_big.bas '' --platform=test --turbo 2>&1)"
rm -rf t/files; check "FileSystem cpm Option Files 6" "^FSH max6123456-5 wrong0" "$(timeout 300 python3 ntcrun.py t/fs_handles.bas '' --platform=cpm --turbo 2>&1)"
rm -rf t/files; o=$(timeout 300 python3 ntcrun.py t/fs_fw3.bas '' --platform=cpcfw 2>&1)
if echo "$o" | tr -d '\n' | grep -q "FW3 max2 w20 h12-5 copied300000-6 read3000 wrong00"; then echo "ok   FileSystem cpcfw #Const FS_HANDLES (a file read and one written at once)"; else echo "FAIL FileSystem cpcfw #Const FS_HANDLES"; echo "$o" | tail -4; fail=1; fi
# Pluto's engine (CyborgOS apps/pluto/Zc.cls, beside this tree): every layer round-trips - "PLUTO bad 0".
# Slow (the Z80 does real work: about 13 minutes); NTC_FAST=1 skips it
if [ -z "$NTC_FAST" ] && [ -f ../../cyborgos/src/bas/cyborgosc2/apps/pluto/Zc.cls ]; then
  cp pluto_t.bas t/; cp ../../cyborgos/src/bas/cyborgosc2/apps/pluto/Zc.cls t/
  check "Pluto engine" "^PLUTO bad 0" "$(NTC_LIMIT=400000 timeout 1500 python3 ntcrun.py t/pluto_t.bas '' t/Zc.cls --platform=cpm --turbo 2>&1)"
fi
# (20261211-1) Mode 3, the fast text mode (cpc, cpcfw): the screen is the same as Mode 2's - test/mode3/Main.bas
for pl in cpc cpcfw; do for m in --turbo ""; do for ty in 'Julxx\x7f\x7fian\n' 'cls\n'; do
  mkdir -p t/m3; cp mode3/Main.bas t/m3/Main.bas; sed 's/^Mode 3/Mode 2/' mode3/Main.bas > t/m3/Two.bas
  o3=$(timeout 300 python3 ntcrun.py t/m3/Main.bas "$ty" --platform=$pl $m 2>&1 | grep -v "^--- halted")
  o2=$(timeout 300 python3 ntcrun.py t/m3/Two.bas "$ty" --platform=$pl $m 2>&1 | grep -v "^--- halted")
  if [ -n "$o3" ] && [ "$o3" == "$o2" ] && echo "$o3" | grep -q "^end" && grep -q "^kw_mode3:" t/m3/Main.sym && ! grep -q "^kw_mode3:" t/m3/Two.sym; then echo "ok   Mode 3 = Mode 2's screen: $pl ${m:-normal} ${ty%%\\*}"; else echo "FAIL Mode 3 = Mode 2's screen: $pl ${m:-normal} ${ty%%\\*}"; echo "$o3" | tail -4; fail=1; fi
done; done; done
# compiler bugs fixed: each test/compare program runs (compare.js compiles them too)
cp compare/bytearr.bas t/; check "byte array parameter in a Long" "^1234 ABCD" "$(timeout 200 python3 ntcrun.py t/bytearr.bas 2>&1)"
for f in ../src/js/ntc_parser.js ../src/js/ntc_compiler.js ../src/js/ntc_flavour_js.js ../src/js/ntc_flavour_loco.js ../src/js/ntc_flavour_natural.js ../src/js/ntc_gui.js ../src/js/ntc_lib.js ../src/js/ntc_examples.js; do
  node -e "require('acorn').parse(require('fs').readFileSync('$f','utf8'),{ecmaVersion:5})" || { echo "FAIL ES5 $f"; fail=1; }
done
echo "ES5 checked"
rm -f *.asm *.bin *.sym; rm -rf t/*
[ $fail == 0 ] && echo "ALL PASS" || echo "SOME FAILED"
