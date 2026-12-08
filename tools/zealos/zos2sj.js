// zos2sj.js - Zeal 8-bit OS's source (written for z88dk's z80asm and its linker) as ONE source
// file sjasmplus assembles: no z88dk needed to build the OS or a program written for its SDK.
//
//   node zos2sj.js --src=ZEAL_OS --config=FILE.conf --out=DIR [--name=os]
//        [--linker=FILE] [--inc=DIR,...] [--bin=NAME.bin] [--org=N] FILE.asm ...
//
//   --src      the Zeal-8-bit-OS folder (paths below are in it unless they exist as given)
//   --config   a Kconfig result (configs/zeal8bit/emu.conf): CONFIG_X=y / =n / =value / ="text";
//              "# CONFIG_X is not set" and every CONFIG_ name the sources use but the file
//              leaves out are 0
//   --linker   the linker script: its SECTION lines give the sections' order, ORG the address of
//              the section before it. Without one: the sections in the order the sources name
//              them, from --org (a program: 0x4000)
//   --inc      folders INCLUDE looks in, after the including file's own
//   --lib      folders of a library's source files: one is taken only when a file already in
//              names one of its PUBLIC labels (as the linker takes modules out of a .lib)
//   --out      where NAME.asm goes; sjasmplus NAME.asm there makes --bin (NAME.bin)
//
// What it does (z80asm -> sjasmplus):
//   - one module per source file: its labels are its own (MODULE), the ones it declares PUBLIC
//     are global (@name); EXTERN lines go (a name not found in the module is looked for
//     globally). Header files (the ones INCLUDEd, once each) are global, before everything.
//   - the linker's work: each section's parts gathered in the linker script's order, with the
//     linker's symbols __SECTION_head, __SECTION_tail, __SECTION_size. Sections after an ORG
//     that is not the first are data without a place in the binary (the kernel's RAM).
//     An IF open where a file changes section is closed in the part left and opened again in
//     the part entered.
//   - directives: DEFC a = b -> a EQU b; DEFB / DEFM -> DB; DEFW -> DW; DEFS -> DS; DEFGROUP and
//     DEFVARS -> EQUs; REPTI written out; ASMPC -> $; NAME(a, b) macro calls -> NAME a, b (an
//     argument with a comma in it in < >); a macro's dummy parameter "_" dropped
//   - instructions: add / adc / sbc with one operand get their "a,"; z80asm's ld (de), n is
//     ex de, hl : ld (hl), n : ex de, hl; a character with a backslash ('\n') is its number
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
'use strict';
var fs = require('fs'), path = require('path');

var objArg = { inc: '' };
var arrSrc = [];
process.argv.slice(2).forEach(function(a)
{
	var m = a.match(/^--(\w+)(?:=(.*))?$/);
	if (m) { objArg[m[1]] = (m[2] === undefined) ? true : m[2]; } else { arrSrc.push(a); }
});
function die(s) { process.stderr.write('ERR ' + s + '\n'); process.exit(1); }
if (!objArg.src || !objArg.out || arrSrc.length === 0)
{
	console.log('node zos2sj.js --src=ZEAL_OS --config=FILE.conf --out=DIR [--name=os] [--linker=FILE] [--inc=DIR,...] [--bin=NAME.bin] [--org=N] FILE.asm ...');
	process.exit(1);
}
var SRC = path.resolve(objArg.src);
var NAME = objArg.name || 'os';
function inSrc(p) { return fs.existsSync(p) ? path.resolve(p) : path.join(SRC, p); }
var arrInc = String(objArg.inc).split(',').filter(function(s) { return s; }).map(inSrc);

// ---- the configuration
var objCfg = {};		// name -> { num: '1' } or { str: 'text' }
if (objArg.config)
{
	fs.readFileSync(inSrc(objArg.config), 'utf8').split(/\r?\n/).forEach(function(l)
	{
		var m = l.match(/^(CONFIG_\w+)=(.*)$/), n = l.match(/^# (CONFIG_\w+) is not set/);
		if (n) { objCfg[n[1]] = { num: '0' }; }
		if (!m) { return; }
		if (/^".*"$/.test(m[2])) { objCfg[m[1]] = { str: m[2].slice(1, -1) }; }
		else { objCfg[m[1]] = { num: (m[2] === 'y') ? '1' : (m[2] === 'n') ? '0' : m[2] }; }
	});
}
String(objArg.define || '').split(',').filter(function(s) { return s; }).forEach(function(s)
{
	var a = s.split('=');
	objCfg[a[0]] = { num: (a[1] === undefined) ? '1' : a[1] };
});

// ---- reading: a file's lines, its INCLUDEs found
function findInc(strName_a, strFrom_a)
{
	var arrTry = [path.dirname(strFrom_a)].concat(arrInc), i, p;
	for (i = 0; i < arrTry.length; i++)
	{
		p = path.join(arrTry[i], strName_a);
		if (fs.existsSync(p)) { return p; }
	}
	return null;
}
function splitComment(strLine_a)		// [code, comment] - a ; outside quotes starts the comment
{
	var i, c, q = '';
	for (i = 0; i < strLine_a.length; i++)
	{
		c = strLine_a.charAt(i);
		if (q) { if (c === '\\') { i++; } else if (c === q) { q = ''; } }
		else if (c === '"' || c === "'") { q = (c === "'" && !/^'(\\.|[^'])'/.test(strLine_a.slice(i))) ? '' : c; }
		else if (c === ';') { return [strLine_a.slice(0, i), strLine_a.slice(i)]; }
	}
	return [strLine_a, ''];
}
function splitArgs(str_a)				// at commas outside quotes and brackets
{
	var arr = [], i, c, q = '', d = 0, s = '';
	for (i = 0; i < str_a.length; i++)
	{
		c = str_a.charAt(i);
		if (q) { s += c; if (c === '\\') { s += str_a.charAt(++i); } else if (c === q) { q = ''; } continue; }
		if (c === '"' || (c === "'" && /^'(\\.|[^'])'/.test(str_a.slice(i)))) { q = c; s += c; continue; }
		if (c === '(') { d++; }
		if (c === ')') { d--; }
		if (c === ',' && d === 0) { arr.push(s.trim()); s = ''; continue; }
		s += c;
	}
	if (s.trim() !== '' || arr.length > 0) { arr.push(s.trim()); }
	return arr;
}

// first pass over every file (sources and what they include): the macros' names, the CONFIG_
// names used
var objMacro = {}, objSeenCfg = {}, objScanned = {};
var objExtern = {};			// names some file declares EXTERN: global where they are defined
var objHdrWord = {};		// every word the headers use: a label of a source file among them is global
var objDefined = {};		// names defined somewhere (labels, DEFC, DEFINE, group and struct members)
var objHdrDefs = {}, objHdrFile = {};	// a constant two headers define (each module had its own copy) is written name = value
var objDefFiles = {};		// a label: how many times source files define it
var objIfWord = {};			// words in IF lines: one defined nowhere is 0 (as z80asm has it)
function scan(strFile_a, blnHdr_a)
{
	var blnBrace = false;
	if (objScanned[strFile_a]) { return; }
	objScanned[strFile_a] = true;
	fs.readFileSync(strFile_a, 'utf8').split(/\r?\n/).forEach(function(l)
	{
		var c = splitComment(l)[0], m;
		(c.match(/\bCONFIG_\w+/g) || []).forEach(function(n) { objSeenCfg[n] = true; });
		if (blnHdr_a) { (c.replace(/"[^"]*"/g, '').match(/[A-Za-z_]\w*/g) || []).forEach(function(n) { objHdrWord[n] = true; }); }
		m = c.match(/^\s*MACRO\s+(\w+)/i);
		if (m) { objMacro[m[1]] = true; objDefined[m[1]] = true; }
		if ((m = c.match(/^\s*EXTERN\s+(.*)$/i))) { m[1].split(',').forEach(function(n) { objExtern[n.trim()] = true; }); }
		if ((m = c.match(/^\s*(?:DEFC|DEFINE|#define)\s+(\w+)/i))) { objDefined[m[1]] = true; }
		if (blnHdr_a && (m = c.match(/^\s*DEFC\s+(\w+)/i)))
		{
			if (!objHdrFile[m[1]]) { objHdrFile[m[1]] = strFile_a; objHdrDefs[m[1]] = 1; }
			else if (objHdrFile[m[1]] !== strFile_a) { objHdrDefs[m[1]] = 2; }
		}
		if ((m = c.match(/^\s*@?([A-Za-z_]\w*)\s*:/)))
		{
			objDefined[m[1]] = true;
			if (!blnHdr_a) { objDefFiles[m[1]] = (objDefFiles[m[1]] || 0) + 1; }
		}
		if (/^\s*(DEFGROUP|DEFVARS)\b/i.test(c)) { blnBrace = true; }
		if (blnBrace && (m = c.replace(/^\s*(DEFGROUP|DEFVARS)[^{]*/i, '').match(/^[\s{]*([A-Za-z_]\w*)/))) { objDefined[m[1]] = true; }
		if (blnBrace && c.indexOf('}') >= 0) { blnBrace = false; }
		if ((m = c.match(/^\s*(?:IF|ELIF)\s+(.*)$/i))) { (m[1].match(/[A-Za-z_]\w*/g) || []).forEach(function(n) { objIfWord[n] = true; }); }
		m = c.match(/^\s*INCLUDE\s+"([^"]+)"/i);
		if (m && m[1] !== 'osconfig.asm')
		{
			var p = findInc(m[1], strFile_a);
			if (!p) { die(strFile_a + ': no ' + m[1]); }
			scan(p, blnHdr_a || !/^ps2_scan_/.test(m[1]));
		}
	});
}
// has this file the configuration? (INCLUDE "osconfig.asm", itself or through what it includes.)
// z80asm assembles each source file by itself: in a file without it a CONFIG_ name is defined
// nowhere, and its IF is false - whatever the configuration says. Kept as it is, so the
// binary is the one z80asm makes.
var objHasCfg = {};
function hasCfg(strFile_a)
{
	var blnHas = false;
	if (objHasCfg[strFile_a] !== undefined) { return objHasCfg[strFile_a]; }
	objHasCfg[strFile_a] = false;
	fs.readFileSync(strFile_a, 'utf8').split(/\r?\n/).forEach(function(l)
	{
		var m = splitComment(l)[0].match(/^\s*INCLUDE\s+"([^"]+)"/i), p;
		if (!m || blnHas) { return; }
		if (m[1] === 'osconfig.asm') { blnHas = true; return; }
		p = findInc(m[1], strFile_a);
		if (p && hasCfg(p)) { blnHas = true; }
	});
	objHasCfg[strFile_a] = blnHas;
	return blnHas;
}
var arrFiles = arrSrc.map(inSrc);
// --lib=DIR,...: a library's source files - one goes in only when a file already in names one
// of its PUBLIC labels (the linker's way with a .lib), and so on from that one
(function()
{
	var arrLibIn = [];
	var objBy = {}, objWords = {}, arrTodo = arrFiles.slice(), objIn = {};
	String(objArg.lib || '').split(',').filter(function(d) { return d; }).forEach(function(d)
	{
		d = inSrc(d);
		fs.readdirSync(d).filter(function(f) { return /\.asm$/i.test(f); }).sort().forEach(function(f)
		{
			fs.readFileSync(path.join(d, f), 'utf8').split(/\r?\n/).forEach(function(l)
			{
				var m = splitComment(l)[0].match(/^\s*PUBLIC\s+(.*)$/i);
				if (m) { m[1].split(',').forEach(function(n) { objBy[n.trim()] = path.join(d, f); }); }
			});
		});
	});
	// which of the library's modules, and in what order - z80asm's linker's: the library's
	// modules are gone through in their own order (the files by name); one that defines a name
	// still wanted is taken, and what it wants itself is taken straight after it
	function wordsOf(strFile_a)
	{
		var o = {};
		fs.readFileSync(strFile_a, 'utf8').split(/\r?\n/).forEach(function(l)
		{
			(splitComment(l)[0].match(/[A-Za-z_]\w*/g) || []).forEach(function(w) { if (objBy[w] && objBy[w] !== strFile_a) { o[objBy[w]] = true; } });
		});
		return o;
	}
	var arrLibAll = [], objWant = {};
	Object.keys(objBy).forEach(function(w) { if (arrLibAll.indexOf(objBy[w]) < 0) { arrLibAll.push(objBy[w]); } });
	arrLibAll.sort();
	arrTodo.forEach(function(f) { var o = wordsOf(f); Object.keys(o).forEach(function(g) { objWant[g] = true; }); });
	function take(strFile_a)
	{
		var o = wordsOf(strFile_a);
		objIn[strFile_a] = true;
		arrLibIn.push(strFile_a);
		arrLibAll.forEach(function(g) { if (o[g] && !objIn[g]) { take(g); } });
	}
	arrLibAll.forEach(function(g) { if (objWant[g] && !objIn[g]) { take(g); } });
	arrLibIn.forEach(function(f) { arrFiles.push(f); });
})();
arrFiles.forEach(function(f) { scan(f, false); });
Object.keys(objCfg).forEach(function(k) { if (objCfg[k].str !== undefined) { objMacro[k] = true; } });

// ---- the output: the preamble (global: the configuration, the headers), then the sections
var arrPre = [];
var objSec = {};			// name -> lines
var arrSecSeen = [];
var objHdrDone = {};
var intGen = 0;
var objGlobalDef = {};
var intTmp = 0;
var objLocalMac = {};			// the file being written: its own macros' names
var objSecOrg = {};			// a section's ORG given in a source file

function sec(strName_a)
{
	if (!objSec[strName_a]) { objSec[strName_a] = []; arrSecSeen.push(strName_a); }
	return objSec[strName_a];
}

// one statement (no label, no comment) translated; null: dropped
function stmt(strCode_a, objPub_a)
{
	var m, s = strCode_a.trim(), strOp, strRest, arrA;

	if (s === '') { return ''; }
	m = s.match(/^(\S+)\s*(.*)$/);
	strOp = m[1]; strRest = m[2];
	// a macro call written NAME(args)
	m = s.match(/^(\w+)\s*\((.*)\)$/);
	if (m && objMacro[m[1]] && balanced(m[2])) { strOp = m[1]; strRest = m[2]; }
	else if ((m = s.match(/^(\w+)\((.*)$/)) && objMacro[m[1]]) { strOp = m[1]; strRest = '(' + m[2]; }
	if (objMacro[strOp])
	{
		arrA = splitArgs(strRest).map(function(a) { return (a.indexOf(',') >= 0) ? '<' + a + '>' : a; });
		return (objLocalMac[strOp] || strOp) + (arrA.length ? ' ' + arrA.join(', ') : '');
	}
	if (strOp === '#define') { return 'DEFINE ' + strRest; }		// (the C preprocessor's, which z80asm takes)
	switch (strOp.toUpperCase())
	{
		case 'EXTERN': return null;
		case 'PUBLIC': return null;
		case 'DEFC':
			m = strRest.match(/^(\w+)\s*=\s*(.*)$/);
			if (!m) { die('DEFC? ' + s); }
			if (objCfg[m[1]]) { return '\x01\t; (' + m[1] + ': the configuration\'s)'; }
			if (!objPub_a && objHdrDefs[m[1]] > 1) { return '\x01' + m[1] + ' = ' + expr(m[2]); }
			return '\x01' + ((objPub_a && objPub_a[m[1]]) ? '@' : '') + m[1] + ' EQU ' + expr(m[2]);
		case 'DEFB': case 'DEFM': return 'DB ' + expr(strRest);
		case 'DEFW': return 'DW ' + expr(strRest);
		case 'DEFS':
			// DEFS n, "text" (or a macro's parameter standing for one): the text, then 0s up to n
			arrA = splitArgs(strRest);
			if (arrA.length === 2 && (/^"/.test(arrA[1]) || /^zq\d+q$/.test(arrA[1])))
			{
				intTmp++;
				return '\x03.zds' + intTmp + ':\n\tDB ' + expr(arrA[1]) + '\n\tDS (' + expr(arrA[0]) + ') - ($ - .zds' + intTmp + ')';
			}
			return 'DS ' + expr(strRest);
		case 'MACRO':
			m = strRest.match(/^(\w+)\s*(.*)$/);
			arrA = splitArgs(m[2]);
			return 'MACRO ' + m[1] + (arrA.length ? ' ' + arrA.join(', ') : '');
		case 'LD':
			// z80asm's ld (de), n: through HL (EB 36 n EB)
			if ((m = strRest.match(/^\(\s*de\s*\)\s*,\s*(.+)$/i)) && !/^a$/i.test(m[1].trim())) { return 'ex de, hl\n\tld (hl), ' + expr(m[1]) + '\n\tex de, hl'; }
			return strOp + ' ' + expr(strRest);
		case 'ADD': case 'ADC': case 'SBC':
			if (splitArgs(strRest).length === 1) { return strOp + ' a, ' + expr(strRest); }
			return strOp + ' ' + expr(strRest);
		case 'ASSERT': return 'ASSERT ' + expr(strRest);
	}
	return strOp + (strRest ? ' ' + expr(strRest) : '');
}
function balanced(s)
{
	var d = 0, i, c, q = '';
	for (i = 0; i < s.length; i++)
	{
		c = s.charAt(i);
		if (q) { if (c === q) { q = ''; } continue; }
		if (c === '"') { q = c; continue; }
		if (c === '(') { d++; }
		if (c === ')') { d--; if (d < 0) { return false; } }
	}
	return d === 0;
}
function expr(s)
{
	var objEsc = { n: 10, r: 13, t: 9, '0': 0, '\\': 92, "'": 39, '"': 34, e: 27, a: 7, b: 8, f: 12, v: 11 };
	// (a character with a backslash is its number: sjasmplus's '...' has no escapes)
	return s.replace(/\bASMPC\b/g, '$').replace(/'\\(.)'/g, function(strAll_a, strC_a) { return (objEsc[strC_a] !== undefined) ? String(objEsc[strC_a]) : strAll_a; });
}

// a file's lines into the output. blnHdr_a: a header - global, into the preamble
function emitFile(strFile_a, blnHdr_a, objState_a)
{
	var arrL = fs.readFileSync(strFile_a, 'utf8').replace(/\\\r?\n/g, ' ').split(/\r?\n/);		// (a \ at a line's end: the next line is its rest)
	var strRel = path.relative(SRC, strFile_a);
	var strMod = 'm_' + path.basename(strFile_a).replace(/\W/g, '_') + (blnHdr_a ? '' : '_' + (++intGen));
	var objPub = {};
	var arrIf = [];				// the IFs open: [{ line, inElse }]
	var arrOut = blnHdr_a ? arrPre : (objState_a ? objState_a.out : null);
	var strSecNow = objState_a ? objState_a.sec : '';
	var i, l, a, c, m, t, strLabel;
	var blnNoCfg = !blnHdr_a && (objState_a && objState_a.nocfg !== undefined ? objState_a.nocfg : !hasCfg(strFile_a));

	var arrPend = [];
	function open(strS_a)
	{
		strSecNow = strS_a;
		arrOut = (strS_a === '') ? arrPre : sec(strS_a);		// ('': before the file's first SECTION - its own constants and macros)
		arrOut.push('; ---- ' + strRel);
		arrPend.forEach(function(x) { arrOut.push(x); });		// (the file's own first comment lines: its copyright notice)
		arrPend = [];
		arrOut.push('\tMODULE ' + strMod);
		arrIf.forEach(function(o) { arrOut.push('\t' + o.line); if (o.inElse) { arrOut.push('\tELSE'); } });
	}
	function close()
	{
		if (!arrOut || blnHdr_a) { return; }
		arrIf.forEach(function() { arrOut.push('\tENDIF'); });
		arrOut.push('\tENDMODULE');
	}
	function put(strCode_a, strCmt_a)
	{
		if (!arrOut) { if (strCode_a.trim() === '') { if (strCmt_a) { arrPend.push(strCmt_a); } return; } open(''); }
		arrOut.push(strCode_a + (strCmt_a ? (strCode_a ? '\t' : '') + strCmt_a : ''));
	}

	objLocalMac = (objState_a && objState_a.mac) || {};
	if (!blnHdr_a && !objState_a)
	{
		// a macro a source file defines is its own (z80asm: per module; sjasmplus's are global)
		arrL.forEach(function(x)
		{
			var mm = splitComment(x)[0].match(/^\s*MACRO\s+(\w+)/i);
			if (mm) { objLocalMac[mm[1]] = mm[1] + '__' + intGen; }
		});
	}
	var objMyMac = objLocalMac;
	if (!blnHdr_a)
	{
		// its global names first (a label's definition needs to know): the ones it declares
		// PUBLIC, the ones any file declares EXTERN, the ones a header names
		arrL.forEach(function(x)
		{
			var cc = splitComment(x)[0], mm = cc.match(/^\s*PUBLIC\s+(.*)$/i);
			if (mm) { mm[1].split(',').forEach(function(n) { objPub[n.trim()] = true; }); }
			mm = cc.match(/^\s*([A-Za-z_]\w*)\s*:/) || cc.match(/^\s*DEFC\s+(\w+)/i);
			// (a name several files define is each one's own unless it says PUBLIC)
			if (mm && (objExtern[mm[1]] || objHdrWord[mm[1]]) && !(objDefFiles[mm[1]] > 1)) { objPub[mm[1]] = true; }
		});
	}
	else
	{
		arrPre.push('; ---- ' + strRel);
	}
	for (i = 0; i < arrL.length; i++)
	{
		objLocalMac = objMyMac;
		a = splitComment(arrL[i]); c = a[0]; strLabel = '';
		// z80asm's @name (a label of the routine it is in) is sjasmplus's .name
		c = c.replace(/(^|[^\w.$'"])@([A-Za-z_]\w*)/g, '$1.$2');
		// a macro: its LOCAL labels are .names too, its parameter "_" a name sjasmplus takes
		if ((m = c.match(/^\s*MACRO\s+(\w+)\s*(.*)$/i)))
		{
			var arrLoc = [], arrGlob = [], blnUs = false, intE, arrPar = splitArgs(m[2]);
			for (intE = i + 1; intE < arrL.length && !/^\s*ENDM\b/i.test(arrL[intE]); intE++)
			{
				var cb = splitComment(arrL[intE])[0], ml = cb.match(/^\s*LOCAL\s+(.*)$/i);
				if (ml) { ml[1].split(',').forEach(function(n) { arrLoc.push(n.trim()); }); arrL[intE] = ''; continue; }
				if ((ml = cb.match(/^\s*PUBLIC\s+(\w+)/i))) { arrGlob.push(ml[1]); arrL[intE] = ''; continue; }
				if (/(^|[^\w.])_($|[^\w])/.test(cb)) { blnUs = true; }
			}
			// its parameters get names of their own (zqNq): sjasmplus puts a parameter in
			// wherever its name is a part between underscores too - "init" inside video_init
			if (!blnUs) { arrPar = arrPar.filter(function(x) { return x !== '_'; }); }
			var arrNew = arrPar.map(function(x, n) { return 'zq' + n + 'q'; });
			c = '\tMACRO ' + (objLocalMac[m[1]] || m[1]) + (arrNew.length ? ' ' + arrNew.join(', ') : '');
			for (var intB = i + 1; intB < intE; intB++)
			{
				var ab = splitComment(arrL[intB]);
				arrPar.forEach(function(x, n)
				{
					ab[0] = ab[0].replace(new RegExp('##' + x.replace(/\W/g, '\\$&') + '(?=$|[^\\w])', 'g'), '_' + arrNew[n])
						.replace(new RegExp('(^|[^\\w.])' + x.replace(/\W/g, '\\$&') + '(?=$|[^\\w])', 'g'), '$1' + arrNew[n]);
				});
				arrLoc.forEach(function(n) { ab[0] = ab[0].replace(new RegExp('(^|[^\\w.])' + n + '(?=$|[^\\w])', 'g'), '$1.' + n); });
				arrGlob.forEach(function(n)
				{
					if (arrPar.indexOf(n) >= 0) { n = arrNew[arrPar.indexOf(n)]; }
					ab[0] = ab[0].replace(new RegExp('^\\s*' + n + '\\s*:'), '\x02' + n + ':');
				});
				arrL[intB] = ab[0] + ab[1];
			}
		}
		// a label
		var blnMacGlob = (c.charAt(0) === '\x02');
		if (blnMacGlob) { c = c.slice(1); }
		m = c.match(/^\s*(\.?[A-Za-z_][\w]*)\s*:(.*)$/);
		if (m && !/^\s*(DEFC|DEFINE)\b/i.test(c))
		{
			strLabel = (((objPub[m[1]] && !blnHdr_a) || blnMacGlob) ? '@' : '') + m[1] + ':';
			c = m[2];
		}
		t = c.trim();
		if ((m = t.match(/^SECTION\s+(\w+)/i)))
		{
			if (blnHdr_a) { continue; }
			close();
			open(m[1]);
			continue;
		}
		if ((m = t.match(/^ORG\s+(.*)$/i)))
		{
			// (a section's own address, in a source file - a program's: no linker script)
			objSecOrg[strSecNow] = expr(m[1]);
			continue;
		}
		if ((m = t.match(/^INCLUDE\s+"([^"]+)"/i)))
		{
			if (m[1] === 'osconfig.asm') { continue; }
			var p = findInc(m[1], strFile_a);
			if (/_h\.asm$/.test(m[1]) || blnHdr_a || !arrOut)
			{
				// a header: once, global. Asked for under an IF: that IF goes with it
				if (!objHdrDone[p])
				{
					objHdrDone[p] = true;
					// (from a header, or from a source file's lines before its first SECTION: the
					// IFs are open there already - those lines are in the preamble too)
					var blnWrap = !blnHdr_a && (arrOut !== arrPre);
					if (blnWrap) { arrIf.forEach(function(o) { arrPre.push('\t' + o.line); if (o.inElse) { arrPre.push('\tELSE'); } }); }
					if (!blnHdr_a && arrOut === arrPre) { arrPre.push('\tENDMODULE'); }
					emitFile(p, true, null);
					if (!blnHdr_a && arrOut === arrPre) { arrPre.push('\tMODULE ' + strMod); }
					if (blnWrap) { arrIf.forEach(function() { arrPre.push('\tENDIF'); }); }
				}
			}
			else
			{
				// a piece of this file (a table): in place, in this module
				put('; ---- (included) ' + m[1], '');
				var objIn = emitFile(p, false, { out: arrOut, sec: strSecNow, mod: strMod, nocfg: blnNoCfg });
			}
			continue;
		}
		if (/^ELIF\b/i.test(t)) { t = t.replace(/^ELIF/i, 'ELSEIF'); c = '\t' + t; }
		// the conditionals: written, then noted (a part opened later opens them again)
		if (/^(IF|IFDEF|IFNDEF|ELSEIF|ELSE|ENDIF)\b/i.test(t))
		{
			if (strLabel) { put(strLabel, ''); }
			// (IFDEF / IFNDEF of a symbol: sjasmplus's look at DEFINEs only - the configuration's
			// names are all defined here)
			if (blnNoCfg && /^(IF|IFDEF|IFNDEF|ELSEIF)\b/i.test(t) && /\bCONFIG_\w+/.test(t))
			{
				// (this file hasn't the configuration: the name is defined nowhere in it)
				a[1] = '; (' + t + ': no osconfig.asm in this file - false, as z80asm has it)';
				if (/^IFDEF\b/i.test(t)) { t = 'IF 0'; }
				else if (/^IFNDEF\b/i.test(t)) { t = 'IF 1'; }
				else { t = t.replace(/\bCONFIG_\w+/g, '0'); }
			}
						if ((m = t.match(/^(IFDEF|IFNDEF)\s+(\w+)/i)) && objCfg[m[2]]) { t = 'IF ' + (m[1].toUpperCase() === 'IFDEF' ? '1' : '0') + '\t; ' + t; }
			put('\t' + expr(t), a[1]);
			if (/^(IF|IFDEF|IFNDEF)\b/i.test(t)) { arrIf.push({ line: expr(t), inElse: false }); }
			else if (/^ELSEIF\b/i.test(t) && arrIf.length) { arrIf[arrIf.length - 1].line += '\n\t' + expr(t); }
			else if (/^ELSE\b/i.test(t) && arrIf.length) { arrIf[arrIf.length - 1].inElse = true; }
			else if (/^ENDIF\b/i.test(t)) { arrIf.pop(); }
			continue;
		}
		// DEFGROUP { A = 1, B, C }: a counter (it may have IFs inside)
		if (/^DEFGROUP\b/i.test(t))
		{
			var strG = t.replace(/^DEFGROUP/i, ''), blnEnd = false;
			put('__dg = 0', '');
			for (;;)
			{
				if (strG.indexOf('}') >= 0) { blnEnd = true; }
				if (/^\s*(IF|IFDEF|IFNDEF|ELSE|ENDIF)\b/i.test(strG)) { put('\t' + strG.trim(), ''); }
				else
				{
					strG.replace(/[{}]/g, ' ').split(',').forEach(function(x)
					{
						var mm = x.trim().match(/^(\w+)\s*(?:=\s*(.*))?$/);
						if (!mm) { return; }
						if (mm[2] !== undefined) { put('__dg = ' + mm[2].trim(), ''); }
						put(mm[1] + ' EQU __dg', '');
						put('__dg = __dg + 1', '');
					});
				}
				if (blnEnd) { break; }
				i++;
				strG = splitComment(arrL[i])[0];
			}
			continue;
		}
		// DEFVARS base { name DS.B n ... }
		if ((m = t.match(/^DEFVARS\s+([^{]*)\{?\s*$/i)))
		{
			var strAt = '(' + m[1].trim() + ')';
			for (i++; i < arrL.length; i++)
			{
				var x = splitComment(arrL[i]), mm;
				if (x[0].indexOf('}') >= 0) { break; }
				mm = x[0].trim().match(/^(\w+)(?:\s+DS\.([BWPQ])\s+(.*))?$/i);
				if (!mm) { if (x[1]) { put('', x[1]); } continue; }
				put(mm[1] + ' EQU ' + strAt, x[1]);
				if (mm[2]) { strAt = mm[1] + ' + (' + mm[3].trim() + ')' + ({ B: '', W: ' * 2', P: ' * 3', Q: ' * 4' })[mm[2].toUpperCase()]; }
				else { strAt = mm[1]; }
			}
			continue;
		}
		// REPTI v, a, b, c ... ENDR: written out
		if ((m = t.match(/^REPTI\s+(\w+)\s*,\s*(.*)$/i)))
		{
			var arrBody = [], intD = 1;
			for (i++; i < arrL.length; i++)
			{
				var y = splitComment(arrL[i])[0].trim();
				if (/^(REPT|REPTI|REPTC)\b/i.test(y)) { intD++; }
				if (/^ENDR\b/i.test(y)) { intD--; if (intD === 0) { break; } }
				arrBody.push(arrL[i]);
			}
			var strV = m[1];
			var arrExp = [];
			splitArgs(m[2]).forEach(function(strVal_a)
			{
				arrBody.forEach(function(b)
				{
					arrExp.push(b.replace(new RegExp('##' + strV + '\\b', 'g'), strVal_a).replace(new RegExp('\\b' + strV + '\\b', 'g'), strVal_a));
				});
			});
			arrL.splice.apply(arrL, [i + 1, 0].concat(arrExp));
			continue;
		}
		t = stmt(c, blnHdr_a ? null : objPub);
		if (t === null) { if (strLabel) { put(strLabel, a[1]); } continue; }
		if (t.charAt(0) === '\x01') { put(t.slice(1), a[1]); if (strLabel) { put(strLabel, ''); } continue; }
		if (t.charAt(0) === '\x03') { if (strLabel) { put(strLabel, ''); } put(t.slice(1), a[1]); continue; }
		if (strLabel) { put(strLabel, t === '' ? a[1] : ''); if (t === '') { continue; } }
		put(t === '' ? '' : '\t' + t, a[1]);
	}
	if (objState_a) { return { out: arrOut, sec: strSecNow }; }
	close();
	return null;
}

arrFiles.forEach(function(f) { emitFile(f, false, null); });

// ---- the linker script: the sections' order and where they start
var arrOrder = [];		// { name, org }
if (objArg.linker)
{
	fs.readFileSync(inSrc(objArg.linker), 'utf8').split(/\r?\n/).forEach(function(l)
	{
		var c = splitComment(l)[0].trim(), m;
		if ((m = c.match(/^SECTION\s+(\w+)/i))) { arrOrder.push({ name: m[1], org: null }); }
		else if ((m = c.match(/^ORG\s+(.*)$/i)) && arrOrder.length) { arrOrder[arrOrder.length - 1].org = m[1]; }
	});
	arrSecSeen.forEach(function(s) { if (!arrOrder.some(function(o) { return o.name === s; })) { die('section ' + s + ' is not in the linker script'); } });
}
else
{
	arrOrder = arrSecSeen.map(function(s, i) { return { name: s, org: (objSecOrg[s] !== undefined) ? objSecOrg[s] : (i === 0) ? (objArg.org || '0x4000') : null }; });
}

var arrAll = [];
arrAll.push('; ' + NAME + '.asm - made by NTC\'s tools/zealos/zos2sj.js from Zeal 8-bit OS\'s source (Apache-2.0,');
arrAll.push('; Zeal 8-bit Computer): one file for sjasmplus. Do not edit - change the source and make it again.');
arrAll.push('\tOPT --syntax=a');
arrAll.push('; ---- the configuration (' + (objArg.config || 'none') + ')');
Object.keys(objSeenCfg).forEach(function(k) { if (!objCfg[k]) { objCfg[k] = { num: '0' }; } });
Object.keys(objCfg).sort().forEach(function(k)
{
	if (objCfg[k].str !== undefined) { arrAll.push('\tMACRO ' + k); arrAll.push('\tDB "' + objCfg[k].str + '"'); arrAll.push('\tENDM'); }
	else { arrAll.push(k + ' EQU ' + objCfg[k].num); }
});
Object.keys(objIfWord).sort().forEach(function(k)
{
	if (!objDefined[k] && !objCfg[k] && !/^(defined|DEFINED)$/.test(k)) { arrAll.push(k + ' EQU 0\t; (used in an IF, defined nowhere)'); }
});
arrAll = arrAll.concat(arrPre);
var blnOut = false, blnRam = false;
arrOrder.forEach(function(o, intI_a)
{
	if (o.org !== null)
	{
		if (intI_a > 0 && blnOut) { arrAll.push('\tOUTEND'); blnOut = false; blnRam = true; }
		arrAll.push('\tORG ' + o.org);
	}
	if (!blnOut && !blnRam) { arrAll.push('\tOUTPUT "' + (objArg.bin || NAME + '.bin') + '"'); blnOut = true; }
	arrAll.push('; ======== section ' + o.name);
	arrAll.push('__' + o.name + '_head:');
	arrAll = arrAll.concat(objSec[o.name] || []);
	arrAll.push('__' + o.name + '_tail:');
	arrAll.push('__' + o.name + '_size EQU __' + o.name + '_tail - __' + o.name + '_head');
});
if (blnOut) { arrAll.push('\tOUTEND'); }
fs.mkdirSync(objArg.out, { recursive: true });
fs.writeFileSync(path.join(objArg.out, NAME + '.asm'), arrAll.join('\n') + '\n');
console.log(NAME + '.asm: ' + arrAll.length + ' lines, ' + arrFiles.length + ' files, ' + Object.keys(objHdrDone).length + ' headers, sections ' + arrOrder.map(function(o) { return o.name; }).join(' '));
