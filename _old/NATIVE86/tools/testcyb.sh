#!/bin/sh
# tools/testcyb.sh [test ...] - CyborgOS's N86.CYB: built (tools/mk86.js --cyb), then each test
# (test/NAME.asm: assembled by nasm into a folder as NAME.COM) run by it on the slot's model
# (tools/runcyb.py: N86 loads the .COM from the folder through the BDOS) and on the reference
# (tools/ref86.py: unicorn, SP where N86 starts it), compared (tools/cmp86.py: the text, the
# registers, the defined flags, the memory). PYREF: the python that has unicorn.
# (c) 2026 Cyborg Unicorn Pty Ltd
cd "$(dirname "$0")/.."
T=$(echo " $* " | sed "s/ dos / /"); [ -z "$(echo $T)" ] && [ -z "$*" ] && T="hello arith kernel sieve calls far"
node tools/mk86.js --cyb || exit 1
mkdir -p build/tc
for t in $T; do
	U=$(echo $t | tr a-z A-Z)
	nasm -f bin -I test/ -o build/tc/$U.COM test/$t.asm || exit 1
	timeout 1800 python3 tools/runcyb.py "$U" --dir=build/tc --irq --json=build/tc/$t.cyb.json > /dev/null
	SP0=$(python3 -c "import json;print(json.load(open('build/tc/$t.cyb.json'))['sp0'])")
	${PYREF:-python3} tools/ref86.py build/tc/$U.COM --sp=$SP0 --records --json=build/tc/$t.ref.json > /dev/null
	python3 tools/cmp86.py build/tc/$t.ref.json build/tc/$t.cyb.json 256
done
# the DOS calls (test/cybdos.asm) and MS-DOS 1.25's own EDLIN, COMP and DEBUG (test/msdos): each
# run with keys typed, its text against test/cyb/NAME.txt
run() {	# name, the command line, the keys
	timeout 1800 python3 tools/runcyb.py "$2" --dir=build/tc --irq --type="$3" > build/tc/$1.out 2>&1
	grep "^text: " build/tc/$1.out > build/tc/$1.txt
	BAD=$(grep -c '"bad": \[\]' build/tc/$1.out)
	if [ ! -f test/cyb/$1.txt ] || [ -n "$TESTCYB_REF" ]; then cp build/tc/$1.txt test/cyb/$1.txt; echo "$1: reference written"; return; fi
	if cmp -s build/tc/$1.txt test/cyb/$1.txt && [ "$BAD" = 1 ]; then echo "$1.cyb     OK"; else echo "$1.cyb     FAIL"; diff build/tc/$1.txt test/cyb/$1.txt | head -5; fi
}
case " $* " in "  "|*" dos "*)
	nasm -f bin -I test/ -o build/tc/CYBDOS.COM test/cybdos.asm || exit 1
	cp test/msdos/EDLIN.COM test/msdos/COMP.COM test/msdos/DEBUG.COM build/tc/
	find build/tc -name "N.TXT" -delete; find build/tc -name "N.BAK" -delete
	printf 'hello\r\nworld\r\n' > build/tc/A.TXT; printf 'hello\r\nw0rld\r\n' > build/tc/B.TXT
	run cybdos "CYBDOS" 'typed\rsecond line\r'
	run edlin "EDLIN N.TXT" '1I\rfirst line\rsecx\x08ond\r\x1a\rL\r1I\rnot kept\x03L\rE\r'
	run edlin2 "EDLIN N.TXT" 'L\r2D\rL\rE\r'
	run comp "COMP A.TXT B.TXT" 'N\r'
	run debug "DEBUG" 'H 1234 1111\rD 100 L 10\rR\rQ\r'
	;;
esac
