// check.js - the drop check: run before a zip of the repo is handed over.
//   node tools/dropcheck/check.js --since=TIME [--built=build,cards] [--allow=FILE] OLD.zip [OLD2.zip ...]
// 1. Every file in an earlier zip (OLD.zip ...) must be in this tree: a file that has gone is listed.
//    A zip's top folder is dropped when all its files are in one, so the names compare whatever
//    the folder was called (or with none).
// 2. Every file under the built folders (--built, default build,cards) must have been written at or
//    after TIME (--since: when this drop's build started, e.g. 2026-12-08T19:30:00+11:00): an older
//    one was not made by this build and is listed.
// --allow=FILE: names (one a line, # comments) that are known and reported apart: gone on purpose,
// or built files no builder makes. Exit status 1 when anything is listed outside the allow file.
// © 2026 Cyborg Unicorn Pty Ltd - MIT License
'use strict';
var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..', '..');
var objArg = { built: 'build,cards' };
var arrZips = [];

process.argv.slice(2).forEach(function(str_a)
{
	var arrM = /^--(\w+)=(.*)$/.exec(str_a);
	if (arrM) { objArg[arrM[1]] = arrM[2]; } else { arrZips.push(str_a); }
});

// zipNames - the file names in a zip (its central directory; zip64 too), top folder dropped
function zipNames(strZip_a)
{
	var intFd = fs.openSync(strZip_a, 'r');
	var intSize = fs.fstatSync(intFd).size;
	var intTail = Math.min(intSize, 70000);
	var bufTail = Buffer.alloc(intTail);
	var arrNames = [];
	var intAt, intCount, intDirSize, intDirAt, bufDir, intP, intN, intL;

	fs.readSync(intFd, bufTail, 0, intTail, intSize - intTail);
	for (intAt = intTail - 22; intAt >= 0 && bufTail.readUInt32LE(intAt) !== 0x06054b50; intAt--) { }
	if (intAt < 0) { throw new Error(strZip_a + ': not a zip'); }
	intCount = bufTail.readUInt16LE(intAt + 10); intDirSize = bufTail.readUInt32LE(intAt + 12); intDirAt = bufTail.readUInt32LE(intAt + 16);
	if (intAt >= 20 && bufTail.readUInt32LE(intAt - 20) === 0x07064b50)
	{
		var buf64 = Buffer.alloc(56);

		fs.readSync(intFd, buf64, 0, 56, Number(bufTail.readBigUInt64LE(intAt - 20 + 8)));
		intCount = Number(buf64.readBigUInt64LE(32)); intDirSize = Number(buf64.readBigUInt64LE(40)); intDirAt = Number(buf64.readBigUInt64LE(48));
	}
	bufDir = Buffer.alloc(intDirSize);
	fs.readSync(intFd, bufDir, 0, intDirSize, intDirAt);
	fs.closeSync(intFd);
	for (intP = 0, intN = 0; intN < intCount; intN++)
	{
		intL = bufDir.readUInt16LE(intP + 28);
		var strName = bufDir.toString('utf8', intP + 46, intP + 46 + intL);

		if (!/\/$/.test(strName)) { arrNames.push(strName); }
		intP += 46 + intL + bufDir.readUInt16LE(intP + 30) + bufDir.readUInt16LE(intP + 32);
	}
	// the top folder dropped when every file is in the one folder (a zip made in the folder itself has none)
	var strTop = arrNames.length ? arrNames[0].split('/')[0] + '/' : '';

	if (strTop && arrNames.every(function(strN_a) { return strN_a.indexOf(strTop) === 0; })) { arrNames = arrNames.map(function(strN_a) { return strN_a.substr(strTop.length); }); }
	return arrNames;
}

function walk(strDir_a, arrOut_a)
{
	fs.readdirSync(strDir_a, { withFileTypes: true }).forEach(function(objE_a)
	{
		var strP = path.join(strDir_a, objE_a.name);

		if (objE_a.isDirectory()) { if (objE_a.name !== '.git' && objE_a.name !== '.svn') { walk(strP, arrOut_a); } }
		else { arrOut_a.push(strP); }
	});
	return arrOut_a;
}

var objAllow = {};
if (objArg.allow)
{
	fs.readFileSync(objArg.allow, 'utf8').split(/\r?\n/).forEach(function(str_a) { var s = str_a.replace(/#.*$/, '').trim(); if (s) { objAllow[s] = true; } });
}
var intBad = 0;
var objHave = {};
walk(ROOT, []).forEach(function(strP_a) { objHave[path.relative(ROOT, strP_a).split(path.sep).join('/')] = true; });

// 1. gone since an earlier zip
var objGone = {};
arrZips.forEach(function(strZip_a)
{
	zipNames(strZip_a).forEach(function(strN_a) { if (!objHave[strN_a]) { objGone[strN_a] = path.basename(strZip_a); } });
});
Object.keys(objGone).sort().forEach(function(strN_a)
{
	if (objAllow[strN_a]) { console.log('gone (known)  ' + strN_a + '   (last in ' + objGone[strN_a] + ')'); }
	else { console.log('GONE          ' + strN_a + '   (last in ' + objGone[strN_a] + ')'); intBad++; }
});

// 2. built files older than this drop's build
if (objArg.since)
{
	var intSince = Date.parse(objArg.since);

	if (isNaN(intSince)) { throw new Error('--since: not a time: ' + objArg.since); }
	objArg.built.split(',').forEach(function(strB_a)
	{
		var strDir = path.join(ROOT, strB_a);

		if (!fs.existsSync(strDir)) { console.log('GONE          ' + strB_a + '/ (the whole folder)'); intBad++; return; }
		walk(strDir, []).forEach(function(strP_a)
		{
			var strN = path.relative(ROOT, strP_a).split(path.sep).join('/');
			var objS = fs.statSync(strP_a);

			if (objS.mtimeMs < intSince)
			{
				if (objAllow[strN]) { console.log('old (known)   ' + strN + '   ' + objS.mtime.toISOString()); }
				else { console.log('OLD           ' + strN + '   ' + objS.mtime.toISOString()); intBad++; }
			}
		});
	});
}
console.log(intBad === 0 ? 'dropcheck: ok (' + Object.keys(objHave).length + ' files here, ' + arrZips.length + ' earlier zips compared)' : 'dropcheck: ' + intBad + ' to look at - STOP');
process.exit(intBad === 0 ? 0 : 1);
