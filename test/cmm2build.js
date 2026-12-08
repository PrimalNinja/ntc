#!/usr/bin/env node
// cmm2build.js - build a Colour Maximite 2 program (.app) from NTC BASIC (the cmm2 platform)
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node cmm2build.js Main.bas [More.cls ...] --out=GAME.app [--name=GAME] [--asm=GAME.s]
//                     [--tools=llvm|gnu] [-- options for cli.js]
//
// Compiles with the NTC compiler (cli.js --platform=cmm2), assembles and links with an ARM
// toolchain and writes the file MMBasic's RUN "GAME.APP" loads (MMBasic 7.00 on): a 64 byte
// header, the image, its relocations - the layout is the firmware's Inc/cmm2img.h.
//
// The toolchain, either of:
//   llvm   clang, ld.lld, llvm-objcopy (clang --target=armv7em-none-eabi)
//   gnu    arm-none-eabi-as, arm-none-eabi-ld, arm-none-eabi-objcopy (the Arm GNU Toolchain)
// --tools picks one; without it llvm is used if clang is there, else gnu. NTC_ARMBIN (the
// environment) can give the folder the tools are in.
//
// The relocations: the image is linked twice, 64K apart. A word that holds an address of the
// image differs by 64K between the two, and nothing else differs: those words' places are the
// relocations (the firmware adds the distance when it loads the image somewhere else, which a
// first generation machine does). The library keeps to that: no address is built by movw / movt.
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process'), zlib = require('zlib');

var BASE = 0xD1800000, STEP = 0x10000;
var arrArgs = process.argv.slice(2);
var arrFiles = [], arrExtra = [];
var strOut = '', strAsm = '', strName = '', strTools = '';
var strBin = process.env.NTC_ARMBIN ? process.env.NTC_ARMBIN.replace(/[\/\\]?$/, path.sep) : '';
var blnRest = false;

arrArgs.forEach(function(str_a)
{
	if (blnRest) { arrExtra.push(str_a); }
	else if (str_a === '--') { blnRest = true; }
	else if (str_a.indexOf('--out=') === 0) { strOut = str_a.slice(6); }
	else if (str_a.indexOf('--asm=') === 0) { strAsm = str_a.slice(6); }
	else if (str_a.indexOf('--name=') === 0) { strName = str_a.slice(7); }
	else if (str_a.indexOf('--tools=') === 0) { strTools = str_a.slice(8); }
	else if (str_a.indexOf('--') === 0) { arrExtra.push(str_a); }
	else { arrFiles.push(str_a); }
});
if (arrFiles.length === 0)
{
	console.log('cmm2build.js Main.bas [More.cls ...] --out=GAME.app [--name=GAME] [--asm=GAME.s] [--tools=llvm|gnu]');
	process.exit(1);
}
function die(str_a) { process.stderr.write('ERR ' + str_a + '\n'); process.exit(1); }
function run(strExe_a, arr_a)
{
	var objR = cp.spawnSync(strBin + strExe_a, arr_a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	if (objR.error || (objR.status !== 0))
	{
		process.stderr.write((objR.error ? String(objR.error) + '\n' : '') + (objR.stdout || '') + (objR.stderr || ''));
		die(strExe_a + ' failed');
	}
}
function has(strExe_a) { var objR = cp.spawnSync(strBin + strExe_a, ['--version'], { encoding: 'utf8' }); return !objR.error && (objR.status === 0); }

strOut = strOut || arrFiles[0].replace(/\.[^.\/\\]*$/, '') + '.app';
var strStem = strOut.replace(/\.[^.\/\\]*$/, '');
strAsm = strAsm || strStem + '.s';
strName = (strName || path.basename(strStem)).toUpperCase().slice(0, 15);
if (strTools === '') { strTools = has('clang') ? 'llvm' : 'gnu'; }
if ((strTools !== 'llvm') && (strTools !== 'gnu')) { die('--tools=llvm or --tools=gnu'); }

var objR = cp.spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), '--platform=cmm2'].concat(arrExtra, arrFiles), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (objR.stderr) { process.stderr.write(objR.stderr); }
if ((objR.status !== 0) || /^ERR/m.test(objR.stderr || ''))
{
	process.exit(1);
}
fs.writeFileSync(strAsm, objR.stdout);

// assemble once, link at the base and 64K on
var strObj = strStem + '.o';
if (strTools === 'llvm') { run('clang', ['--target=armv7em-none-eabi', '-mcpu=cortex-m7', '-c', strAsm, '-o', strObj]); }
else { run('arm-none-eabi-as', ['-mcpu=cortex-m7', '-mthumb', strAsm, '-o', strObj]); }
function link(int_a)
{
	var strElf = strStem + '.elf', strImg = strStem + '.img';
	run((strTools === 'llvm') ? 'ld.lld' : 'arm-none-eabi-ld', ['-Ttext=0x' + int_a.toString(16), '-e', 'ntc_cm_image', strObj, '-o', strElf]);
	run((strTools === 'llvm') ? 'llvm-objcopy' : 'arm-none-eabi-objcopy', ['-O', 'binary', '-j', '.text', strElf, strImg]);
	var buf = fs.readFileSync(strImg);
	fs.unlinkSync(strImg);
	return buf;
}
var bufB = link(BASE + STEP), bufA = link(BASE);
fs.unlinkSync(strObj);
if (bufA.length !== bufB.length) { die('the two links differ in length'); }
if (bufA.slice(4, 8).toString('latin1') !== 'NTC2') { die('the image does not start with the cmm2 platform\'s header'); }
var intRam = bufA.readUInt32LE(8), intEnd = bufA.readUInt32LE(12), intApi = bufA.readUInt32LE(16);
if (intEnd !== bufA.length) { die('the image is ' + bufA.length + ' bytes but the program ends at ' + intEnd); }

// the relocations: the words 64K apart in the two links
var arrRel = [], intI = 0;
while (intI < bufA.length)
{
	if (bufA[intI] === bufB[intI]) { intI++; continue; }
	// the first byte that differs is the third of the word (a 64K step)
	if ((intI < 2) || (intI + 2 > bufA.length) || (((bufB.readUInt32LE(intI - 2) - bufA.readUInt32LE(intI - 2)) >>> 0) !== STEP))
	{
		die('the image has something other than a whole address at ' + intI + ' (a movw / movt of an address?)');
	}
	arrRel.push(intI - 2);
	intI += 2;
}
var bufRel = Buffer.alloc(arrRel.length * 4);
arrRel.forEach(function(int_a, i_a) { bufRel.writeUInt32LE(int_a, i_a * 4); });

// the variables' 64K: what of it is past the file is zeroed by the loader (the arrays)
var intBss = Math.max(0, intRam + 0x10000 - bufA.length);
intBss = (intBss + 7) & ~7;
var bufHdr = Buffer.alloc(64, 0);
bufHdr.write('CMM2IMG', 0, 'latin1');
bufHdr.writeUInt16LE(1, 8);					// the header's version
bufHdr.writeUInt16LE(intApi, 10);			// the services' version it needs
bufHdr.writeUInt8(1, 12);					// an application
bufHdr.writeUInt8(0, 13);					// flags: a G1 or a G2
bufHdr.writeUInt32LE(BASE, 16);
bufHdr.writeUInt32LE(bufA.length, 20);
bufHdr.writeUInt32LE(intBss, 24);
bufHdr.writeUInt32LE(1, 28);				// the entry: the image's first byte (Thumb)
bufHdr.writeUInt32LE(0, 32);				// the stack: the loader's 64 KB
bufHdr.writeUInt32LE(0, 36);				// no heap asked for
bufHdr.writeUInt32LE(arrRel.length, 40);
bufHdr.writeUInt32LE(zlib.crc32 ? zlib.crc32(Buffer.concat([bufA, bufRel])) : crc32(Buffer.concat([bufA, bufRel])), 44);
bufHdr.write(strName, 48, 'latin1');
fs.writeFileSync(strOut, Buffer.concat([bufHdr, bufA, bufRel]));
console.log(strOut + ': ' + bufA.length + ' bytes of program, ' + intBss + ' zeroed after it, ' + arrRel.length + ' relocations (' + strTools + ')');

function crc32(buf_a)
{
	// zlib's CRC-32 (a node without zlib.crc32)
	var intC = 0xFFFFFFFF, intK = 0, intJ = 0, intT = 0;
	for (intK = 0; intK < buf_a.length; intK++)
	{
		intT = (intC ^ buf_a[intK]) & 0xFF;
		for (intJ = 0; intJ < 8; intJ++) { intT = (intT & 1) ? ((intT >>> 1) ^ 0xEDB88320) : (intT >>> 1); }
		intC = (intC >>> 8) ^ intT;
	}
	return (intC ^ 0xFFFFFFFF) >>> 0;
}
