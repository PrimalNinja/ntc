#!/bin/sh
# tools/test86.sh [test ...] - each test (test/NAME.asm): assembled (nasm), built (tools/mk86.js),
# run on the reference (tools/ref86.py: unicorn) and on both models (tools/run86.py: CPC, Next),
# compared (tools/cmp86.py: the text, the registers, the defined flags, the segment)
# (c) 2026 Cyborg Unicorn Pty Ltd
cd "$(dirname "$0")/.."
T="$*"; [ -z "$T" ] && T="hello arith kernel sieve calls smc"
for t in $T; do
	mkdir -p build/t
	nasm -f bin -I test/ -o build/t/$t.com test/$t.asm || exit 1
	# (smc...: the SMC build, build/NAME_smc)
	S=""; B=$t; case $t in smc*) S="--smc"; B=${t}_smc;; esac
	node tools/mk86.js build/t/$t.com --name=$t $S > build/t/$t.mk.txt || { cat build/t/$t.mk.txt; exit 1; }
	${PYREF:-python3} tools/ref86.py build/t/$t.com --json=build/t/$t.ref.json > /dev/null
	for p in cpc next; do
		timeout 900 python3 tools/run86.py build/$B --plat=$p --json=build/t/$t.$p.json > /dev/null
		python3 tools/cmp86.py build/t/$t.ref.json build/t/$t.$p.json
	done
done
