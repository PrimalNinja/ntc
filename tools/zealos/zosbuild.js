// zosbuild.js - Zeal 8-bit OS built from its source with sjasmplus (no z88dk): the kernel, the
// shell (init.bin), the romdisk and the ROM image the Zeal 8-bit Computer (or its emulator) boots.
//
//   node zosbuild.js --src=ZEAL_OS [--config=configs/zeal8bit/emu.conf] [--out=DIR]
//                    [--add=FILE,...] [--k=K] [--version=TEXT] [--buildtime=TEXT] [--date=TEXT]
//
//   --src      the Zeal-8-bit-OS folder (github.com/Zeal8bit/Zeal-8-bit-OS); left out when this file is in
//              that folder's own tools folder
//   --buildtime the build time shown under the version (default: now, YYYY-MM-DD HH:MM)
//   --version  the version text (default: git's describe of the source, else its version.txt)
//   --config   one of its configurations (default: the emulator's - the host's folder as drive H:)
//   --out      the build folder (default: zosbuild in the current folder). In it afterwards:
//                os.asm, os.bin     the kernel (zos2sj.js's one file, assembled)
//                init.asm, init.bin the shell
//                disk.img           the romdisk: init.bin and the --add files
//                zos.rom            the ROM image: the kernel at 0, the romdisk at the
//                                   configuration's CONFIG_ROMDISK_OFFSET_PAGES * 16K
//   --add      more files for the romdisk (drive A:), as they are
//   --k        the ROM image padded with #FF to K kilobytes (256: the Zeal's ROM). Left out: it ends
//              where the romdisk does, as Zeal 8-bit OS's own os_with_romdisk.img
//   --date     init.bin's date on the romdisk (YYYY-MM-DD HH:MM:SS; default: now)
//
// What CMake does in Zeal OS's own build is done here: the source files a configuration takes
// (kernel/CMakeLists.txt, target/zeal8bit/CMakeLists.txt, romdisk/init/CMakeLists.txt), the
// version text, tools/pack.py's romdisk, tools/concat.py's image. The Zeal 8-bit Computer only
// (CONFIG_TARGET="zeal8bit").
// sjasmplus: the SJASMPLUS environment variable, else "sjasmplus" on the path.
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process');

var objArg = {};
process.argv.slice(2).forEach(function(a) { var m = a.match(/^--(\w+)(?:=(.*))?$/); if (m) { objArg[m[1]] = (m[2] === undefined) ? true : m[2]; } });
function die(s) { process.stderr.write('ERR ' + s + '\n'); process.exit(1); }
if (!objArg.src && fs.existsSync(path.join(__dirname, '..', 'kernel', 'boot.asm'))) { objArg.src = path.join(__dirname, '..'); }   // (in the source's own tools folder)
if (!objArg.src) { console.log('node zosbuild.js --src=ZEAL_OS [--config=configs/zeal8bit/emu.conf] [--out=DIR] [--add=FILE,...] [--k=K] [--version=TEXT] [--buildtime=TEXT] [--date=TEXT]'); process.exit(1); }
var SRC = path.resolve(objArg.src);
var OUT = path.resolve(objArg.out || 'zosbuild');
var CONFIG = objArg.config || 'configs/zeal8bit/emu.conf';
var SJ = process.env.SJASMPLUS || process.env.NTC_SJASM || 'sjasmplus';
var ZOS2SJ = path.join(__dirname, 'zos2sj.js');

// the configuration
var objCfg = {};
var strCfgFile = fs.existsSync(CONFIG) ? path.resolve(CONFIG) : path.join(SRC, CONFIG);
if (!fs.existsSync(strCfgFile)) { die('no ' + CONFIG); }
fs.readFileSync(strCfgFile, 'utf8').split(/\r?\n/).forEach(function(l)
{
	var m = l.match(/^(CONFIG_\w+)=(.*)$/);
	if (m) { objCfg[m[1]] = m[2].replace(/^"(.*)"$/, '$1'); }
});
function on(k) { return objCfg[k] === 'y'; }
if (objCfg.CONFIG_TARGET !== 'zeal8bit') { die('the configuration\'s target is ' + objCfg.CONFIG_TARGET + ': only zeal8bit here'); }

// ---- the kernel's files (kernel/CMakeLists.txt, target/zeal8bit/CMakeLists.txt)
var arrK = ['rst_vectors', 'boot', 'drivers', 'strutils', 'disks', 'vfs', 'time', 'log'];
arrK = arrK.concat(on('CONFIG_KERNEL_TARGET_HAS_MMU') ? ['syscalls', 'loader'] : ['syscalls_nommu', 'loader_nommu']);
arrK.push('fs/rawtable');
if (on('CONFIG_KERNEL_ENABLE_MBR_SUPPORT')) { arrK.push('fs/mbr'); }
if (on('CONFIG_KERNEL_ENABLE_ZEALFS_SUPPORT'))
{
	if (on('CONFIG_KERNEL_ZEALFS_V1')) { arrK.push('fs/zealfs_v1'); }
	else if (on('CONFIG_KERNEL_ZEALFS_V2')) { arrK.push('fs/zealfs_v2'); }
}
if (on('CONFIG_ENABLE_EMULATION_HOSTFS')) { arrK.push('fs/hostfs'); }
var arrT = ['pio', 'i2c', 'interrupt_vect', 'eeprom'];
if (on('CONFIG_KERNEL_TARGET_HAS_MMU')) { arrT.push('mmu'); }
if (on('CONFIG_ENABLE_ROMDISK')) { arrT.push('romdisk'); }
if (on('CONFIG_TARGET_ENABLE_PS2_EXTENSION_BOARD')) { arrT.push('ps2_ext'); }
arrT.push('keyboard');
arrT.push(on('CONFIG_TARGET_KEYBOARD_PS2') ? 'keyboard/ps2' : 'keyboard/parl');
if (on('CONFIG_TARGET_ENABLE_MOUSE'))
{
	arrT.push('mouse');
	if (on('CONFIG_TARGET_MOUSE_PS2')) { arrT.push('mouse/ps2'); }
	if (on('CONFIG_TARGET_MOUSE_SNES')) { arrT.push('mouse/snes'); }
}
if (on('CONFIG_TARGET_STDOUT_UART')) { arrT.unshift('uart'); } else { arrT.push('uart'); }
if (on('CONFIG_TARGET_STDOUT_VIDEO')) { arrT.unshift('video'); } else if (on('CONFIG_TARGET_ENABLE_VIDEO')) { arrT.push('video'); }
if (on('CONFIG_TARGET_ENABLE_COMPACTFLASH')) { arrT.push('compactflash'); }
if (on('CONFIG_TARGET_ENABLE_TFCARD')) { arrT.push('tf'); }
var arrKernel = arrK.map(function(f) { return 'kernel/' + f + '.asm'; }).concat(arrT.map(function(f) { return 'target/zeal8bit/' + f + '.asm'; }));

// ---- the shell's (romdisk/init/CMakeLists.txt)
var arrI = ['init', 'parse', 'opt', 'errors', 'uart', 'date', 'misc', 'cd', 'sleep', 'expr'];
var arrIdef = [];
if (on('CONFIG_INITBIN_ENABLE_COREUTILS')) { arrIdef.push('CONFIG_ENABLE_COREUTILS=1'); }
else { arrI = arrI.concat(['cat', 'mkdir', 'rm', 'cp', 'hexdump', 'echo', 'less', 'xfer', 'ls']); }
var arrInit = arrI.map(function(f) { return 'romdisk/init/' + f + '.asm'; });

function run(strWhat_a, strCmd_a, arrA_a, strCwd_a)
{
	var r = cp.spawnSync(strCmd_a, arrA_a, { cwd: strCwd_a, encoding: 'utf8' });
	if (r.error) { die(strWhat_a + ': ' + String(r.error)); }
	if (r.status !== 0 || /\berror\b/i.test(String(r.stderr))) { die(strWhat_a + ':\n' + String(r.stdout) + String(r.stderr)); }
	return String(r.stdout).trim();
}
fs.mkdirSync(OUT, { recursive: true });

// the version text (cmake/zos_config.cmake: zos_generate_version)
var strVer = objArg.version;
if (!strVer)
{
	var g = cp.spawnSync('git', ['-C', SRC, 'describe', '--tags', '--always'], { encoding: 'utf8' });
	strVer = (g.status === 0 && String(g.stdout).trim()) ? String(g.stdout).trim() :
		(fs.existsSync(path.join(SRC, 'version.txt')) ? fs.readFileSync(path.join(SRC, 'version.txt'), 'utf8').trim() : 'unversioned');   // (no git: the source's version.txt)
}
// (and the build's time, as CMake's: left out with CONFIG_KERNEL_REPRODUCIBLE_BUILD)
var strTime = '';
if (!on('CONFIG_KERNEL_REPRODUCIBLE_BUILD'))
{
	var dt = new Date();
	function two(n) { return (n < 10 ? '0' : '') + n; }
	strTime = 'Build time: ' + ((typeof objArg.buildtime === 'string') ? objArg.buildtime :
		dt.getFullYear() + '-' + two(dt.getMonth() + 1) + '-' + two(dt.getDate()) + ' ' + two(dt.getHours()) + ':' + two(dt.getMinutes())) + '\n';
}
fs.writeFileSync(path.join(OUT, 'version.txt'), 'Zeal 8-bit OS ' + strVer + '\n' + strTime);

// the kernel
console.log(run('zos2sj (the kernel)', process.execPath, [ZOS2SJ, '--src=' + SRC, '--config=' + strCfgFile, '--out=' + OUT, '--name=os',
	'--linker=target/zeal8bit/linker.asm', '--inc=include,target/zeal8bit,target/zeal8bit/include,kernel,target/zeal8bit/keyboard,target/zeal8bit/mouse'].concat(arrKernel), OUT));
run('sjasmplus os.asm', SJ, ['--nologo', '--msg=err', '--sym=os.sym', 'os.asm'], OUT);
var bufOs = fs.readFileSync(path.join(OUT, 'os.bin'));

var intOff = (parseInt(objCfg.CONFIG_ROMDISK_OFFSET_PAGES, 10) || 1) * 16384;
var intK = parseInt(objArg.k, 10) || 0;			// 0: the image ends where the romdisk does, as Zeal 8-bit OS's own
var bufRom = Buffer.alloc(intK ? intK * 1024 : intOff, intK ? 0xFF : 0);
bufRom.fill(0, 0, Math.min(intOff, bufRom.length));	// (0 from the kernel's end to the romdisk)
bufOs.copy(bufRom, 0);
var dtDisk = (typeof objArg.date === 'string') ? new Date(objArg.date.replace(' ', 'T')) : new Date();
if (isNaN(dtDisk.getTime())) { die('--date: YYYY-MM-DD HH:MM:SS'); }
var arrSay = ['os.bin ' + bufOs.length + ' bytes'];
if (on('CONFIG_ENABLE_ROMDISK'))
{
	var arrDisk = [];
	if (bufOs.length > intOff) { die('the kernel (' + bufOs.length + ' bytes) runs into the romdisk at ' + intOff); }
	if (on('CONFIG_ROMDISK_INCLUDE_INIT_BIN'))
	{
		// the shell
		console.log(run('zos2sj (init.bin)', process.execPath, [ZOS2SJ, '--src=' + SRC, '--out=' + OUT, '--name=init',
			'--inc=sdk/z88dk-z80asm,sdk/z88dk-z80asm/include', '--lib=sdk/z88dk-z80asm/src/strutils'].concat(arrIdef.length ? ['--define=' + arrIdef.join(',')] : [], arrInit), OUT));
		run('sjasmplus init.asm', SJ, ['--nologo', '--msg=err', '--sym=init.sym', 'init.asm'], OUT);
		arrDisk.push({ name: 'init.bin', data: fs.readFileSync(path.join(OUT, 'init.bin')), time: dtDisk });
	}
	String(objArg.add || '').split(',').filter(function(f) { return f; }).forEach(function(f)
	{
		arrDisk.push({ name: path.basename(f).slice(0, 16), data: fs.readFileSync(f), time: fs.statSync(f).mtime });
	});
	// the romdisk (tools/pack.py): the count, an entry of 32 bytes each - the name (16), the
	// size, the offset (32 bits each), the date in BCD (century, year, month, day, weekday,
	// hours, minutes, seconds) -, then the files
	var bufDisk = Buffer.alloc(2 + 32 * arrDisk.length);
	var intAt = bufDisk.length;
	function bcd(n) { return (Math.floor(n / 10) << 4) | (n % 10); }
	bufDisk.writeUInt16LE(arrDisk.length, 0);
	arrDisk.forEach(function(f, i)
	{
		var o = 2 + i * 32, t = f.time;
		bufDisk.write(f.name, o, 16, 'latin1');
		bufDisk.writeUInt32LE(f.data.length, o + 16);
		bufDisk.writeUInt32LE(intAt, o + 20);
		[bcd(Math.floor(t.getFullYear() / 100)), bcd(t.getFullYear() % 100), bcd(t.getMonth() + 1), bcd(t.getDate()), bcd(((t.getDay() + 6) % 7) + 1),
			bcd(t.getHours()), bcd(t.getMinutes()), bcd(t.getSeconds())].forEach(function(b, k) { bufDisk[o + 24 + k] = b; });
		intAt += f.data.length;
		arrSay.push(f.name + ' ' + f.data.length);
	});
	bufDisk = Buffer.concat([bufDisk].concat(arrDisk.map(function(f) { return f.data; })));
	fs.writeFileSync(path.join(OUT, 'disk.img'), bufDisk);
	if (!intK) { bufRom = Buffer.concat([bufRom, bufDisk]); }
	else
	{
		if (intOff + bufDisk.length > bufRom.length) { die('the romdisk (' + bufDisk.length + ' bytes) does not fit in ' + intK + 'K'); }
		bufDisk.copy(bufRom, intOff);
	}
}
fs.writeFileSync(path.join(OUT, 'zos.rom'), bufRom);
console.log('zos.rom: ' + bufRom.length + ' bytes - ' + arrSay.join(', ') + ' (' + path.join(OUT, 'zos.rom') + ')');
