// zealosrun.js - an NTC BASIC program built for Zeal 8-bit OS (the zealos platform), run under
// the OS in the Zeal Native Emulator, and what it wrote on the screen read back as text.
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node zealosrun.js prog.bas ['typed'] [More.cls ...] [--t=N] [--wait=N] [--gap=N] [--args=TEXT] [--keep=DIR] [--all]
//
// The OS: NTC_ZEALOS is its ROM image (zos.rom, made by tools/zealos/zosbuild.js from Zeal
// 8-bit OS's source - the emulator's configuration, the host's folder as drive H:). The
// emulator: NTC_ZEAL, as zealrun.js has it.
//
// How it works: the program is built (zealbuild.js --platform=zealos) as T.BIN in a folder
// that is the machine's drive H:, the OS boots, "h:/t.bin" is typed at its prompt, then
// 'typed' (zealrun.js's: {ENTER}, {+SHIFT}, {n} waits n million T-states ...) once the
// program has run for --wait million T-states (default 5), and after --t million more
// (default 100: 10 seconds of the machine's time) the screen is read. Printed: the lines
// after the command, without the OS's prompt that follows the program's end (--all: the
// whole screen). The screen is 40 rows: a program that writes more has scrolled the command
// away - then every line is printed.
// --args=TEXT: typed after the program's name (its command line: System.CommandLine).
// --cd: "cd h:/" typed first - the program's folder the current one (a program with page files:
// Option Page, or data files it loads by a bare name).
// --ppm=FILE: the emulator's picture kept (a PPM file) - a program that draws.
// --keep=DIR: the built files stay in DIR (else a temporary folder, removed).
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');

var arrArgs = process.argv.slice(2);
var arrFiles = [], arrExtra = [];
var strTyped = null, strKeep = '', strArgs = '', strPpm = '';
var intT = 100, intWait = 5, intGap = 600, blnAll = false, blnCd = false;
function die(s) { process.stderr.write('ERR ' + s + '\n'); process.exit(1); }
arrArgs.forEach(function(a, i)
{
	if (a.indexOf('--t=') === 0) { intT = parseInt(a.slice(4), 10); }
	else if (a.indexOf('--wait=') === 0) { intWait = parseInt(a.slice(7), 10); }
	else if (a.indexOf('--gap=') === 0) { intGap = parseInt(a.slice(6), 10); }
	else if (a.indexOf('--keep=') === 0) { strKeep = path.resolve(a.slice(7)); }
	else if (a.indexOf('--args=') === 0) { strArgs = ' ' + a.slice(7); }
	else if (a.indexOf('--ppm=') === 0) { strPpm = a; }
	else if (a === '--all') { blnAll = true; }
	else if (a === '--cd') { blnCd = true; }
	else if (a.indexOf('--') === 0) { arrExtra.push(a); }
	else if ((i > 0) && (strTyped === null) && !/\.(bas|cls)$/i.test(a)) { strTyped = a; }
	else { arrFiles.push(a); }
});
if (arrFiles.length === 0) { console.log('zealosrun.js prog.bas [\'typed\'] [More.cls ...] [--t=N] [--wait=N] [--gap=N] [--keep=DIR] [--all]'); process.exit(1); }
var strRom = process.env.NTC_ZEALOS || '';
if (!strRom || !fs.existsSync(strRom)) { die('NTC_ZEALOS= Zeal 8-bit OS\'s ROM image (zos.rom: node tools/zealos/zosbuild.js --src=Zeal-8-bit-OS)'); }
var strDir = strKeep || fs.mkdtempSync(path.join(os.tmpdir(), 'zealosrun-'));
var strHost = path.join(strDir, 'h');
fs.mkdirSync(strHost, { recursive: true });

var r = cp.spawnSync(process.execPath, [path.join(__dirname, 'zealbuild.js'), '--platform=zealos', '--out=' + path.join(strHost, 't.bin'), '--asm=' + path.join(strHost, 't.asm')].concat(arrExtra, arrFiles), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (r.status !== 0) { process.stderr.write((r.stdout || '') + (r.stderr || '')); process.exit(1); }
// (the .sym sjasmplus wrote beside the .asm is not the OS's: nothing for zealrun.js to stop at)
var strAll = (blnCd ? 'cd h:/{ENTER}{5}' : '') + 'h:/t.bin' + strArgs + '{ENTER}{' + intWait + '}' + (strTyped || '');
r = cp.spawnSync(process.execPath, [path.join(__dirname, 'zealrun.js'), strRom, strAll, '--hostfs=' + strHost, '--wait=15', '--gap=' + intGap, '--t=' + intT].concat(strPpm ? [strPpm] : []), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (r.status !== 0) { process.stderr.write((r.stdout || '') + (r.stderr || '')); process.exit(1); }
var arrL = String(r.stdout).replace(/\s+$/, '').split('\n');
if (!blnAll)
{
	var intCmd = -1;
	arrL.forEach(function(l, i) { if (/^[A-Z]:\/.*>h:\/t\.bin(\s.*)?$/.test(l)) { intCmd = i; } });
	if (intCmd >= 0) { arrL = arrL.slice(intCmd + 1); }
	if (arrL.length && /^[A-Z]:\/.*>\s*_?\s*$/.test(arrL[arrL.length - 1])) { arrL.pop(); }
}
console.log(arrL.join('\n'));
if (!strKeep) { fs.rmSync(strDir, { recursive: true, force: true }); }
