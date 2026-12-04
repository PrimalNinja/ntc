#!/bin/sh
# tools/dbg86.sh TEST [cpc|next] - a test's run traced against the reference's: where they first differ
cd "$(dirname "$0")/.."
t=$1; p=${2:-next}
python3 tools/ref86.py build/t/$t.com --trace=build/t/$t.ref.trace > /dev/null
timeout 900 python3 tools/run86.py build/$t --plat=$p --trace=build/t/$t.$p.trace > /dev/null
python3 tools/tdiff86.py build/t/$t.ref.trace build/t/$t.$p.trace
