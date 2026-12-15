// tools/mk86.js - builds a NATIVE86 program: an 8086 .COM laid out as a doubled image, with the
// engine (src/n86.asm) packed into the pages, for the CPC (a disc) and the ZX Spectrum Next (a NEX).
// (c) 2026 Cyborg Unicorn Pty Ltd
//
//   node tools/mk86.js prog.com [--name=NAME] [--cpc] [--next] [--smc]     (both when neither is given)
//
//   --smc: the SMC build (build/name_smc, NAMES.DSK / NAMES.NEX): writes to the program's code change
//          the image too; slower. Without it: the no-SMC build (writes go to the data only).
//
// The code (64K: the CPC's main RAM less the window at &4000, the Next's pages 32-39 less slot 2):
// <--- CHANGED (20261212)  no stubs. Fixed pages: &0F (the variables), &D8-&DF (the font, io, the
// ModR/M tables), &F1 (the shadow return stack), &F2-&F3 (HTAB), &F4 (NOPs, on to JP h_bad at
// &F500) and the window's pages (CPC &40-&7F, Next &40-&5F). The engine's blocks (each up to 256
// bytes) are packed into the pages' free bytes, never in &40-&7F; then the image fills what is left:
//   - an opcode's word is its handler's address (RET goes there; none: &F4NN); every other 8086
//     byte's word has the byte as its high byte, &00 as the low
//   - pre-baked: a Jcc / LOOP / JMP's target operand is the target's physical address; CALL rel16's
//     two operand words are the target (physical) and the return (guest IP); CALL r/m (FF /2) gets
//     an extra word, the return (guest IP)
//   - where a page's free part ends, a GOTO (the address of h_goto, then the next part's address)
// Instructions are found by recursive descent from the entry (&0100), plus table and pointer
// targets (the SMC build: and every gap in the code decoded too). The map (guest IP -> physical,
// sorted) is for RET and indirect jumps; it is in the expansion (CPC bank 2's second block, Next
// page 49). The SMC build's byte map (each code byte's word and kind): CPC bank 3, Next pages 50-57.
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process');
var X = require('./x86dec.js');
var ROOT = path.join(__dirname, '..');
var SJ = process.env.SJASMPLUS || '/home/claude/tools/sjasmplus/sjasmplus';		// <--- CHANGED (20261211: SJASMPLUS names it)
var args = process.argv.slice(2).filter(function (a) { return a[0] != '-'; });
var opts = {}; process.argv.slice(2).filter(function (a) { return a[0] == '-'; }).forEach(function (a) { var m = /^--([^=]+)(?:=(.*))?$/.exec(a); opts[m[1]] = m[2] === undefined ? true : m[2]; });
if (opts.cyb) { buildCyb(); process.exit(0); }		// <--- NEW (20261211)  node tools/mk86.js --cyb: CyborgOS's N86.CYB (no .COM: it loads one when it runs)
if (!args.length) { console.log('node tools/mk86.js prog.com [--name=NAME] [--cpc] [--next] [--smc]\nnode tools/mk86.js --cyb     (build/cyb/N86.CYB: the engine for a CyborgOS slot)'); process.exit(1); }
var SMC = !!opts.smc;				// the SMC build: writes to the code change the image too
var COMFILE = args[0];
var NAME = (opts.name || path.basename(COMFILE).replace(/\..*$/, '')).toUpperCase().slice(0, 8);
var PLATS = []; if (opts.cpc) PLATS.push('CPC'); if (opts.next) PLATS.push('NEXT'); if (!PLATS.length) PLATS = ['CPC', 'NEXT'];
if (SMC) NAME = NAME.slice(0, 7) + 'S';
var OUT = path.join(ROOT, 'build', (opts.name || path.basename(COMFILE).replace(/\..*$/, '')).toLowerCase() + (SMC ? '_smc' : ''));
fs.mkdirSync(OUT, { recursive: true });
var COMSEG = 0x1000;
var MAPMAX = { CPC: 4096, NEXT: 2048 };
function hex(n, w) { return ('0000' + n.toString(16).toUpperCase()).slice(-(w || 4)); }

// ---- the program ----
var com = fs.readFileSync(COMFILE);
if (com.length > 0xFF00 - 0x100) throw new Error('the .COM is too big');
var seg = Buffer.alloc(0x10000);					// the guest's segment as it starts
seg[0] = 0xCD; seg[1] = 0x20;						// PSP: INT 20h
seg[0x80] = 0; seg[0x81] = 13;						// (an empty command tail)
com.copy(seg, 0x100);
var disc = X.discover(seg, [0x100], 0x100, 0x100 + com.length);
if (disc.errors.length) throw new Error(disc.errors.join('\n'));
var ins = disc.list;
if (SMC) ins = X.sweep(seg, ins);
ins.forEach(function (i) { if (i.bad) console.log('note: opcode ' + hex(i.op, 2) + ' at ' + hex(i.ip) + ' is not supported (it stops there if it runs)'); });
// the map's entries: where RET or an indirect jump can land - the entry, each return (after a
// CALL), each branch target, each table / pointer target found
var mapIPs = new Set([0x100]);
ins.forEach(function (i) {
	if (i.target !== undefined) mapIPs.add(i.target);
	if (i.op == 0xE8 || (i.op == 0xFF && i.reg == 2)) mapIPs.add((i.ip + i.len) & 0xFFFF);
});
disc.seeds.forEach(function (sd) { mapIPs.add(sd); });
if (SMC) ins.forEach(function (i) { mapIPs.add(i.ip); });	// (SMC: a changed branch may go anywhere found)
if (mapIPs.size > 2048) throw new Error('too many places for the map: ' + mapIPs.size + ' (2048)');

// each instruction's words: 'b' (the byte doubled), 'tgt' (its target's physical address),
// 'ret' (the guest return IP)
function words(i) {
	var w = [];
	for (var k = 0; k < i.len; k++) w.push({ t: 'b', v: seg[(i.ip + k) & 0xFFFF] });
	var op = i.op;
	if ((op >= 0x70 && op <= 0x7F) || (op >= 0xE0 && op <= 0xE3) || op == 0xEB) w[1] = { t: 'tgt' };
	if (op == 0xE9) { w[1] = { t: 'tgt' }; w[2] = { t: 'v', v: 0 }; }
	if (op == 0xE8) { w[1] = { t: 'tgt' }; w[2] = { t: 'v', v: (i.ip + 3) & 0xFFFF }; }
	if (op == 0xFF && i.reg == 2) w.push({ t: 'v', v: (i.ip + i.len) & 0xFFFF });
	return w;
}

// ---- the engine: blocks ----
var SRC = fs.readFileSync(path.join(ROOT, 'src', 'n86.asm'), 'latin1').split('\n');
var head = [], blocks = [], cur = null, ops = {};
SRC.forEach(function (line) {
	var m = /^;@block\s+(\w+)(?:\s+(\w+))?/.exec(line);
	if (m) { cur = { name: m[1], hi: m[2] == 'hi', lines: [] }; blocks.push(cur); return; }
	var o = /^;@op\s+([0-9A-F]{2})\s+(\w+)/.exec(line);
	if (o) { ops[parseInt(o[1], 16)] = o[2]; return; }
	(cur ? cur.lines : head).push(line);
});

function asm(plat, mode, place, extra) {
	var src = head.slice();
	blocks.forEach(function (b, k) {
		if (mode == 'measure') src.push('            org     #' + hex(0x8000 + k * 0x200));
		else src.push('            org     #' + hex(place[b.name]));
		src.push('__s_' + b.name + ':');
		src = src.concat(b.lines);
		src.push('__e_' + b.name + ':');
	});
	if (extra) src = src.concat(extra);
	var f = path.join(OUT, 'n86_' + plat.toLowerCase() + '_' + mode + '.asm');
	fs.writeFileSync(f, src.join('\n'));
	var bin = f.replace(/\.asm$/, '.bin'), sym = f.replace(/\.asm$/, '.sym');
	src.push('            savebin "' + bin + '", 0, 65536');
	fs.writeFileSync(f, src.join('\n'));
	try {
		cp.execFileSync(SJ, ['--nologo', '--msg=war', '-D' + plat].concat(SMC ? ['-DSMC'] : []).concat(['--sym=' + sym, '--zxnext=cspect', f]), { cwd: path.dirname(f), stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) { throw new Error('sjasmplus (' + plat + ' ' + mode + '):\n' + e.stdout + e.stderr); }
	var syms = {};
	fs.readFileSync(sym, 'latin1').split('\n').forEach(function (l) { var m = /^(\S+): EQU 0x([0-9A-F]+)/.exec(l); if (m) syms[m[1]] = parseInt(m[2], 16); });
	return { bin: fs.readFileSync(bin), syms: syms };
}

function build(plat) {
	// pages with no stub: &0F the variables, &D8-&DF the font, io, the ModR/M tables, &F1 the
	// shadow return stack; the window's pages (CPC &40-&7F, Next &40-&5F): no stubs, no code,
	// no image - its opcodes' words are their handlers' addresses
	// <--- CHANGED (20261212)  no stubs: an opcode's word in the image is its handler's address. &F2-&F3: HTAB
	// (every opcode's handler: the SMC build patches an opcode's word from it); &F4: 256 NOPs, then
	// JP h_bad at &F500 - an opcode with no handler has the word &F4NN, so h_bad can say which.
	var reserved = {}; reserved[0x0F] = 1; reserved[0xF1] = 1; reserved[0xF2] = 1; reserved[0xF3] = 1; reserved[0xF4] = 1;
	for (var p2 = 0xD8; p2 <= 0xDF; p2++) reserved[p2] = 1;
	var winHi = plat == 'CPC' ? 0x7F : 0x5F;
	for (var p3 = 0x40; p3 <= winHi; p3++) reserved[p3] = 1;
	function windowed(op) { return op >= 0x40 && op <= winHi; }
	// the blocks' sizes
	var me = asm(plat, 'measure');
	var bl = blocks.map(function (b) { return { b: b, size: me.syms['__e_' + b.name] - me.syms['__s_' + b.name] }; });
	bl.forEach(function (x) { if (x.size > 256) throw new Error('block ' + x.b.name + ' is ' + x.size + ' bytes (256 at most)'); });	// <--- CHANGED (20261212: was 253)
	// pack them: the biggest first, into the pages' free bytes (code: not &40-&7F; tramp: &00-&07)
	var free = [];
	for (var pg = 0; pg < 256; pg++) free[pg] = reserved[pg] ? 0 : (pg == 0xF5 ? 253 : 256);	// <--- CHANGED (20261212: whole pages; &F500: JP h_bad)
	var place = {}, used = [];
	bl.slice().sort(function (a, b) { return b.size - a.size; }).forEach(function (x) {
		if (x.size == 0) { place[x.b.name] = 0xFF03; return; }
		var lo = x.b.hi ? 0x80 : 0, hi = 0xFF;
		for (var pg = lo; pg <= hi; pg++) {
			if (pg >= 0x40 && pg <= 0x7F) continue;
			if (reserved[pg]) continue;
			if (free[pg] >= x.size) {
				var at = pg * 256 + 256 - free[pg];
				place[x.b.name] = at; free[pg] -= x.size; used.push([at, x.size]);
				return;
			}
		}
		throw new Error('no room for block ' + x.b.name);
	});
	// <--- CHANGED (20261212)  no stubs. The one fixed jump: &F500, where the NOPs of page &F4 run on to
	var stubs = ['            org     #F500', '            jp      h_bad'];
	var r = asm(plat, 'place', place, stubs);
	var S = r.syms, img = Buffer.from(r.bin);
	// check the blocks landed where packed (sizes unchanged)
	bl.forEach(function (x) { if (x.size && S['__e_' + x.b.name] - S['__s_' + x.b.name] != x.size) throw new Error('block ' + x.b.name + ' changed size'); });

	// ---- the image: the gaps ----
	var gaps = [];
	for (var pg2 = 0; pg2 < 256; pg2++) {
		if (reserved[pg2]) continue;
		var start = pg2 * 256 + 256 - free[pg2];		// (the blocks filled from the page's start + 3)
		if (pg2 * 256 + 256 - start < 8) continue;
		var lastGap = gaps[gaps.length - 1];
		if (lastGap && lastGap[1] == start) lastGap[1] = pg2 * 256 + 256;	// <--- NEW (20261212)  free pages side by side: one part (no GOTO between them)
		else gaps.push([start, pg2 * 256 + 256]);
	}
	// (the blocks were put from each page's start up, so its free part is its end)
	var gi = 0, pos = gaps[0][0], end = gaps[0][1];
	var phys = new Map(), laid = [], fix = [];
	function room() { return Math.floor((end - pos) / 2); }
	function put(word) { img.writeUInt16LE(word & 0xFFFF, pos); pos += 2; }
	function nextGap() {
		gi++; if (gi >= gaps.length) throw new Error('the image does not fit in the code bank');
		return gaps[gi];
	}
	var trapWord = pos; put(S.x_notgt);			// (where a branch to nothing found goes)
	var runs = [], run = [];
	ins.forEach(function (i, k) {
		run.push(i);
		var nx = ins[k + 1];
		var falls = i.flow != 'stop' && i.flow != 'jump';
		if (!nx || !falls || nx.ip != ((i.ip + i.len) & 0xFFFF)) { runs.push({ list: run, falls: falls }); run = []; }
	});
	runs.forEach(function (rn) {
		if (rn.falls && !SMC) throw new Error('code runs on past what was found at ' + hex(rn.list[rn.list.length - 1].ip));
		rn.list.forEach(function (i, k) {
			var w = words(i);
			var last = k == rn.list.length - 1;
			var need = w.length + (last ? (rn.falls ? 1 : 0) : 2);
			if (room() < need) {
				var g = nextGap();
				while (Math.floor((g[1] - g[0]) / 2) < need) g = nextGap();
				if (room() >= 2) { put(S.h_goto); put(g[0]); }
				pos = g[0]; end = g[1];
			}
			phys.set(i.ip, pos);
			w.forEach(function (x, n) {
				if (x.t == 'b' && n == 0) put(ops[x.v] ? S[ops[x.v]] : 0xF400 + x.v);	// <--- CHANGED (20261212)  the handler's address (none: &F4NN)
				else if (x.t == 'b') put(x.v << 8);
				else if (x.t == 'v') put(x.v);
				else { fix.push([pos, i.target]); put(0); }
			});
		});
		if (rn.falls) put(S.h_bad);		// (swept code running on into what isn't code: stopped there)
	});
	fix.forEach(function (f) { var p = phys.get(f[1]); if (p === undefined) p = trapWord; img.writeUInt16LE(p, f[0]); });
	var imageBytes = 0; ins.forEach(function (i) { imageBytes += words(i).length * 2; });
	var capacity = gaps.reduce(function (t, g) { return t + (g[1] - g[0]); }, 0);

	// ---- the map, the variables ----
	var keys = Array.from(phys.keys()).filter(function (k) { return mapIPs.has(k); }).sort(function (a, b) { return a - b; });
	if (keys.length > MAPMAX[plat]) throw new Error('too many places for the map: ' + keys.length);
	var map = Buffer.alloc(plat == 'CPC' ? 0x4000 : 0x2000);
	keys.forEach(function (k, n) { map.writeUInt16LE(k, n * 4); map.writeUInt16LE(phys.get(k), n * 4 + 2); });
	img.writeUInt16LE(keys.length, S.MCOUNT);
	img.writeUInt16LE(phys.get(0x100), S.ENTRY);
	img.writeUInt16LE(COMSEG, S.COMSEG);
	// the blocks of the data aperture
	var lin0 = COMSEG * 16;
	if (plat == 'CPC') {
		// 16K blocks: the program's 64K (linear &10000-&1FFFF: blocks 4-7) in expansion bank 1,
		// the rest in bank 2's first block (a scratch block)
		for (var b = 0; b < 64; b++) {
			var v = (b >= (lin0 >> 14) && b < (lin0 >> 14) + 4) ? 0xC4 + (1 << 3) + (b - (lin0 >> 14)) : 0xC4 + (2 << 3);
			img[S.BLKTAB + b * 2] = 0x7F; img[S.BLKTAB + b * 2 + 1] = v;
		}
	} else {
		for (var b8 = 0; b8 < 128; b8++)
			img[S.BLKTAB + b8] = (b8 >= (lin0 >> 13) && b8 < (lin0 >> 13) + 8) ? 40 + b8 - (lin0 >> 13) : 48;
	}
	fs.readFileSync(path.join(ROOT, 'assets', 'font.bin')).copy(img, S.FONT);
	// the window's opcodes' handlers (the SMC build patches an opcode word from it)
	for (var hop = 0; hop < 256; hop++) img.writeUInt16LE(ops[hop] ? S[ops[hop]] : 0xF400 + hop, S.HTAB + hop * 2);	// <--- CHANGED (20261212: every opcode)
	// the SMC build's byte map: each code byte's word in the image, its kind
	var smap = null;
	if (SMC) {
		var clo = ins[0].ip, chi = 0;
		ins.forEach(function (i) { chi = Math.max(chi, i.ip + i.len); });
		if ((chi - clo) * 4 > 0x10000) throw new Error('the code is too big for the SMC build (16K)');
		smap = Buffer.alloc((chi - clo) * 4);
		ins.forEach(function (i) {
			var p0 = phys.get(i.ip), op = i.op;
			for (var k = 0; k < i.len; k++) {
				var kind = k == 0 ? 1 : 0, at = p0 + 2 * k;
				if (k == 1 && ((op >= 0x70 && op <= 0x7F) || (op >= 0xE0 && op <= 0xE3) || op == 0xEB)) kind = 2;
				if ((op == 0xE8 || op == 0xE9) && k >= 1) { kind = k == 1 ? 3 : 4; at = p0 + 2; }
				var e = (i.ip + k - clo) * 4;
				smap.writeUInt16LE(at, e); smap[e + 2] = kind;
			}
		});
		img.writeUInt16LE(clo, S.CODELO); img.writeUInt16LE(chi - clo, S.CODELEN);
		fs.writeFileSync(path.join(OUT, 'smc_' + plat.toLowerCase() + '.bin'), smap);
	}
	// the ModR/M tables: each byte's r/m and reg registers' places (low bytes, page &0F)
	var r8 = [0, 2, 4, 6, 1, 3, 5, 7];
	for (var mr = 0; mr < 256; mr++) {
		img[S.RM16T + mr] = (mr & 7) * 2; img[S.REG16T + mr] = ((mr >> 3) & 7) * 2;
		img[S.RM8T + mr] = r8[mr & 7]; img[S.REG8T + mr] = r8[(mr >> 3) & 7];
	}
	fs.writeFileSync(path.join(OUT, 'code_' + plat.toLowerCase() + '.bin'), img);
	var info = {
		plat: plat, name: NAME, comseg: COMSEG, entry: phys.get(0x100), instructions: ins.length, imageBytes: imageBytes, capacity: capacity,
		blocks: bl.length, engineBytes: bl.reduce(function (s, x) { return s + x.size; }, 0),
		syms: S, place: place, windowHi: winHi, map: Array.from(phys.keys()).map(function (k) { return [k, phys.get(k)]; }), mapEntries: keys.length, ops: ops
	};
	fs.writeFileSync(path.join(OUT, 'code_' + plat.toLowerCase() + '.json'), JSON.stringify(info, null, 1));
	fs.writeFileSync(path.join(OUT, 'map_' + plat.toLowerCase() + '.bin'), map);
	return { img: img, info: info, S: S, map: map, smap: smap };
}

var built = {};
PLATS.forEach(function (p) { built[p] = build(p); });
fs.writeFileSync(path.join(OUT, 'seg.bin'), seg.slice(0, 0x100 + com.length));

// ---- CPC: the boot, the disc ----
if (built.CPC) {
	var B = built.CPC, S = B.S;
	var CP = [0, 1, 4, 5, 6, 7];					// (the code's 8K pieces: not the window's)
	CP.forEach(function (k) { fs.writeFileSync(path.join(OUT, 'N86C' + k + '.BIN'), B.img.slice(k * 0x2000, k * 0x2000 + 0x2000)); });
	var segLen = 0x100 + com.length, dp = Math.ceil(segLen / 0x2000);
	for (var d = 0; d < dp; d++) fs.writeFileSync(path.join(OUT, 'N86D' + d + '.BIN'), seg.slice(d * 0x2000, Math.min(segLen, d * 0x2000 + 0x2000)));
	var mlen = B.info.mapEntries * 4, mp = Math.max(1, Math.ceil(mlen / 0x2000));
	for (var q = 0; q < mp; q++) fs.writeFileSync(path.join(OUT, 'N86M' + q + '.BIN'), B.map.slice(q * 0x2000, q * 0x2000 + Math.min(0x2000, Math.max(4, mlen - q * 0x2000))));
	var sp = 0;
	if (B.smap) { sp = Math.ceil(B.smap.length / 0x2000); for (var q3 = 0; q3 < sp; q3++) fs.writeFileSync(path.join(OUT, 'N86S' + q3 + '.BIN'), B.smap.slice(q3 * 0x2000, q3 * 0x2000 + 0x2000)); }
	var bootBin = path.join(OUT, 'N86BOOT.BIN');
	try {
		cp.execFileSync(SJ, ['--nologo', '--msg=war', '-DBOOT2=#' + hex(S.boot2), '-DDPIECES=' + dp, '-DMPIECES=' + mp, '-DSPIECES=' + sp, '--sym=' + path.join(OUT, 'n86boot.sym'), '--raw=' + bootBin, path.join(ROOT, 'src', 'n86boot.asm')], { cwd: path.join(ROOT, 'src'), stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) { throw new Error('sjasmplus (boot):\n' + e.stdout + e.stderr); }
	var bas = ['10 MEMORY &1FFF', '20 LOAD"N86BOOT.BIN",&2000', '30 CALL &2000'];
	fs.writeFileSync(path.join(OUT, NAME + '.BAS'), bas.join('\r\n') + '\r\n');
	var files = [NAME + '.BAS=' + path.join(OUT, NAME + '.BAS') + '@ascii', 'N86BOOT.BIN=' + bootBin + '@2000'];
	CP.forEach(function (k) { files.push('N86C' + k + '.BIN=' + path.join(OUT, 'N86C' + k + '.BIN') + '@8000'); });
	for (var d2 = 0; d2 < dp; d2++) files.push('N86D' + d2 + '.BIN=' + path.join(OUT, 'N86D' + d2 + '.BIN') + '@8000');
	for (var q2 = 0; q2 < mp; q2++) files.push('N86M' + q2 + '.BIN=' + path.join(OUT, 'N86M' + q2 + '.BIN') + '@8000');
	for (var q4 = 0; q4 < sp; q4++) files.push('N86S' + q4 + '.BIN=' + path.join(OUT, 'N86S' + q4 + '.BIN') + '@8000');
	var dsk = path.join(OUT, NAME + '.DSK');
	cp.execFileSync('node', [path.join(__dirname, 'mkdsk.js'), dsk].concat(files), { stdio: ['ignore', 'pipe', 'pipe'] });
	console.log('CPC: ' + path.relative(ROOT, dsk) + ' - ' + B.info.instructions + ' instructions, image ' + B.info.imageBytes + ' of ' + B.info.capacity + ' bytes, engine ' + B.info.engineBytes + ' bytes in ' + B.info.blocks + ' blocks, map ' + B.info.mapEntries + ', entry &' + hex(B.info.entry));
}

// ---- Next: the NEX ----
if (built.NEXT) {
	var N = built.NEXT, NS = N.S;
	var ldBin = path.join(OUT, 'n86nex.bin');
	cp.execFileSync(SJ, ['--nologo', '--msg=war', '--zxnext=cspect', '-DNBOOT=#' + hex(NS.nboot), '--sym=' + path.join(OUT, 'n86nex.sym'), '--raw=' + ldBin, path.join(ROOT, 'src', 'n86nex.asm')], { cwd: path.join(ROOT, 'src'), stdio: ['ignore', 'pipe', 'pipe'] });
	var ld = fs.readFileSync(ldBin);
	var banks = {};
	var b5 = Buffer.alloc(0x4000); ld.copy(b5, 0x2000); banks[5] = b5;	// the loader at &6000
	for (var q = 0; q < 4; q++) banks[16 + q] = N.img.slice(q * 0x4000, q * 0x4000 + 0x4000);	// pages 32-39
	var dseg = Buffer.alloc(0x10000); seg.copy(dseg, 0, 0, 0x100 + com.length);
	for (var q2 = 0; q2 < 4; q2++) banks[20 + q2] = dseg.slice(q2 * 0x4000, q2 * 0x4000 + 0x4000);	// pages 40-47
	banks[24] = Buffer.concat([Buffer.alloc(0x2000), N.map]);		// page 48: scratch, 49: the map
	if (N.smap) {									// pages 50-57 (banks 25-28): the SMC byte map
		var sm = Buffer.alloc(Math.ceil(N.smap.length / 0x4000) * 0x4000); N.smap.copy(sm, 0);
		for (var q5 = 0; q5 * 0x4000 < sm.length; q5++) banks[25 + q5] = sm.slice(q5 * 0x4000, q5 * 0x4000 + 0x4000);
	}
	var hdr = Buffer.alloc(512);
	hdr.write('Next', 0, 'latin1'); hdr.write('V1.2', 4, 'latin1');
	hdr[8] = 0;									// 768K
	var order = [5, 2, 0, 1, 3, 4, 6, 7]; for (var bb = 8; bb < 112; bb++) order.push(bb);
	var list = order.filter(function (x) { return banks[x]; });
	hdr[9] = list.length;
	hdr[11] = 0;									// border
	hdr.writeUInt16LE(0x7FF0, 12);						// SP
	hdr.writeUInt16LE(0x6000, 14);						// PC
	list.forEach(function (x) { hdr[18 + x] = 1; });
	var nex = Buffer.concat([hdr].concat(list.map(function (x) { return banks[x]; })));
	var nexf = path.join(OUT, NAME + '.NEX');
	fs.writeFileSync(nexf, nex);
	console.log('Next: ' + path.relative(ROOT, nexf) + ' - ' + N.info.instructions + ' instructions, image ' + N.info.imageBytes + ' of ' + N.info.capacity + ' bytes, engine ' + N.info.engineBytes + ' bytes in ' + N.info.blocks + ' blocks, map ' + N.info.mapEntries + ', entry &' + hex(N.info.entry));
}

// ---- <--- NEW (20261211)  CyborgOS: N86.CYB ----
// One engine for a CyborgOS slot (src/n86.asm with CYB defined): it loads an 8086 .COM from a
// CyborgOS drive and lays its image out itself as the program runs, so nothing of a program is
// built here. The engine's blocks go one after the other from CODEORG (no stubs: every opcode's
// word in the image is its handler's address, from HTAB); this fills the tables: HTAB (each
// opcode's handler), CLS (each opcode's class, from tools/x86dec.js's table: what the layout
// needs to know of it), the ModR/M tables. N86.CYB is the slot's memory from &0100 to the
// engine's end, behind the 128-byte AMSDOS header a .CYB has.
//   CLS: bits 0-1 the immediate's bytes, bit 2 a ModR/M byte, bits 4-7 the kind: 0 plain, 1 a
//   rel8 branch, 2 JMP rel8, 3 JMP rel16, 4 CALL rel16, 5 the run ends after it (RET, HLT), 6 no
//   handler, 7 F6, 8 F7 (TEST has an immediate), 9 FF (CALL / JMP r/m), 10 INT
function buildCyb() {
	var fs = require('fs'), path = require('path'), cp = require('child_process');
	var X = require('./x86dec.js');
	var ROOT = path.join(__dirname, '..');
	var SJ = process.env.SJASMPLUS || '/home/claude/tools/sjasmplus/sjasmplus';
	var OUT = path.join(ROOT, 'build', 'cyb');
	function hex(n, w) { return ('0000' + n.toString(16).toUpperCase()).slice(-(w || 4)); }
	fs.mkdirSync(OUT, { recursive: true });
	var SRC = fs.readFileSync(path.join(ROOT, 'src', 'n86.asm'), 'latin1').split('\n');
	var head = [], body = [], inBlocks = false, ops = {};
	SRC.forEach(function (line) {
		if (/^;@block\s/.test(line)) { inBlocks = true; return; }
		var o = /^;@op\s+([0-9A-F]{2})\s+(\w+)/.exec(line);
		if (o) { ops[parseInt(o[1], 16)] = o[2]; return; }
		(inBlocks ? body : head).push(line);
	});
	var src = head.concat(['            org     #0100', '            jp      c_start', '            org     CODEORG'], body, ['            align   256', 'c_dyn:']);
	var f = path.join(OUT, 'N86.ASM'), bin = path.join(OUT, 'n86.bin'), sym = path.join(OUT, 'N86.sym');
	src.push('            savebin "n86.bin", 0, 65536');
	fs.writeFileSync(f, src.join('\n'));
	try {
		cp.execFileSync(SJ, ['--nologo', '--msg=war', '-DCYB', '--sym=' + sym, f], { cwd: OUT, stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) { throw new Error('sjasmplus (cyb):\n' + e.stdout + e.stderr); }
	var S = {};
	fs.readFileSync(sym, 'latin1').split('\n').forEach(function (l) { var m = /^(\S+): EQU 0x([0-9A-F]+)/.exec(l); if (m) S[m[1]] = parseInt(m[2], 16); });
	var img = Buffer.from(fs.readFileSync(bin));
	fs.unlinkSync(bin);
	for (var op = 0; op < 256; op++) {
		img.writeUInt16LE(S[ops[op] || 'h_bad'], S.HTAB + op * 2);
		var d = X.T[op], k = d[0], c = 0;
		if (k == 'x' || k == 'f' || !ops[op]) c = 0x60;
		else if (k == 'p') c = 0x00;
		else if (k == '1') c = d[1] | ((op == 0xC3 || op == 0xC2 || op == 0xCB || op == 0xCA || op == 0xCF || op == 0xF4) ? 0x50 : (op == 0xCD ? 0xA0 : 0));
		else if (k == 'm') c = 4 | d[1] | (op == 0xF6 ? 0x70 : op == 0xF7 ? 0x80 : op == 0xFF ? 0x90 : 0);
		else if (k == 'j8') c = op == 0xEB ? 0x20 : 0x10;
		else if (k == 'j16') c = 0x30;
		else if (k == 'c16') c = 0x40;
		img[S.CLS + op] = c;
	}
	var r8 = [0, 2, 4, 6, 1, 3, 5, 7];
	for (var mr = 0; mr < 256; mr++) {
		img[S.RM16T + mr] = (mr & 7) * 2; img[S.REG16T + mr] = ((mr >> 3) & 7) * 2;
		img[S.RM8T + mr] = r8[mr & 7]; img[S.REG8T + mr] = r8[(mr >> 3) & 7];
	}
	img.writeUInt16LE(0x1000, S.COMSEG);
	var body2 = img.slice(0x100, S.c_dyn);
	var hdr = Buffer.alloc(128, 0);
	hdr[18] = 2; hdr.writeUInt16LE(0x0100, 21); hdr.writeUInt16LE(body2.length, 24); hdr.writeUInt16LE(0x0100, 26);
	hdr.writeUIntLE(body2.length, 64, 3);
	hdr.writeUInt16LE(Array.prototype.reduce.call(hdr.slice(0, 67), function (a, b) { return a + b; }, 0) & 0xFFFF, 67);
	fs.writeFileSync(path.join(OUT, 'N86.CYB'), Buffer.concat([hdr, body2]));
	fs.writeFileSync(path.join(OUT, 'N86.COM'), body2);
	fs.writeFileSync(path.join(OUT, 'n86.json'), JSON.stringify({ syms: S, ops: ops }, null, 1));
	console.log('CyborgOS: build/cyb/N86.CYB - ' + body2.length + ' bytes (the engine &' + hex(S.CODEORG) + '-&' + hex(S.c_dyn - 1) + ')');
}
