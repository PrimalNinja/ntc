// tools/x86dec.js - 8086 instruction lengths and flow, for building the doubled image (not an
// emulator: it only says how many bytes each instruction is and where control can go next, so the
// image can be laid out and its direct branches pre-baked to physical addresses).
// (c) 2026 Cyborg Unicorn Pty Ltd
'use strict';

// the one-byte opcodes: [kind, immediate bytes]
//   kind: 'x' invalid on an 8086 here, 'p' prefix, '1' no ModR/M, 'm' ModR/M,
//         'j8' rel8 branch, 'j16' rel16 jump, 'c16' rel16 call, 'f' far pointer (4 bytes)
function table() {
	var t = [];
	for (var i = 0; i < 256; i++) t[i] = ['x', 0];
	function set(a, b, k, imm) { for (var i = a; i <= b; i++) t[i] = [k, imm]; }
	// the ALU rows 00-3F: r/m forms, AL/AX immediate, push/pop seg, prefixes, BCD adjusts
	for (var r = 0; r < 8; r++) {
		var o = r * 8;
		set(o, o + 3, 'm', 0);
		t[o + 4] = ['1', 1];
		t[o + 5] = ['1', 2];
	}
	t[0x06] = ['1', 0]; t[0x07] = ['1', 0]; t[0x0E] = ['1', 0]; t[0x0F] = ['x', 0];
	t[0x16] = ['1', 0]; t[0x17] = ['1', 0]; t[0x1E] = ['1', 0]; t[0x1F] = ['1', 0];
	t[0x26] = ['p', 0]; t[0x2E] = ['p', 0]; t[0x36] = ['p', 0]; t[0x3E] = ['p', 0];
	t[0x27] = ['1', 0]; t[0x2F] = ['1', 0]; t[0x37] = ['1', 0]; t[0x3F] = ['1', 0];
	set(0x40, 0x5F, '1', 0);
	set(0x70, 0x7F, 'j8', 0);
	t[0x80] = ['m', 1]; t[0x81] = ['m', 2]; t[0x82] = ['m', 1]; t[0x83] = ['m', 1];
	set(0x84, 0x8F, 'm', 0);
	set(0x90, 0x99, '1', 0);
	t[0x9A] = ['f', 4];
	set(0x9B, 0x9F, '1', 0);
	set(0xA0, 0xA3, '1', 2);
	set(0xA4, 0xA7, '1', 0);
	t[0xA8] = ['1', 1]; t[0xA9] = ['1', 2];
	set(0xAA, 0xAF, '1', 0);
	set(0xB0, 0xB7, '1', 1);
	set(0xB8, 0xBF, '1', 2);
	t[0xC2] = ['1', 2]; t[0xC3] = ['1', 0];
	t[0xC4] = ['m', 0]; t[0xC5] = ['m', 0];
	t[0xC6] = ['m', 1]; t[0xC7] = ['m', 2];
	t[0xCA] = ['1', 2]; t[0xCB] = ['1', 0];
	t[0xCC] = ['1', 0]; t[0xCD] = ['1', 1]; t[0xCE] = ['1', 0]; t[0xCF] = ['1', 0];
	set(0xD0, 0xD3, 'm', 0);
	t[0xD4] = ['1', 1]; t[0xD5] = ['1', 1];
	t[0xD7] = ['1', 0];
	set(0xD8, 0xDF, 'm', 0);
	set(0xE0, 0xE3, 'j8', 0);
	set(0xE4, 0xE7, '1', 1);
	t[0xE8] = ['c16', 2]; t[0xE9] = ['j16', 2];
	t[0xEA] = ['f', 4]; t[0xEB] = ['j8', 0];
	set(0xEC, 0xEF, '1', 0);
	t[0xF0] = ['p', 0]; t[0xF2] = ['p', 0]; t[0xF3] = ['p', 0];
	t[0xF4] = ['1', 0]; t[0xF5] = ['1', 0];
	t[0xF6] = ['m', 0]; t[0xF7] = ['m', 0];		// (+1 / +2 for TEST: /0)
	set(0xF8, 0xFD, '1', 0);
	t[0xFE] = ['m', 0]; t[0xFF] = ['m', 0];
	return t;
}
var T = table();

function modrmLen(b) {
	var mod = b >> 6, rm = b & 7;
	if (mod == 3) return 0;
	if (mod == 1) return 1;
	if (mod == 2) return 2;
	return rm == 6 ? 2 : 0;
}

// one instruction at mem[off] (off is the IP in the segment): { len, op, kind, modrm, reg,
// target (IP, for direct branches), flow: 'next' | 'jump' | 'branch' | 'call' | 'stop' }
function decode(mem, off) {
	var op = mem[off & 0xFFFF], d = T[op], k = d[0];
	var r = { ip: off, op: op, kind: k, len: 1, flow: 'next' };
	if (k == 'x') { r.bad = true; r.flow = 'stop'; return r; }
	if (k == 'p') return r;
	if (k == '1') {
		r.len = 1 + d[1];
		if (op == 0xC3 || op == 0xC2 || op == 0xCB || op == 0xCA || op == 0xCF || op == 0xF4) r.flow = 'stop';
		if (op == 0xCD && mem[(off + 1) & 0xFFFF] == 0x20) r.flow = 'stop';
		return r;
	}
	if (k == 'm') {
		var m = mem[(off + 1) & 0xFFFF];
		r.modrm = m; r.reg = (m >> 3) & 7;
		var imm = d[1];
		if (op == 0xF6 && r.reg == 0) imm = 1;
		if (op == 0xF7 && r.reg == 0) imm = 2;
		r.len = 2 + modrmLen(m) + imm;
		if (op == 0xFF) {
			if (r.reg == 2) r.flow = 'icall';
			if (r.reg == 4) r.flow = 'stop';			// JMP r/m: its target is found when it runs
			if (r.reg == 3 || r.reg == 5) { r.bad = true; r.flow = 'stop'; }	// far: not in phase 1
		}
		return r;
	}
	if (k == 'j8') {
		var rel = mem[(off + 1) & 0xFFFF]; if (rel > 127) rel -= 256;
		r.len = 2; r.target = (off + 2 + rel) & 0xFFFF;
		r.flow = op == 0xEB ? 'jump' : 'branch';
		return r;
	}
	if (k == 'j16' || k == 'c16') {
		var rel16 = mem[(off + 1) & 0xFFFF] | mem[(off + 2) & 0xFFFF] << 8;
		r.len = 3; r.target = (off + 3 + rel16) & 0xFFFF;
		r.flow = k == 'j16' ? 'jump' : 'call';
		return r;
	}
	if (k == 'f') { r.len = 5; r.bad = true; r.flow = 'stop'; return r; }	// far: not in phase 1
	return r;
}

// recursive descent from the entry points: the instructions control can reach (by their IP),
// never the data between them. Then the targets an indirect CALL / JMP may reach, tried as
// further entries (kept only if they decode cleanly and don't overlap what was found): the words
// of a table it indexes (CALL / JMP [table + reg], read while they point into the program), and
// immediate words that point into the program (MOV r16 / MOV r/m16, imm: a function's address)
function descend(mem, entries, lo, hi, found) {
	var got = new Map(), todo = entries.slice(), ok = true;
	function has(ip) { return found.has(ip) || got.has(ip); }
	while (todo.length && ok) {
		var ip = todo.pop(), prev = null;
		while (true) {
			if (ip < lo || ip >= hi) { ok = false; break; }
			if (has(ip)) break;
			var ins = decode(mem, ip);
			// INT 21h with AH = 4Ch just set (MOV AH,4Ch / MOV AX,4Cxxh before it): the end
			if (ins.op == 0xCD && mem[(ip + 1) & 0xFFFF] == 0x21 && prev && ((prev.op == 0xB4 && mem[(prev.ip + 1) & 0xFFFF] == 0x4C) || (prev.op == 0xB8 && mem[(prev.ip + 2) & 0xFFFF] == 0x4C))) ins.flow = 'stop';
			if (ins.bad) ins.len = 1;		// (kept: it stops there, its handler says so if it runs)
			got.set(ip, ins);
			prev = ins;
			if (ins.target !== undefined) todo.push(ins.target);
			if (ins.flow == 'stop' || ins.flow == 'jump') break;
			ip = (ip + ins.len) & 0xFFFF;
		}
	}
	return { got: got, ok: ok };
}
function overlaps(list) {
	for (var i = 1; i < list.length; i++) if (list[i - 1].ip + list[i - 1].len > list[i].ip) return [list[i - 1].ip, list[i].ip];
	return null;
}
function sorted(map) { return Array.from(map.values()).sort(function (a, b) { return a.ip - b.ip; }); }
function discover(mem, entries, lo, hi) {
	var found = new Map(), errors = [];
	var r = descend(mem, entries, lo, hi, found);
	r.got.forEach(function (v, k) { found.set(k, v); });
	if (!r.ok) errors.push('flow leaves the program');
	var tried = new Set(), more = true, seedsOk = new Set();
	while (more) {
		more = false;
		var seeds = [];
		found.forEach(function (ins) {
			var b0 = mem[(ins.ip + 1) & 0xFFFF];
			// CALL / JMP [disp16 + reg] or [disp16]: the table's words
			if (ins.op == 0xFF && (ins.reg == 2 || ins.reg == 4) && (b0 >> 6) != 3 && ((b0 >> 6) == 2 || ((b0 >> 6) == 0 && (b0 & 7) == 6))) {
				var t = mem[(ins.ip + 2) & 0xFFFF] | mem[(ins.ip + 3) & 0xFFFF] << 8;
				for (var k = 0; k < 256; k++) {
					var w = mem[(t + 2 * k) & 0xFFFF] | mem[(t + 2 * k + 1) & 0xFFFF] << 8;
					if (w < lo || w >= hi) break;
					seeds.push(w);
				}
			}
			if (ins.op >= 0xB8 && ins.op <= 0xBF) seeds.push(mem[(ins.ip + 1) & 0xFFFF] | mem[(ins.ip + 2) & 0xFFFF] << 8);
			if (ins.op == 0xC7) { var e = ins.ip + ins.len - 2; seeds.push(mem[e & 0xFFFF] | mem[(e + 1) & 0xFFFF] << 8); }
		});
		seeds.forEach(function (sd) {
			if (sd < lo || sd >= hi || found.has(sd) || tried.has(sd)) return;
			tried.add(sd);
			var q = descend(mem, [sd], lo, hi, found);
			if (!q.ok) return;
			var bad = false; q.got.forEach(function (v) { if (v.bad) bad = true; });
			if (bad) return;
			var all = new Map(found); q.got.forEach(function (v, k) { all.set(k, v); });
			if (overlaps(sorted(all))) return;
			q.got.forEach(function (v, k) { found.set(k, v); });
			seedsOk.add(sd);
			more = true;
		});
	}
	var list = sorted(found);
	var ov = overlaps(list);
	if (ov) errors.push('overlapping instructions at ' + hex4(ov[0]) + ' and ' + hex4(ov[1]));
	return { list: list, errors: errors, seeds: seedsOk };
}

// (the SMC build) the bytes between what was found, up to its end, decoded too - code that only
// a changed branch can reach (kept where they don't overlap what was found)
function sweep(mem, list) {
	var found = new Map(list.map(function (i) { return [i.ip, i]; }));
	var starts = list.map(function (i) { return i.ip; });
	var lo = starts[0], hi = 0; list.forEach(function (i) { hi = Math.max(hi, i.ip + i.len); });
	var ip = lo, k = 0;
	while (ip < hi) {
		if (found.has(ip)) { ip += found.get(ip).len; continue; }
		while (k < starts.length && starts[k] < ip) k++;
		var next = k < starts.length ? starts[k] : hi;
		var ins = decode(mem, ip);
		if (ins.bad) ins.len = 1;
		if (ip + ins.len > next) { ip++; continue; }
		ins.swept = true;
		found.set(ip, ins);
		ip += ins.len;
	}
	return Array.from(found.values()).sort(function (a, b) { return a.ip - b.ip; });
}

function hex4(n) { return ('000' + n.toString(16).toUpperCase()).slice(-4); }

module.exports = { decode: decode, discover: discover, sweep: sweep, T: T, hex4: hex4 };
