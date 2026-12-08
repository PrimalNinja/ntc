// zealbuild.js - an NTC BASIC program to a Zeal 8-bit Computer ROM image
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node zealbuild.js Main.bas [More.cls ...] --out=GAME.ROM
//
// Compiles for the zeal platform (cli.js) and assembles with sjasmplus. What sjasmplus
// writes is the ROM's image as it is: 256 bytes that copy the image to RAM and start it
// (the platform's ;@head), then the program from #0100. Flash it into the machine's ROM
// (256K: the image must fit, and the program itself in 64K), or run it in the emulator:
//   zeal-native --rom GAME.ROM          zeal-headless --console --rom GAME.ROM
// GAME.sym (the labels) is written beside it, for the emulator's debugger and zealrun.js.
// --platform=zealos: a Zeal 8-bit OS program instead (--out=GAME.BIN: the file as the OS loads it at
// #4000 - copy it to a disk of the machine's and type its name at the OS's prompt).
// Options this does not know (--turbo ...) go on to cli.js.
// sjasmplus: on the PATH, or SJASMPLUS / NTC_SJASM give its path.
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process');

var arrArgs = process.argv.slice(2);
var arrFiles = [], arrExtra = [];
var strOut = '', strAsm = '', strPlat = 'zeal';
var strSjasm = process.env.SJASMPLUS || process.env.NTC_SJASM || 'sjasmplus';

function die(str_a)
{
	process.stderr.write('ERR ' + str_a + '\n');
	process.exit(1);
}

arrArgs.forEach(function(str_a)
{
	if (str_a.indexOf('--out=') === 0) { strOut = str_a.slice(6); }
	else if (str_a.indexOf('--asm=') === 0) { strAsm = str_a.slice(6); }
	else if (str_a.indexOf('--sjasmplus=') === 0) { strSjasm = str_a.slice(12); }
	else if (str_a.indexOf('--platform=') === 0) { strPlat = str_a.slice(11); }
	else if (str_a.indexOf('--') === 0) { arrExtra.push(str_a); }
	else { arrFiles.push(str_a); }
});
if (arrFiles.length === 0)
{
	console.log('zealbuild.js Main.bas [More.cls ...] --out=GAME.ROM');
	process.exit(1);
}
strOut = strOut || arrFiles[0].replace(/\.[^.\/\\]*$/, '') + '.rom';
var strStem = strOut.replace(/\.[^.\/\\]*$/, '');
strAsm = strAsm || strStem + '.asm';
var strSym = strStem + '.sym';

var objR = cp.spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), '--platform=' + strPlat].concat(arrExtra, arrFiles), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (objR.stderr) { process.stderr.write(objR.stderr); }
if ((objR.status !== 0) || /^ERR/m.test(objR.stderr || ''))
{
	process.exit(1);
}
fs.writeFileSync(strAsm, objR.stdout);

// sjasmplus runs in the .asm's folder (files it writes itself land there)
var arrCmd = ['--nologo', '--msg=err', '--raw=' + path.basename(strOut), '--sym=' + path.basename(strSym), path.basename(strAsm)];
objR = cp.spawnSync(strSjasm, arrCmd, { encoding: 'utf8', cwd: path.dirname(path.resolve(strAsm)) });
if (objR.error || (objR.status !== 0) || /error:/.test((objR.stdout || '') + (objR.stderr || '')))
{
	process.stderr.write((objR.error ? String(objR.error) + '\n' : '') + (objR.stdout || '') + (objR.stderr || ''));
	process.exit(1);
}
var bufRom = fs.readFileSync(strOut);
// a Zeal 8-bit OS program with pages (Option Page): sjasmplus's --raw file has the pages' bytes after the
// program (they are in their own files, NAME.001 ...): the program ends at ntc_end (20261208-2)
if (strPlat === 'zealos')
{
	var arrEnd = fs.readFileSync(strSym, 'utf8').match(/^ntc_end: EQU 0x([0-9A-Fa-f]+)/m);
	if (arrEnd && (parseInt(arrEnd[1], 16) - 0x4000 > 0) && (parseInt(arrEnd[1], 16) - 0x4000 < bufRom.length))
	{
		bufRom = bufRom.slice(0, parseInt(arrEnd[1], 16) - 0x4000);
		fs.writeFileSync(strOut, bufRom);
	}
}
if ((bufRom[0] !== 0xF3) && !((strPlat === 'zealos') && (bufRom[0] === 0xC3))) { die('the image does not start with the ROM\'s start code'); }
if (bufRom.length > 0x10000) { die('the image is ' + bufRom.length + ' bytes: the program must fit the Z80\'s 64K'); }
console.log(path.basename(strOut) + ': ' + bufRom.length + ' bytes (the start code, then the program from #0100 to #' + (bufRom.length - 1).toString(16).toUpperCase() + ')');
