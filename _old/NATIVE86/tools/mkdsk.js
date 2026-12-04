// tools/mkdsk.js - a CPC data format disc image (CPCEMU .DSK: 40 tracks, one side, 9 sectors of
// 512 bytes, #C1-#C9; 64 directory entries in blocks 0-1, 1K blocks, 178K for files) with files
// on it, as AMSDOS writes them. Files without an AMSDOS header are given one (binary).
// (c) 2026 Cyborg Unicorn Pty Ltd
//
//   node tools/mkdsk.js out.dsk FILE[=path][@load[,exec]|@ascii] ...
//
// FILE: the name on the disc (8.3). path: where it is (default: FILE). @load,exec (hex): the
// header's load and run addresses when one is made. @ascii: no header (a BASIC listing in
// ASCII: BASIC's RUN reads it as text). Says how full the disc is; stops when a file
// doesn't fit.
'use strict';
var fs = require('fs');
var a = process.argv.slice(2);
if (a.length < 2) { console.log('node tools/mkdsk.js out.dsk FILE[=path][@load[,exec]] ...'); process.exit(1); }
var TR = 40, SEC = 9, SS = 512, BLK = 1024, NBLK = TR * SEC * SS / BLK;
var img = Buffer.alloc(TR * SEC * SS, 0xE5);
var dir = Buffer.alloc(2 * BLK, 0xE5), de = 0, nb = 2;
function hasHeader(d) {
	if (d.length < 128) return false;
	var s = 0; for (var i = 0; i < 67; i++) s += d[i];
	return (s & 0xFFFF) === d.readUInt16LE(67) && s !== 0;
}
function header(name, data, load, exec) {
	var h = Buffer.alloc(128), b = name.split('.');
	h.write((b[0] + '        ').slice(0, 8), 1, 'latin1');
	h.write(((b[1] || '') + '   ').slice(0, 3), 9, 'latin1');
	h[18] = 2; h.writeUInt16LE(load, 21); h.writeUInt16LE(data.length & 0xFFFF, 24); h.writeUInt16LE(exec, 26);
	h.writeUInt16LE(data.length & 0xFFFF, 64); h[66] = data.length >> 16;
	var s = 0; for (var i = 0; i < 67; i++) s += h[i];
	h.writeUInt16LE(s & 0xFFFF, 67);
	return Buffer.concat([h, data]);
}
for (var k = 1; k < a.length; k++) {
	var asc = /@ascii$/i.test(a[k]), arg = a[k].replace(/@ascii$/i, '');
	var m = /^([^=@]+)(?:=([^@]+))?(?:@([0-9A-Fa-f]+)(?:,([0-9A-Fa-f]+))?)?$/.exec(arg);
	var name = m[1].toUpperCase(), data = fs.readFileSync(m[2] || m[1]);
	if (!asc && !hasHeader(data)) data = header(name, data, parseInt(m[3] || '4000', 16), parseInt(m[4] || m[3] || '0', 16));
	var blocks = Math.ceil(data.length / BLK), recs = Math.ceil(data.length / 128);
	var ext = Math.ceil(blocks / 16);
	if (nb + blocks > NBLK || de + ext > 64) { console.log('mkdsk: ' + name + ' does not fit (' + (NBLK - nb) + 'K left)'); process.exit(1); }
	for (var b = 0; b < blocks; b++) data.copy(img, (nb + b) * BLK, b * BLK, Math.min(data.length, (b + 1) * BLK));
	var p = name.split('.');
	for (var e = 0; e < ext; e++) {
		var o = de * 32; dir[o] = 0;
		dir.write((p[0] + '        ').slice(0, 8), o + 1, 'latin1');
		dir.write(((p[1] || '') + '   ').slice(0, 3), o + 9, 'latin1');
		dir[o + 12] = e; dir[o + 13] = 0; dir[o + 14] = 0;
		dir[o + 15] = Math.min(128, recs - e * 128);
		for (var j = 0; j < 16; j++) { var bb = e * 16 + j; dir[o + 16 + j] = bb < blocks ? nb + bb : 0; }
		de++;
	}
	nb += blocks;
	console.log('mkdsk: ' + name + ' ' + data.length + ' bytes');
}
dir.copy(img, 0);
// the image: the disc's header, then each track's header and its 9 sectors
var out = [], dh = Buffer.alloc(256);
dh.write('MV - CPCEMU Disk-File\r\nDisk-Info\r\n', 0, 'latin1');
dh.write('NTC mkdsk', 34, 'latin1');
dh[48] = TR; dh[49] = 1; dh.writeUInt16LE(256 + SEC * SS, 50);
out.push(dh);
for (var t = 0; t < TR; t++) {
	var th = Buffer.alloc(256);
	th.write('Track-Info\r\n', 0, 'latin1');
	th[16] = t; th[17] = 0; th[20] = 2; th[21] = SEC; th[22] = 0x4E; th[23] = 0xE5;
	for (var s = 0; s < SEC; s++) { th[24 + s * 8] = t; th[25 + s * 8] = 0; th[26 + s * 8] = 0xC1 + s; th[27 + s * 8] = 2; }
	out.push(th, img.subarray(t * SEC * SS, (t + 1) * SEC * SS));
}
fs.writeFileSync(a[0], Buffer.concat(out));
console.log('mkdsk: ' + a[0] + ': ' + (nb - 2) + 'K of 178K used, ' + de + ' of 64 directory entries');
