// zealrun.js - runs a Zeal 8-bit Computer ROM image (or an NTC BASIC program, built first) in
// the Zeal Native Emulator's headless build and prints the text on its screen
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
//   node zealrun.js prog.bas|GAME.ROM ['typed'] [More.cls ...] [--t=N] [--wait=N] [--gap=N] [--keep] [--ppm=FILE]
//
// The emulator: NTC_ZEAL is its folder (Zeal-NativeEmulator, built with
//   meson setup build-headless -Dfrontend=headless ; meson compile -C build-headless)
// or NTC_ZEALEMU is the zeal-headless program itself and NTC_ZEALFONT its hw/zvb/default_font.c.
//
// How it works: the image is run until the program ends (the platform's ntc_ex_stop, found in
// the .sym beside the image: a breakpoint) or for --t million T-states (default 400: 40
// seconds of the machine's time). 'typed' is typed on the PS/2 keyboard a key at a time once
// the program has run for --wait million T-states (default 3); in it {ENTER}, {ESC}, {UP},
// {LEFT} ... name a key (the emulator's key names), {+SHIFT} {-SHIFT} hold and let go one,
// {n} waits n million T-states, and a line feed is ENTER. Then the emulator's picture
// (its screenshot) is read back as text: each 8 x 12 cell matched against the video board's
// font. Trailing spaces and the blank rows at the end are left off.
// --gap=N: N thousand T-states after each key typed (default 200: 50 keys a second; 1000 is a
// person's 10).
// --hostfs=DIR: the folder the emulator gives the machine as its host drive (Zeal 8-bit OS: H:).
// --keep: the built files stay (else a .bas's are made in the system's temp folder and removed).
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');

var arrArgs = process.argv.slice(2);
var arrFiles = [], arrExtra = [];
var strTyped = null, strPpm = '';
var intT = 400, intWait = 3, intGap = 200, blnKeep = false, strHost = '';

function die(str_a)
{
	process.stderr.write('ERR ' + str_a + '\n');
	process.exit(1);
}

arrArgs.forEach(function(str_a, int_a)
{
	if (str_a.indexOf('--t=') === 0) { intT = parseInt(str_a.slice(4), 10); }
	else if (str_a.indexOf('--wait=') === 0) { intWait = parseInt(str_a.slice(7), 10); }
	else if (str_a.indexOf('--gap=') === 0) { intGap = parseInt(str_a.slice(6), 10) || 200; }
	else if (str_a.indexOf('--ppm=') === 0) { strPpm = str_a.slice(6); }
	else if (str_a.indexOf('--hostfs=') === 0) { strHost = path.resolve(str_a.slice(9)); }
	else if (str_a === '--keep') { blnKeep = true; }
	else if (str_a.indexOf('--') === 0) { arrExtra.push(str_a); }
	else if ((int_a > 0) && (strTyped === null) && !/\.(bas|cls|rom)$/i.test(str_a)) { strTyped = str_a; }
	else { arrFiles.push(str_a); }
});
if (arrFiles.length === 0)
{
	console.log('zealrun.js prog.bas|GAME.ROM [\'typed\'] [More.cls ...] [--t=N] [--wait=N] [--gap=N] [--keep] [--ppm=FILE]');
	process.exit(1);
}
var strEmuDir = process.env.NTC_ZEAL || '';
var strEmu = process.env.NTC_ZEALEMU || (strEmuDir ? path.join(strEmuDir, 'build-headless', 'zeal-headless') : '');
var strFontFile = process.env.NTC_ZEALFONT || (strEmuDir ? path.join(strEmuDir, 'hw', 'zvb', 'default_font.c') : '');
if (!strEmu || !fs.existsSync(strEmu)) { die('the emulator: set NTC_ZEAL to the Zeal-NativeEmulator folder (its build-headless/zeal-headless), or NTC_ZEALEMU to the program'); }
if (!strFontFile || !fs.existsSync(strFontFile)) { die('the video board\'s font: NTC_ZEALFONT (the emulator\'s hw/zvb/default_font.c)'); }

// the font: 256 characters of 12 rows, a byte a row (the numbers in default_font.c's table)
function readFont(strFile_a)
{
	var strText = fs.readFileSync(strFile_a, 'latin1');
	var intAt = strText.indexOf('default_font[');
	var arrNum = strText.slice(strText.indexOf('{', intAt)).match(/0x[0-9a-fA-F]{2}/g) || [];
	if (arrNum.length < 256 * 12) { die('the font file has ' + arrNum.length + ' bytes, not 3072'); }
	return arrNum.slice(0, 256 * 12).map(function(str_a) { return parseInt(str_a, 16); });
}

// the work folder and the image
var strWork = fs.mkdtempSync(path.join(os.tmpdir(), 'zealrun-'));
var strRom = '', strSymFile = '';
if (/\.rom$/i.test(arrFiles[0]))
{
	strRom = path.resolve(arrFiles[0]);
	strSymFile = strRom.replace(/\.[^.]*$/, '') + '.sym';
}
else
{
	var strOutDir = blnKeep ? path.dirname(path.resolve(arrFiles[0])) : strWork;
	strRom = path.join(strOutDir, path.basename(arrFiles[0]).replace(/\.[^.]*$/, '') + '.rom');
	var objB = cp.spawnSync(process.execPath, [path.join(__dirname, 'zealbuild.js'), '--out=' + strRom].concat(arrExtra, arrFiles), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	if (objB.status !== 0)
	{
		process.stderr.write((objB.stdout || '') + (objB.stderr || ''));
		process.exit(1);
	}
	if (objB.stderr) { process.stderr.write(objB.stderr); }
	strSymFile = strRom.replace(/\.[^.]*$/, '') + '.sym';
}

// where the program stops (End): ntc_ex_stop in the .sym
var intStop = -1;
if (fs.existsSync(strSymFile))
{
	var arrM = fs.readFileSync(strSymFile, 'latin1').match(/^ntc_ex_stop:\s+EQU\s+0x([0-9A-Fa-f]+)/m);
	if (arrM) { intStop = parseInt(arrM[1], 16); }
}

// the commands: run, the keys, run on, the picture
var arrCmd = [];
var MIL = 1000000;
if (intStop >= 0) { arrCmd.push('bp 0x' + intStop.toString(16)); }
function typed(str_a)
{
	var objNames = { ' ': 'SPACE', '\n': 'ENTER', '-': 'MINUS', '=': 'EQUAL', ',': 'COMMA', '.': 'PERIOD', '/': 'SLASH', ';': 'SEMICOLON', "'": 'APOSTROPHE', '`': 'GRAVE', '[': 'LEFT_BRACKET', ']': 'RIGHT_BRACKET', '\\': 'BACKSLASH' };
	var objShift = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': '-', '+': '=', '<': ',', '>': '.', '?': '/', ':': ';', '"': "'", '~': '`', '{': '[', '}': ']', '|': '\\' };
	var intI = 0, strC, arrB, strKey, blnShift;

	function tap(strKey_a, blnShift_a)
	{
		if (blnShift_a) { arrCmd.push('press SHIFT'); arrCmd.push('run 100000'); }
		arrCmd.push('tap ' + strKey_a);
		arrCmd.push('run ' + (intGap * 1000));
		if (blnShift_a) { arrCmd.push('release SHIFT'); arrCmd.push('run 150000'); }
	}
	while (intI < str_a.length)
	{
		strC = str_a.charAt(intI);
		if (strC === '{')
		{
			arrB = str_a.slice(intI).match(/^\{([^}]*)\}/);
			if (!arrB) { die('typed text: { without }'); }
			intI += arrB[0].length;
			if (/^\d+$/.test(arrB[1])) { arrCmd.push('run ' + (parseInt(arrB[1], 10) * MIL)); }
			else if (arrB[1].charAt(0) === '+') { arrCmd.push('press ' + arrB[1].slice(1)); arrCmd.push('run 100000'); }
			else if (arrB[1].charAt(0) === '-') { arrCmd.push('release ' + arrB[1].slice(1)); arrCmd.push('run 150000'); }
			else { tap(arrB[1], false); }
			continue;
		}
		intI++;
		blnShift = false;
		if (objShift[strC] !== undefined) { strC = objShift[strC]; blnShift = true; }
		else if (/[A-Z]/.test(strC)) { blnShift = true; }
		strKey = (objNames[strC] !== undefined) ? objNames[strC] : strC.toUpperCase();
		tap(strKey, blnShift);
	}
}
if (strTyped !== null)
{
	arrCmd.push('run ' + (intWait * MIL));
	typed(strTyped);
}
arrCmd.push('run ' + (intT * MIL));
var strShot = strPpm ? path.resolve(strPpm) : path.join(strWork, 'screen.ppm');
arrCmd.push('screenshot ' + strShot);
arrCmd.push('regs');
arrCmd.push('quit');

var objR = cp.spawnSync(strEmu, ['--console', '--rom', strRom, '--hostfs', strHost || strWork], { encoding: 'utf8', input: arrCmd.join('\n') + '\n', cwd: strWork, maxBuffer: 64 * 1024 * 1024, timeout: 600000,
	env: Object.assign({}, process.env, { HOME: strWork, ZEAL_NATIVE_ROM: '', ZEAL_NATIVE_EEPROM: '', ZEAL_NATIVE_TF: '' }) });
if (objR.error) { die('the emulator: ' + String(objR.error)); }
if (!fs.existsSync(strShot)) { die('the emulator wrote no picture:\n' + (objR.stdout || '') + (objR.stderr || '')); }

// the picture: a P6 file, 640 x 480 (80 x 40 cells of 8 x 12) or 320 x 240 (40 x 20)
var bufP = fs.readFileSync(strShot);
var arrH = bufP.slice(0, 32).toString('latin1').match(/^P6\n(\d+) (\d+)\n255\n/);
if (!arrH) { die('the picture is not a P6 file'); }
var intW = parseInt(arrH[1], 10), intH = parseInt(arrH[2], 10), intOff = arrH[0].length;
var arrFont = readFont(strFontFile);
var objGlyph = {};
(function()
{
	var intC, intR, strK;
	for (intC = 255; intC >= 0; intC--)		// (the lowest code wins: 32 for a blank cell, not 0 or 255)
	{
		strK = '';
		for (intR = 0; intR < 12; intR++) { strK += ('0' + arrFont[intC * 12 + intR].toString(16)).slice(-2); }
		objGlyph[strK] = intC;
	}
	objGlyph['000000000000000000000000'] = 32;
}());
function cell(intX_a, intY_a)
{
	var intR, intB, intP, intBits, strK = '', strN = '', intBg, intPix;
	var intP0 = intOff + (intY_a * 12 * intW + intX_a * 8) * 3;

	// the paper: the colour of the cell's top left pixel unless that makes no character; then the other way
	intBg = (bufP[intP0] << 16) | (bufP[intP0 + 1] << 8) | bufP[intP0 + 2];
	for (intR = 0; intR < 12; intR++)
	{
		intBits = 0;
		for (intB = 0; intB < 8; intB++)
		{
			intP = intOff + ((intY_a * 12 + intR) * intW + intX_a * 8 + intB) * 3;
			intPix = (bufP[intP] << 16) | (bufP[intP + 1] << 8) | bufP[intP + 2];
			intBits = (intBits << 1) | ((intPix !== intBg) ? 1 : 0);
		}
		strK += ('0' + intBits.toString(16)).slice(-2);
		strN += ('0' + (intBits ^ 255).toString(16)).slice(-2);
	}
	if (objGlyph[strK] !== undefined) { return objGlyph[strK]; }
	if (objGlyph[strN] !== undefined) { return objGlyph[strN]; }
	return 63;		// "?"
}
var arrRows = [];
var intCols = Math.floor(intW / 8), intRows = Math.floor(intH / 12);
var intX, intY, strRow, intCh;
for (intY = 0; intY < intRows; intY++)
{
	strRow = '';
	for (intX = 0; intX < intCols; intX++)
	{
		intCh = cell(intX, intY);
		strRow += ((intCh >= 32) && (intCh < 127)) ? String.fromCharCode(intCh) : ((intCh === 0) || (intCh === 255) ? ' ' : '?');
	}
	arrRows.push(strRow.replace(/\s+$/, ''));
}
while ((arrRows.length > 0) && (arrRows[arrRows.length - 1] === '')) { arrRows.pop(); }
console.log(arrRows.join('\n'));
if ((intStop >= 0) && !/Paused @|[Bb]reakpoint/.test(objR.stdout || ''))
{
	process.stderr.write('(the program had not ended after ' + intT + ' million T-states)\n');
}
if (!blnKeep)
{
	fs.readdirSync(strWork).forEach(function(str_a) { try { fs.unlinkSync(path.join(strWork, str_a)); } catch (e) { } });
	try { fs.rmdirSync(strWork); } catch (e) { }
}
