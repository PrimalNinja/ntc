// ntc_compiler.js - VB5/VB6 style BASIC to NTC (Native Threaded Code). ES5.
// Developed by Julian Cassin. 2019-2026.
// (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
//
// Needs ntc_parser.js (ntcParse, IFtoPF) and ntc_lib.js (the library text).
//
// Structure:
//	- ntcParse turns the source files into statement records and the
//	  element table (VBCC concept: prefix dispatch, context flags)
//	- this file walks the records one by one and emits the thread.
//	  Expressions: IFtoPF (shunting yard) to postfix, then a postfix walk
//	  with a value stack, one keyword per operation into tmpN / stmpN.
//	- no parse tree, no recursive descent
//
// Passes: pass 1 (run twice) walks every record to settle the types of
// undeclared variables, collect labels, GOSUB targets, procedure calls and
// the turbo / normal mode at each call. Then GOSUB keyword forms, the
// call graph (no recursion) and the modes each procedure is needed in are
// worked out. Pass 2 emits the main thread and each procedure once per
// mode it is called in.
//
// Usage:
//	var objResult = ntcCompile(strSource, { platform: 'cpc', org: '#4000', library: 'used', turbo: false });
//	var objResult = ntcCompile([{ name: 'Main.bas', text: '...' }, { name: 'Shapes.cls', text: '...' }], {...});
//	objResult.asm		- assembler source
//	objResult.errors	- [{ file, line, msg }]
//	objResult.stats		- { threadbytes, keywords, variables, temps }

function ntcCompile(input_a, objOptions_a)
{
	// DEPRECATED 20261210 - cpcmin (the CPC "minimal firmware" target: NTC's own screen and keys, the firmware
	// kept for discs, #A600-#BFFF fixed for it - AMSDOS's size, so it could not start with UniDOS and an IDE / SD
	// node, whose ROMs take RAM from #A309). The platform is refused here, whoever gives it; its code
	// (src/asm/ntc_plat_cpcmin.asm, the 'cpcmin' tests in this file) is as it was and is never reached.
	// cpc is the target with no firmware (loaded once, all the RAM), cpcfw the one with the firmware and the
	// ROMs. To bring it back: take this test out, and put back the lines under each
	// "DEPRECATED 20261210 - cpcmin" (here, test/, src/ntc.html, docs/).
	if (String((objOptions_a || {}).platform).toLowerCase() === 'cpcmin')
	{
		return { asm: '', libasm: '', vbfiles: [], layout: [], warnings: [], xref: [], map: '', errors: [{ file: '', line: 0, msg: 'Platform cpcmin is deprecated (20261210): build for cpc (no firmware: a program loaded once, with all the RAM) or cpcfw (the firmware and the ROMs: discs, an SD card)' }] };
	}
	// END DEPRECATED 20261210 - cpcmin
	var objPlat = {};			// the platform file's ;@ settings (readPlatform)
	var objOwnClass = {};
	var objDefinesIn = {};		// predefined #Const values: NTC and NTC_<platform>
	var objMemory = { scheme: 'small', max: 257 };	// Option Memory
	var blnMemoryUsed = false;	// the project has a Memory class
	var objClassKind = {};		// Option Class: module -> { kind: 'overlay', file } / { kind: 'interrupt', rate, slot }
	var arrOvlOrder = [];		// overlay classes, in source order
	var objOvlAsm = {};			// overlay class -> its thread lines (built at #4000)
	var arrIslots = [];
	var objPagedLabel = {};		// label -> overlay class: a Private Paged variable (in the class's page)
	var strLibAsm = '';			// the linked library's text (genrom.js builds ROMs from it)
	var strPakEnd = null;		// Option PressAnyKeyOnEnd: the message (a string literal), or null
	var objPages = {};			// Option Page / Option Class Overlay: page id -> { name, file, id, blk, classes [modules], srcfile, line }
	var arrPageOrder = [];		// page ids, in source order
	var objClassPages = {};		// overlay class (module) -> the page ids it is in (the home page first)
	var objLocalCalled = {};	// procedure -> true: called from code in one of its own pages (its stub checks ntc_ovl_lc)
	var objFarCalled = {};		// procedure -> true: called from main, another page, a Tick/hook/AddressOf (root) - needs its stub in main
	var objStubClass = {};		// call stub body label (p_x / p_x_n) -> { module, proc } (overlay procedures)
	var objPageAsmUsed = {};	// keywords the page composition needs
	var objOvlVars = {};		// overlay class -> its paged variables (declarations)			// interrupt classes: { module, rate (0 = Frame), tick }
	var intStrMax = 40;			// the longest string in the program (findStrMax)
	var arrReserve = [];		// Option Memory Reserved [ZeroFill | Skip] (and Option Reserve): { start, size, file, line, skip, plat }
								// skip: the gap is left out of the file (the start code moves the code above it up: DISP / lddr);
								// plat: a platform's own fixed area (;@reserved), opened by the program's Option Memory Available
	var arrPaged = [];			// Option Memory Paged: [{ start, size }] where pages swap in - code may sit under it (page 0),
								// data, the stack, the stubs and the library never do (holeLayout: a hole for those parts only)
	var arrAvailable = [];		// Option Memory Available: [{ start, size }] - documentation, except that it opens a
								// platform's default Reserved range it covers (the cpc screen at #C000, say)
	var objPinned = {};			// procedure body labels that must stay out of the Paged ranges: called from a page (bare
								// dw, no stub), or at any time (Tick, hook, AddressOf), and what those call (decidePinned)
	var objPageWindow = null;	// Option Page <startbank>, <addr>, <size>: the paging window as a page.
								// { startbank, start, size, file, line }. startbank 0 = the window
								// (addr..addr+size) is page 0, usable (no hole reserved); >=1 keeps
								// it reserved (built round), as the old auto-reserve did.
	var blnHighCode = false;	// Option HighCode (cpcfw): code in #C000-#FFFF too, the screen at #4000 (highLayout)
	var blnDeprecated = false;	// Option Deprecated: allow the deprecated directives (Reserve, HighCode, Place, the Option Page window form, Option Safe Areas); without it they are refused
	var objPlace = {};			// Option Place class, ...: those classes' code never in #C000-#FFFF (highLayout)
	var objSafe = {};			// Option Safe "NAME" = classes: module -> true, a class whose code MUST go in a safe area (banking / slot-access code that stays mapped while a bank is switched in)
	var arrSafeAreas = [];		// Option Safe Areas = start,size,...: [{ start, size }] the always-mapped memory where safe classes go (and other code may fill the rest); like Option Reserve but the program DOES build there
	var arrSafeOrder = [];		// safe classes, in source order (placed into arrSafeAreas first)
	var intBufAt = -1;			// Option Buffer: where the 2K buffer is (-1: in the program)
	var intBufSize = 2048;		// Option Buffer [address], size / Option Buffer Size n: its size (FileSystem on a CPC needs 2048)
	var objWindowFile = null;	// Option WindowFile "NAME.EXT", address: the ; @window data written as its own file (SAVEAMSDOS), staged at that address - the program loads it there and copies it where it runs; the window itself is then free for code
	// Option SaveNex "FILE", page [, page | page To page] ... (zxn, 20261116-4; in place of NexData): the
	// file's 16K pieces, in order, in the pages named (the same page numbers as Loaded n and the Memory
	// class's SelectPage). Several lines; two may not name the same page.
	var arrSaveNex = [];		// [{ file, pages: [n ...], src, line }]
	// The Next's 16K banks: 0, 5 (the screen and the start stub), 7 (+3DOS's workspace: NextZXOS
	// pages it over #C000-#FFFF for every file call), 8-10 (the program), 12-21 (Graphics: Layer
	// 2's two buffers) are taken; past 47 is a 2MB Next.
	// Page n (Option Page ... Loaded n, Option SaveNex, the Memory class) is Next bank
	// ZXN_FIRSTBANK + n - 2: 22, or Option Memory Paged's start bank when that is 11 or more.
	// (20261116-5: Option NexData is gone - Option SaveNex names its pages.)
	// 20261116-6: on the Next NTC page n IS the Next's 16K bank n (linear, 0-111): every page of the
	// machine has its number and is usable unless it is taken - by the program itself, by what the
	// program uses (zxnAutoPages), or by Option Memory Reserve Pages. (Before: page 2 was Next bank 22.)
	// The Memory class's arithmetic is page p -> Next bank ZXN_FIRSTBANK + p - 2, so this is 2.
	// 20261116-7: the program is in the Next's banks 0, 1, 2 (it was 8, 9, 10), so pages 0 and 1 are
	// the Next's banks 0 and 1 too: page 1, the program's own window, is bank 1.
	function zxnFirstBank() { return 2; }
	var arrReservePages = [];	// Option Memory Reserve Pages n[, n | n To m] ...: pages never handed out or filled
	var blnZxnFs = false;		// zxn: the program has the FileSystem class (the DOS uses Next bank 7 during a file call)
	var blnZxnDos = false;		// zxn: the program has the FileSystem or the Loader class: their DOS area #BA00-#BDFF is taken (20261118-1: it was kept from every program)
	var blnZxnGfx = false;		// zxn: the program has the Graphics class (Layer 2's two buffers: Next banks 12-21)
	// the pages a Next program has taken from the start, and why (page = Next bank)
	function zxnAutoPages()
	{
		var arrA = [{ p: 0, why: 'the program (#0000-#3FFF)' }, { p: 1, why: 'the program (#4000-#7FFF: its own window)' }, { p: 2, why: 'the program (#8000-#BFFF)' }, { p: 5, why: 'the program\'s memory at #C000-#FFFF (the text screen is in it)' }];
		var intG = 0;

		if (blnZxnFs) { arrA.push({ p: 7, why: 'the DOS\'s workspace (the program has the FileSystem class)' }); }
		if (blnZxnGfx) { for (intG = 12; intG <= 21; intG++) { arrA.push({ p: intG, why: 'Layer 2 (the program has the Graphics class)' }); } }
		return arrA;
	}
	// every page taken from the start: Loaded n pages, Option SaveNex's, Option Memory Reserve
	// Pages', and on the Next the program's own
	function takenPages()
	{
		var arrT = arrPageOrder.filter(function(strId_a) { return objPages[strId_a].loaded; }).map(function(strId_a) { return objPages[strId_a].loaded; }).concat(snPages(), arrReservePages);

		if (objOptions.platform === 'zxn') { arrT = arrT.concat(zxnAutoPages().map(function(objA_a) { return objA_a.p; })); }
		return arrT.filter(function(int_a, intAt_a) { return arrT.indexOf(int_a) === intAt_a; }).sort(function(a_a, b_a) { return a_a - b_a; });
	}
	function zxnPageBank(intPage_a) { return zxnFirstBank() + intPage_a - 2; }
	function snPages() { var arrP = []; arrSaveNex.forEach(function(objS_a) { arrP = arrP.concat(objS_a.pages); }); return arrP; }
	var arrRomEnable = null;	// Option RomEnable (cpcfw): null none, ['all'], or ROM numbers
	var objStack = null;		// Option Stack: { addr, file, line } - the real stack's start
	var blnMode3 = false;		// <--- NEW (20261211-1)  the program has Mode 3 (cpc, cpcfw: the fast text mode) - NTC_M3
	var blnTermRt = false;		// the program calls StdIO.SetTerminal: the terminal's code is there whatever Option Terminal says
	var strTerminal = 'none';	// Option Terminal (CP/M): none, vt52, ansi, adm3a, televideo		// platform class names the project replaces with its own
	var objOptions = {
		org: null,				// null = the platform's (;@org)
		library: 'used',		// used, all, none
		platform: 'cpc',		// key into NTC_PLATFORMS: cpc, cpcmin, cpcfw, cpm, test, zxn
		sourcecomments: true,
		turbo: false,			// start in turbo mode (same as Option Turbo)
		libtext: null,
		platformtext: null,
		amsdos: ''				// a name: also write an AMSDOS file NAME.BIN (sjasmplus SAVEAMSDOS)
	};

	var BINARY = { '^': 1, '*': 1, '/': 1, '\\': 1, 'MOD': 1, '+': 1, '-': 1, '&': 1, '=': 1, '<>': 1, '<': 1, '<=': 1, '>': 1, '>=': 1, 'AND': 1, 'OR': 1, 'XOR': 1, 'LIKE': 1 };
	var COMPARE = { '=': 'eq', '<>': 'ne', '<': 'lt', '<=': 'le', '>': 'gt', '>=': 'ge' };
	var FLIP = { '=': '=', '<>': '<>', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
	var NTC_SCREEN_KEYWORDS = ['kw_printzoscii', 'kw_printstrvar', 'kw_printint', 'kw_printnl', 'kw_inputstr', 'kw_inputint', 'kw_inkey', 'kw_inkeys', 'kw_cls', 'kw_locatell', 'kw_locatevv', 'kw_l_print', 'kw_l_input', 'kw_printtab', 'kw_printnl0', 'kw_printintvb', 'kw_l_printvb', 'kw_printzone'];
	var BRANCH_LABEL_ARG = { 'kw_goto': 0, 'kw_goto_iftrue': 0, 'kw_goto_iffalse': 0, 'kw_goto_ifzero': 1, 'kw_goto_ifnzero': 1, 'kw_forentry': 3, 'kw_fornext': 3,
		'kw_forupl': 2, 'kw_forupv': 2, 'kw_fordnl': 2, 'kw_fordnv': 2, 'kw_next1l': 2, 'kw_next1v': 2,
		'kw_nextupl': 3, 'kw_nextupv': 3, 'kw_nextdnl': 3, 'kw_nextdnv': 3 };
	var DECLARATION_KINDS = { 'module': 1, 'moduleend': 1, 'class': 1, 'classend': 1, 'option': 1, 'dim': 1, 'const': 1, 'type': 1, 'typeend': 1, 'enum': 1 };

	// built in functions: [min args, max args, result n/s, argument kinds]
	var BUILTINS = {
		'abs': [1, 1, 'n'], 'sgn': [1, 1, 'n'], 'peek': [1, 1, 'n'], 'deek': [1, 1, 'n'], 'rnd': [1, 1, 'n'],
		'lbound': [1, 2, 'n'], 'ubound': [1, 2, 'n'], 'inp': [1, 1, 'n'], 'sqr': [1, 1, 'n'],
		'iif': [3, 3, '?'], 'choose': [2, 9, '?'], 'strcomp': [2, 3, 'n'], 'instrrev': [2, 3, 'n'],
		'replace': [3, 3, 's'], 'replace$': [3, 3, 's'], 'format': [1, 2, 's'], 'format$': [1, 2, 's'], 'join': [1, 2, 's'], 'join$': [1, 2, 's'], 'strreverse': [1, 1, 's'], 'oct': [1, 1, 's'], 'oct$': [1, 1, 's'],
		'int': [1, 1, 'n'], 'fix': [1, 1, 'n'], 'cint': [1, 1, 'n'], 'clng': [1, 1, 'n'], 'cbool': [1, 1, 'n'], 'cbyte': [1, 1, 'n'],
		'len': [1, 1, 'n'], 'asc': [1, 1, 'n'], 'val': [1, 1, 'n'], 'instr': [2, 3, 'n'],
		'left': [2, 2, 's'], 'left$': [2, 2, 's'], 'right': [2, 2, 's'], 'right$': [2, 2, 's'],
		'mid': [2, 3, 's'], 'mid$': [2, 3, 's'], 'chr': [1, 1, 's'], 'chr$': [1, 1, 's'],
		'str': [1, 1, 's'], 'str$': [1, 1, 's'], 'cstr': [1, 1, 's'], 'hex': [1, 1, 's'], 'hex$': [1, 1, 's'],
		'space': [1, 1, 's'], 'space$': [1, 1, 's'], 'spc': [1, 1, 's'], 'string': [2, 2, 's'], 'string$': [2, 2, 's'],
		'ucase': [1, 1, 's'], 'ucase$': [1, 1, 's'], 'lcase': [1, 1, 's'], 'lcase$': [1, 1, 's'],
		'ltrim': [1, 1, 's'], 'ltrim$': [1, 1, 's'], 'rtrim': [1, 1, 's'], 'rtrim$': [1, 1, 's'], 'trim': [1, 1, 's'], 'trim$': [1, 1, 's']
	};

	var objParse = null;
	var intOptFiles = 0;			// Option Files n (0: not given)   <--- NEW
	var objEl = {};
	var arrRecords = [];
	var arrMainRecs = [];
	var objProcRecs = {};
	var arrProcOrder = [];

	var intRun = 0;
	var intPass = 1;
	var intLine = 0;
	var strFile = '';
	var strModule = '';
	var strFirstModule = '';
	var strProc = '';			// current procedure full name, '' = main
	var blnInClass = false;
	var strCopy = '';			// label suffix for the normal mode copy of a procedure
	var strMode = 't';			// current mode: t = turbo, n = normal, E = the procedure's entry mode (pass 1)
	var strStartMode = 't';
	var blnNoTurbo = false;		// Option NoTurbo: normal mode only (one copy of each procedure and keyword)
	var blnCompactCalls = false;	// Option CompactCalls: the call / return stubs through ntc_pcall / ntc_pret (6 + 4 bytes a procedure instead of 10 + 9)
	var objCompactModes = {};	// Option CompactCalls: the modes (n, t) with compact stubs - ntc_pcall / ntc_pret are linked for them
	var objRetCompact = {};		// Option CompactCalls: body label -> its return is dw ntc_pret, rs (no copy-back work: no p_x_r stub)
	var objRsPlaced = {};		// Option CompactCalls: p_x_rs -> the body label it sits in front of (ntc_pcall: the body is at rs + 2)
	var objParamBlocks = {};	// a procedure's run of Integer parameters as one block: first label -> [labels]
	var objParamBlockOf = {};	// label -> first label of its block
	// a class in a page (20261116-9): its procedures' copy-in number parameters (ByVal, or ByRef the
	// procedure never writes) are variables IN THE PAGE, side by side in the order they are declared
	// (objPkBlocks: first label -> { labels, sizes, total, body }). The stub (main memory) puts the
	// values side by side in ntc_pkbuf (main memory), the page comes in, and one LDIR (ntc_pkin)
	// moves them all to the block: the body starts with dw block, length for it
	var objPkBlocks = {};
	var objPkOf = {};			// label -> first label of its block
	var objPkBody = {};			// body label -> first label of its block
	var objPkModes = {};		// 'n' / 't' -> true: ntc_pkin_n / ntc_pkin_t is used
	var intPkMax = 0;			// the biggest block: ntc_pkbuf's size
	var blnM68k = false;		// the platform's CPU is a 68000 (;@cpu 68000: md): 68000 threads, stubs and data (vasm)
	var blnX86 = false;			// the platform's CPU is an 80386 (;@cpu x86: towns). It rides the 68000 path (blnM68k is true
								// too: the thread is the stack pointer in user mode / ring 3, threads are 32 bit words, the
								// variables are a RAM block with 16 bit addresses), then x86Text turns the compiler's own
								// 68000 lines and vasm data lines into nasm's. The library (asm/ntc_lib_x86.asm) is nasm
	var blnArm = false;			// the platform's CPU is an ARM Cortex-M (;@cpu arm: cmm2). It rides the 68000 path too (blnM68k
								// is true), then armText turns the compiler's 68000 lines and vasm data lines into GNU
								// assembler's (Thumb-2). The thread pointer is r10, not SP. The library is asm/ntc_lib_arm.asm
	var blnM65 = false;			// the platform's CPU is a 45GS02 (;@cpu 45gs02: m65): 6502 stubs, thread words - 1 (vasm)
	var blnWin = false;			// the platform's CPU is a plain 6502 (;@cpu 6502: c64reu). It rides the 45GS02 path (blnM65 is true
								// too): the thread is in the REU and runs through a 128 byte window in page 1 (winLayout)
	var arrRamOut = [];			// 68000: the RAM block's lines (variables, temps), after the ROM
	var blnRomDrop = false;		// Library: ROM: its start code is last, the arrays start on it (holeLayout)
	var objNoTurboLine = null;
	var intLastComment = -1;
	var strLastCommentFile = '';
	var strProcEntry = '';		// mode a procedure copy started in

	var objExplicit = {};		// module -> Option Explicit
	var objBase = {};			// module -> Option Base

	// pass 1 results
	var objScanStrAssign = {};
	var objScanNumAssign = {};
	var objScanInput = {};
	var objScanNumUse = {};
	var objScanStrUse = {};
	var objTypes = {};
	var objLabels = {};			// label -> line
	var objWritten = {};		// param full -> written in its procedure
	// ByRef in place (20261116-2): a ByRef parameter has no value of its own - the call puts the
	// argument's address straight into every operand of the body that names the parameter (the
	// thread is in RAM), so the body works on the caller's variable. refParam says which.
	var objAsmParam = {};		// param full -> named by {name} in #asm (pass 1): its #asm reads a variable, so it keeps one
	var objRefLabel = {};		// a by-reference parameter's label -> its procedure (full)
	var objRefSlotUsed = {};	// its label -> true: a call passes a value (not a variable), kept in the parameter's own variable
	var objRefSites = {};		// body label -> { parameter label -> [{ at, off }] }: the operands the call stub fills
	var objBodyProc = {};		// body label -> its procedure (full)
	var objDynMax = {};			// dynamic array full -> most bytes any ReDim asks for
	var blnVBPrint = false;		// Option VBPrint: numbers with spaces, comma = 14 column zones
	var objHookProcs = {};		// Subs set with Interrupt Name (their return lets the hook run again)
	var blnHookUsed = false;
	var objCompareText = {};	// module -> Option Compare Text
	var arrScanProcCalls = [];	// { from, to, mode, line, file }
	var objProcModes = {};		// proc full -> { t: true, n: true }

	// per pass state
	var arrOut = [];
	var arrErrors = [];
	var arrWarnings = [];		// [{ file, line, msg }] - not errors, the program still builds
	var objErrorSeen = {};
	var arrDecl = [];
	var objDecl = {};
	var arrStrings = [];
	var objStrings = {};
	var objLits = {};
	var arrLits = [];
	var arrCtl = [];
	var arrBreakpoints = [];
	var objBreakpoints = {};
	var arrLabelRefs = [];
	var intLabelId = 0;
	var intMaxTemp = -1;
	var intMaxSTemp = -1;
	var intMaxLTemp = -1;
	var objTmpSize = {};		// pass 1: procedure ('' = main) -> temps it uses (slots, every kind)
	var objTmpBase = {};		// pass 2: procedure -> its first temp slot (above its callers' live temps)
	var blnGosub = false;
	var objGlyphs = {};
	var objLabelMode = {};		// emitted label -> mode at that label
	var arrGotoRefs = [];		// { label, mode, line, file }
	var arrProcStubs = [];		// code lines for procedure call / return stubs
	var objBankStubs = {};		// module -> stub lines kept IN the bank (a local-only, single-page pageable sub: no main copy)
	var objProcStubDone = {};
	var arrAsmBlocks = [];		// #asm blocks { name, lines }
	var objAsmDone = {};
	var objLabelNames = {};		// element full -> label
	var objLabelUsed = {};		// label -> element full
	var objConstCache = {};

	// GOSUB as keywords (pass 1 collects, then decided once)
	var blnLastTransfer = false;
	var arrScanJumps = [];		// { label, line, proc }
	var arrScanCalls = [];		// { label, line, proc } GOSUB
	var arrScanReturns = [];	// { line, proc }
	var objScanFallIn = {};
	var arrSubs = [];			// GOSUB targets sorted by line { label, line, proc }
	var objFastSub = {};
	var objFastUse = {};		// emitted fast GOSUB label -> true
	var arrFastUse = [];
	var objGotoStubs = {};
	var arrGotoStubs = [];

	var strKey = '';

	if (objOptions_a !== undefined)
	{
		for (strKey in objOptions_a)
		{
			if (objOptions_a.hasOwnProperty(strKey) && (objOptions_a[strKey] !== undefined))
			{
				objOptions[strKey] = objOptions_a[strKey];
			}
		}
	}

	// ------------------------------------------------------------
	// utils
	// ------------------------------------------------------------

	function s16(int_a)
	{
		var intResult = int_a & 0xffff;

		if (intResult & 0x8000)
		{
			intResult -= 0x10000;
		}

		return intResult;
	}

	function trunc(dbl_a)
	{
		return (dbl_a < 0) ? Math.ceil(dbl_a) : Math.floor(dbl_a);
	}

	function trim(str_a)
	{
		return String(str_a).replace(/^\s+|\s+$/g, '');
	}

	function error(strMessage_a)
	{
		var strKey = strFile + ':' + intLine + ':' + strMessage_a;

		if ((intPass === 2) && (objErrorSeen[strKey] === undefined))
		{
			objErrorSeen[strKey] = true;
			arrErrors.push({ file: strFile, line: intLine, msg: strMessage_a });
		}
	}

	function warning(strMessage_a)
	{
		var strKey = 'W' + strFile + ':' + intLine + ':' + strMessage_a;

		if ((intPass === 2) && (objErrorSeen[strKey] === undefined))
		{
			objErrorSeen[strKey] = true;
			arrWarnings.push({ file: strFile, line: intLine, msg: strMessage_a });
		}
	}

	function errorAlways(strMessage_a)
	{
		var strKey = strFile + ':' + intLine + ':' + strMessage_a;

		if (objErrorSeen[strKey] === undefined)
		{
			objErrorSeen[strKey] = true;
			arrErrors.push({ file: strFile, line: intLine, msg: strMessage_a });
		}
	}

	// split on separator chars that are outside quotes and brackets
	function splitTop(str_a, strSeps_a)
	{
		var arrResult = [];
		var blnInString = false;
		var intDepth = 0;
		var intI = 0;
		var strChar = '';
		var strText = '';

		for (intI = 0; intI < str_a.length; intI++)
		{
			strChar = str_a.substr(intI, 1);
			if (strChar === '"')
			{
				blnInString = !blnInString;
				strText += strChar;
			}
			else if (blnInString)
			{
				strText += strChar;
			}
			else if (strChar === '(')
			{
				intDepth++;
				strText += strChar;
			}
			else if (strChar === ')')
			{
				intDepth--;
				strText += strChar;
			}
			else if ((intDepth === 0) && (strSeps_a.indexOf(strChar) > -1))
			{
				arrResult.push({ text: strText, sep: strChar });
				strText = '';
			}
			else
			{
				strText += strChar;
			}
		}
		arrResult.push({ text: strText, sep: '' });

		return arrResult;
	}

	function newId()
	{
		intLabelId++;
		return intLabelId;
	}

	// the 80386 (blnX86): the program's text is the 68000 path's. Its data lines are vasm's
	// (dc.l / dc.w / dc.b, ds, even, $hex) and the compiler's own code lines are 68000 - a small,
	// fixed set (the stubs, the start, Goto and GoSub stubs). Both become nasm here; the library's
	// and the platform's lines are nasm already and pass through. a0 = esi, a1 = edi, d0 = eax,
	// d1 = ecx, sp = esp; ebp is the scratch for memory to memory moves. A 68000 line this doesn't
	// know is an error (so a new stub form is seen, not assembled wrong)
	function x86Text(strText_a)
	{
		var objReg = { a0: 'esi', a1: 'edi', d0: 'eax', d1: 'ecx', sp: 'esp' };
		var objW = { eax: 'ax', ecx: 'cx', ebp: 'bp' };
		var blnRam = false;

		if (!blnX86)
		{
			return strText_a;
		}

		function hex(str_a)
		{
			// $1F -> 0x1F outside strings and comments (a lone $ - nasm's "here" - is left)
			var strOut = '';
			var intI = 0;
			var chrQ = '';
			var chr = '';

			for (intI = 0; intI < str_a.length; intI++)
			{
				chr = str_a.charAt(intI);
				if (chrQ !== '')
				{
					strOut += chr;
					if (chr === chrQ) { chrQ = ''; }
					continue;
				}
				if ((chr === '"') || (chr === "'"))
				{
					chrQ = chr;
					strOut += chr;
					continue;
				}
				if (chr === ';')
				{
					return strOut + str_a.substr(intI);
				}
				if ((chr === '$') && /[0-9A-Fa-f]/.test(str_a.charAt(intI + 1)) && !/[\w$]/.test(str_a.charAt(intI - 1)))
				{
					strOut += '0x';
					continue;
				}
				strOut += chr;
			}
			return strOut;
		}

		function mem(str_a)
		{
			// a 68000 operand that is memory or a register -> nasm's: { x: text, after: a line or '' }
			var arrM = null;

			if (objReg[str_a] !== undefined) { return { x: objReg[str_a], reg: true, after: '' }; }
			if ((arrM = str_a.match(/^\((a0|a1)\)\+$/))) { return { x: '[' + objReg[arrM[1]] + ']', inc: objReg[arrM[1]], after: '' }; }
			if ((arrM = str_a.match(/^\((a0|a1)\)$/))) { return { x: '[' + objReg[arrM[1]] + ']', after: '' }; }
			if (/^#/.test(str_a)) { return { x: str_a.substr(1), imm: true, after: '' }; }
			if (/^[A-Za-z_][\w.]*(\s*[+-]\s*\w+)?$/.test(str_a)) { return { x: '[' + str_a + ']', after: '' }; }
			return null;
		}

		function code(strLabel_a, strOp_a, strArgs_a, strRest_a)
		{
			var arrOut = [];
			var arrA = strArgs_a.split(/\s*,\s*/);
			var strSz = (strOp_a.match(/\.([bwl])$/) || ['', 'l'])[1];
			var strKw = { b: 'byte', w: 'word', l: 'dword' }[strSz];
			var intSz = { b: 1, w: 2, l: 4 }[strSz];
			var strBase = strOp_a.replace(/\.[bwl]$/, '');
			var objS = null;
			var objD = null;
			var strS = '';

			function reg(str_a) { return (strSz === 'w') ? (objW[str_a] || str_a) : ((strSz === 'b') ? ({ eax: 'al', ecx: 'cl' })[str_a] : str_a); }
			function out(str_a) { arrOut.push('\t\t\t' + str_a); }
			function bump(obj_a) { if (obj_a && obj_a.inc) { out('lea ' + obj_a.inc + ', [' + obj_a.inc + '+' + intSz + ']'); } }

			if (strBase === 'rts') { out('ret'); }
			else if ((strBase === 'bne') || (strBase === 'beq')) { out(((strBase === 'bne') ? 'jnz ' : 'jz ') + strArgs_a); }
			else if (strBase === 'dbra') { out('sub ' + objW[objReg[arrA[0]]] + ', 1'); out('jnc ' + arrA[1]); }
			else if ((strBase === 'lea') && (objReg[arrA[1]] !== undefined)) { out('mov ' + objReg[arrA[1]] + ', ' + arrA[0]); }
			else if ((strBase === 'movea') && (arrA[0] === '(sp)+')) { out('pop ' + objReg[arrA[1]]); }
			else if ((strBase === 'subq') && (objReg[arrA[1]] !== undefined)) { out('sub ' + reg(objReg[arrA[1]]) + ', ' + arrA[0].substr(1)); }
			else if (strBase === 'clr')
			{
				objD = mem(arrA[0]);
				if (objD === null) { return null; }
				out('mov ' + (objD.reg ? reg(objD.x) : strKw + ' ' + objD.x) + ', 0');
				bump(objD);
			}
			else if ((strBase === 'move') || (strBase === 'movea'))
			{
				objS = mem(arrA[0]);
				objD = mem(arrA[1]);
				if ((objS === null) || (objD === null)) { return null; }
				if (objS.inc && objD.inc && (objS.inc === 'esi') && (objD.inc === 'edi'))
				{
					out({ b: 'movsb', w: 'movsw', l: 'movsd' }[strSz]);
				}
				else if (objS.imm)
				{
					out('mov ' + (objD.reg ? reg(objD.x) : strKw + ' ' + objD.x) + ', ' + objS.x);
					bump(objD);
				}
				else if (objS.reg || objD.reg)
				{
					out('mov ' + (objD.reg ? reg(objD.x) : objD.x) + ', ' + (objS.reg ? reg(objS.x) : objS.x));
					bump(objS);
					bump(objD);
				}
				else
				{
					if (strSz === 'b') { return null; }
					strS = (strSz === 'w') ? 'bp' : 'ebp';
					out('mov ' + strS + ', ' + objS.x);
					out('mov ' + objD.x + ', ' + strS);
					bump(objS);
					bump(objD);
				}
			}
			else
			{
				return null;
			}
			if (strLabel_a !== '')
			{
				arrOut[0] = strLabel_a + arrOut[0];
			}
			if (strRest_a !== '')
			{
				arrOut[0] += '\t' + strRest_a;
			}
			return arrOut;
		}

		return strText_a.split('\n').map(function(strLine_a)
		{
			var arrM = null;
			var arrC = null;
			var strL = strLine_a;

			if (/^\s*;/.test(strL) || (strL.trim() === ''))
			{
				return strL;
			}
			// data lines
			if ((arrM = strL.match(/^(\s*(?:[A-Za-z_@.][\w.@]*:)?\s*)(dc\.[bwl]|ds\.[bwl]|dcb\.[bwl]|even|org)\b(.*)$/)))
			{
				if (arrM[2] === 'even')
				{
					return arrM[1] + 'align 2, db 0' + arrM[3];
				}
				if (arrM[2] === 'org')
				{
					// the first org is the program's (the platform's first section names its own nasm
					// sections); the second is the variables' block (;@ramorg)
					if (!blnRam && /ramorg/.test(arrM[3]))
					{
						blnRam = true;
						return 'section .ntcram vstart=' + hex(arrM[3]).replace(/;.*$/, '').trim() + ' follows=.ntccode align=1\t; the variables (;@ramorg)';
					}
					return '; (org' + arrM[3] + ': the platform file names the sections)';
				}
				if (/^dc\./.test(arrM[2]))
				{
					return arrM[1] + { 'dc.b': 'db', 'dc.w': 'dw', 'dc.l': 'dd' }[arrM[2]] + hex(arrM[3]);
				}
				if (/^ds\./.test(arrM[2]))
				{
					return arrM[1] + 'times ' + hex(arrM[3]).replace(/^\s+/, '').replace(/^([^;,]*?)\s*(,\s*0)?\s*(;.*)?$/, function(str_a, strN_a, strZ_a, strCm_a) { return '(' + strN_a.trim() + ') ' + { 'ds.b': 'db', 'ds.w': 'dw', 'ds.l': 'dd' }[arrM[2]] + ' 0' + (strCm_a ? '\t' + strCm_a : ''); });
				}
				return arrM[1] + hex(arrM[3]).replace(/^\s*([^,]+),\s*([^;]+?)\s*(;.*)?$/, function(str_a, strN_a, strV_a, strCm_a) { return 'times (' + strN_a.trim() + ') ' + { 'dcb.b': 'db', 'dcb.w': 'dw', 'dcb.l': 'dd' }[arrM[2]] + ' ' + strV_a + (strCm_a ? '\t' + strCm_a : ''); });
			}
			// the compiler's own 68000 lines
			if ((arrM = strL.match(/^((?:[A-Za-z_][\w.]*:)?\s*)(rts|bne|beq|dbra|lea|movea?\.[bwl]|subq\.[bwl]|clr\.[bwl])\b\s*([^;]*?)\s*(;.*)?$/)) && !/\[/.test(arrM[3]) && (!/^lea$/.test(arrM[2]) || /,\s*(a0|a1|sp)\s*$/.test(arrM[3])))
			{
				arrC = code(arrM[1], arrM[2], arrM[3], arrM[4] || '');
				if (arrC === null)
				{
					arrErrors.push({ file: '', line: 0, msg: 'x86: a 68000 line of the compiler\'s that x86Text does not know: ' + strL.trim() });
					return strL;
				}
				return hex(arrC.join('\n'));
			}
			return hex(strL);
		}).join('\n');
	}

	// the ARM (blnArm: a Cortex-M in Thumb-2, the Colour Maximite 2): the program's text is the
	// 68000 path's, as the 80386's is. Its data lines are vasm's and the compiler's own code lines
	// are 68000 - the same small, fixed set x86Text takes. Both become GNU assembler lines here
	// (clang / arm-none-eabi-as, unified syntax); the library's and the platform's lines are GNU
	// already. On the ARM the thread pointer is r10, not the stack pointer (a Cortex-M's interrupt
	// pushes its frame on the stack in use): the 68000 lines' sp is r10 here, a0 = r4, a1 = r5,
	// d0 = r0, d1 = r1; r2 and r3 are the scratch. A 16 bit address is an offset from the
	// variables' start (ntc_ram, kept in r9). Every line: a ';' comment becomes '@', '$hex' 0x,
	// 'NAME equ value' .equ, and a label that code follows is marked .thumb_func (a thread word
	// that holds its address then has the Thumb bit). A 68000 line this doesn't know is an error
	function armText(strText_a)
	{
		var objReg = { a0: 'r4', a1: 'r5', d0: 'r0', d1: 'r1', sp: 'r10' };
		var arrLines = [];
		var arrOut = [];
		var intI = 0;
		var intJ = 0;
		var arrM = null;
		var arrC = null;
		var strL = '';
		var strN = '';
		var blnCode = false;

		if (!blnArm)
		{
			return strText_a;
		}

		function split(str_a)
		{
			// a line cut at its comment (the first ';' outside quotes); $hex -> 0x on the way
			var strOut = '';
			var intK = 0;
			var chrQ = '';
			var chr = '';

			for (intK = 0; intK < str_a.length; intK++)
			{
				chr = str_a.charAt(intK);
				if (chrQ !== '')
				{
					strOut += chr;
					if (chr === chrQ) { chrQ = ''; }
					continue;
				}
				if ((chr === '"') || (chr === "'"))
				{
					// 'x' is a character: only a quote that closes two on is one (an apostrophe in a comment is not)
					if ((chr === '"') || (str_a.charAt(intK + 2) === "'"))
					{
						if (chr === "'") { strOut += str_a.substr(intK, 3); intK += 2; continue; }
						chrQ = chr;
					}
					strOut += chr;
					continue;
				}
				if (chr === ';')
				{
					return { code: strOut, cm: '@' + str_a.substr(intK + 1) };
				}
				if ((chr === '$') && /[0-9A-Fa-f]/.test(str_a.charAt(intK + 1)) && !/[\w$]/.test(str_a.charAt(intK - 1)))
				{
					strOut += '0x';
					continue;
				}
				strOut += chr;
			}
			return { code: strOut, cm: '' };
		}

		function mem(str_a)
		{
			var arrO = null;

			if (objReg[str_a] !== undefined) { return { k: 'reg', r: objReg[str_a] }; }
			if ((arrO = str_a.match(/^\((a0|a1|sp)\)\+$/))) { return { k: 'inc', r: objReg[arrO[1]] }; }
			if ((arrO = str_a.match(/^\((a0|a1)\)$/))) { return { k: 'ind', r: objReg[arrO[1]], d: 0 }; }
			if ((arrO = str_a.match(/^(-?\d+)\((a0|a1)\)$/))) { return { k: 'ind', r: objReg[arrO[2]], d: parseInt(arrO[1], 10) }; }
			if (/^#/.test(str_a)) { return { k: 'imm', x: str_a.substr(1) }; }
			if (/^[A-Za-z_][\w.]*(\s*[+-]\s*\w+)?$/.test(str_a)) { return { k: 'abs', x: str_a }; }
			return null;
		}

		function code(strOp_a, strArgs_a)
		{
			var arrO = [];
			var arrA = strArgs_a.split(/\s*,\s*/);
			var strSz = (strOp_a.match(/\.([bwl])$/) || ['', 'l'])[1];
			var intSz = { b: 1, w: 2, l: 4 }[strSz];
			var strLd = { b: 'ldrb', w: 'ldrh', l: 'ldr' }[strSz];
			var strSt = { b: 'strb', w: 'strh', l: 'str' }[strSz];
			var strBase = strOp_a.replace(/\.[bwl]$/, '');
			var objS = null;
			var objD = null;

			function out(str_a) { arrO.push('\t\t\t' + str_a); }
			function load(obj_a, strR_a)
			{
				if (obj_a.k === 'reg') { if (obj_a.r !== strR_a) { out('mov ' + strR_a + ', ' + obj_a.r); } }
				else if (obj_a.k === 'inc') { out(((obj_a.r === 'r10') ? 'ldr' : strLd) + ' ' + strR_a + ', [' + obj_a.r + '], #' + ((obj_a.r === 'r10') ? 4 : intSz)); }
				else if (obj_a.k === 'ind') { out(strLd + ' ' + strR_a + ', [' + obj_a.r + (obj_a.d ? ', #' + obj_a.d : '') + ']'); }
				else if (obj_a.k === 'imm') { out('ldr ' + strR_a + ', =' + obj_a.x); }
				else { out('ldr r3, =' + obj_a.x); out(strLd + ' ' + strR_a + ', [r3]'); }
			}
			function store(obj_a, strR_a)
			{
				if (obj_a.k === 'reg') { if (obj_a.r !== strR_a) { out('mov ' + obj_a.r + ', ' + strR_a); } }
				else if (obj_a.k === 'inc') { out(strSt + ' ' + strR_a + ', [' + obj_a.r + '], #' + intSz); }
				else if (obj_a.k === 'ind') { out(strSt + ' ' + strR_a + ', [' + obj_a.r + (obj_a.d ? ', #' + obj_a.d : '') + ']'); }
				else if (obj_a.k === 'abs') { out('ldr r3, =' + obj_a.x); out(strSt + ' ' + strR_a + ', [r3]'); }
				else { return false; }
				return true;
			}

			if (strBase === 'rts') { out('ldr pc, [r10], #4'); out('.ltorg'); }
			else if ((strBase === 'bne') || (strBase === 'beq') || (strBase === 'bmi')) { out(strBase + ' ' + strArgs_a); }
			else if (strBase === 'dbra') { out('subs ' + objReg[arrA[0]] + ', ' + objReg[arrA[0]] + ', #1'); out('bcs ' + arrA[1]); }
			else if ((strBase === 'lea') && (objReg[arrA[1]] !== undefined)) { out('ldr ' + objReg[arrA[1]] + ', =' + arrA[0]); }
			else if ((strBase === 'subq') && (objReg[arrA[1]] !== undefined)) { out('subs ' + objReg[arrA[1]] + ', ' + objReg[arrA[1]] + ', ' + arrA[0]); }
			else if (strBase === 'moveq') { out('mov ' + objReg[arrA[1]] + ', ' + arrA[0]); }
			else if (strBase === 'clr')
			{
				objD = mem(arrA[0]);
				if (objD === null) { return null; }
				out('mov r2, #0');
				if (!store(objD, 'r2')) { return null; }
			}
			else if ((strBase === 'move') || (strBase === 'movea'))
			{
				objS = mem(arrA[0]);
				objD = mem(arrA[1]);
				if ((objS === null) || (objD === null) || (objD.k === 'imm')) { return null; }
				if (objD.k === 'reg')
				{
					load(objS, objD.r);
					if ((strBase === 'movea') && (strSz === 'w')) { out('add ' + objD.r + ', ' + objD.r + ', r9'); }
				}
				else if (objS.k === 'reg')
				{
					store(objD, objS.r);
				}
				else
				{
					load(objS, 'r2');
					store(objD, 'r2');
				}
			}
			else
			{
				return null;
			}
			return arrO;
		}

		arrLines = strText_a.split('\n').map(function(strLine_a)
		{
			var objL = split(strLine_a);
			var strC = objL.code;
			var strLabel = '';
			var strOut = '';

			if (strC.trim() === '')
			{
				return { text: objL.cm, label: '', kind: 'none' };
			}
			// NAME equ value
			if ((arrM = strC.match(/^([A-Za-z_][\w.]*):?\s+equ\s+(.*?)\s*$/)))
			{
				return { text: '\t\t\t.equ ' + arrM[1] + ', ' + arrM[2] + (objL.cm ? '\t' + objL.cm : ''), label: '', kind: 'none' };
			}
			arrM = strC.match(/^([A-Za-z_.][\w.]*):\s*(.*)$/);
			if (arrM)
			{
				strLabel = arrM[1];
				strC = arrM[2];
			}
			strC = strC.trim();
			if (strC === '')
			{
				return { text: strLabel + ':' + (objL.cm ? '\t' + objL.cm : ''), label: strLabel, kind: 'none' };
			}
			// vasm's data lines
			if ((arrM = strC.match(/^(dc\.[bwl]|ds\.[bwl]|dcb\.[bwl]|even|org|db|dw|dd)\b\s*(.*)$/)))
			{
				if (/^d[bwd]$/.test(arrM[1])) { arrM[1] = { db: 'dc.b', dw: 'dc.w', dd: 'dc.l' }[arrM[1]]; }		// (the compiler's few plain ones: the Memory class's tables)
				if (arrM[1] === 'even') { strOut = '.balign 2'; }
				else if (arrM[1] === 'org') { strOut = '.balign 4\t@ (org ' + arrM[2] + ': the program is one block, the variables after the code)'; }
				else if ((arrM[1] === 'dc.b') && /"/.test(arrM[2]))
				{
					// text in quotes: .ascii for each run, .byte for the numbers between
					strOut = (arrM[2].match(/"[^"]*"|[^",\s][^",]*/g) || []).map(function(str_a) { return (str_a.charAt(0) === '"') ? '.ascii ' + str_a : '.byte ' + str_a.trim(); }).join('\n\t\t\t');
				}
				else if (/^dc\./.test(arrM[1])) { strOut = { 'dc.b': '.byte ', 'dc.w': '.short ', 'dc.l': '.long ' }[arrM[1]] + arrM[2]; }
				else if (/^ds\./.test(arrM[1])) { strOut = '.space (' + arrM[2].replace(/\s*,\s*0\s*$/, '') + ')' + { 'ds.b': '', 'ds.w': ' * 2', 'ds.l': ' * 4' }[arrM[1]]; }
				else { strOut = '.fill ' + arrM[2].replace(/^([^,]+),\s*(.+)$/, '$1, ' + { 'dcb.b': 1, 'dcb.w': 2, 'dcb.l': 4 }[arrM[1]] + ', $2'); }
				return { text: (strLabel ? strLabel + ':' : '') + '\t\t\t' + strOut + (objL.cm ? '\t' + objL.cm : ''), label: strLabel, kind: (arrM[1] === 'even') ? 'none' : 'data' };
			}
			// the compiler's own 68000 lines
			if ((arrM = strC.match(/^(rts|bne|beq|bmi|dbra|lea|moveq|movea?\.[bwl]|subq\.[bwl]|clr\.[bwl])\b\s*(.*?)$/)) && !/\[/.test(arrM[2]) && !/^(bne|beq|bmi)$/.test(arrM[1]) && ((arrM[1] !== 'moveq') || /^#[^,]*,\s*d[01]$/.test(arrM[2])))
			{
				arrC = code(arrM[1], arrM[2]);
				if (arrC === null)
				{
					arrErrors.push({ file: '', line: 0, msg: 'arm: a 68000 line of the compiler\'s that armText does not know: ' + strC });
					return { text: strLine_a, label: strLabel, kind: 'code' };
				}
				return { text: (strLabel ? strLabel + ':\n' : '') + arrC.join('\n') + (objL.cm ? '\t' + objL.cm : ''), label: strLabel, kind: 'code' };
			}
			// the library's, the platform's and #asm's lines: GNU already
			return { text: (strLabel ? strLabel + ':' : '') + '\t\t\t' + strC + (objL.cm ? '\t' + objL.cm : ''), label: strLabel,
				kind: /^\.(long|short|word|byte|hword|ascii|asciz|string|space|fill|skip|incbin|zero|quad|2byte|4byte)\b/.test(strC) ? 'data' : (/^\./.test(strC) ? 'none' : 'code') };
		});
		// a label that code follows: .thumb_func
		for (intI = 0; intI < arrLines.length; intI++)
		{
			if (arrLines[intI].label !== '')
			{
				blnCode = false;
				for (intJ = intI; intJ < arrLines.length; intJ++)
				{
					if (arrLines[intJ].kind !== 'none')
					{
						blnCode = (arrLines[intJ].kind === 'code');
						break;
					}
					if ((intJ > intI) && /^\s*\.(text|data|section|macro|endm)\b/.test(arrLines[intJ].text)) { break; }
				}
				if (blnCode)
				{
					arrOut.push('\t\t\t.thumb_func');
				}
			}
			arrOut.push(arrLines[intI].text);
		}
		return arrOut.join('\n');
	}

	function exitCode(strMode_a)
	{
		if (blnM68k || blnM65)
		{
			return 'rts';		// 68000: one mode (interrupts never touch the thread)
		}
		return (strMode_a === 'n') ? 'jp ntc_xn' : 'ret';
	}

	function kwMode()
	{
		return (strMode === 'n') ? 'n' : 't';
	}

	// ------------------------------------------------------------
	// elements, names, types
	// ------------------------------------------------------------

	function splitSuffix(str_a)
	{
		var strLast = str_a.substr(str_a.length - 1, 1);
		var objTypes = { '%': 'int', '&': 'long', '!': 'single', '#': 'double', '@': 'cur', '$': 'str' };

		if ((str_a.length > 1) && (objTypes[strLast] !== undefined))
		{
			return { name: str_a.substr(0, str_a.length - 1), type: objTypes[strLast] };
		}

		return { name: str_a, type: '' };
	}

	function isUdt(strType_a)
	{
		return (objEl[strType_a] !== undefined) && (objEl[strType_a].etype === 'type');
	}

	function isClass(strType_a)
	{
		return (objEl['#' + strType_a] !== undefined) && (objEl['#' + strType_a].etype === 'class');
	}

	// int / str / udt name / class name
	function typeOfEl(objEl_a)
	{
		var strType = objEl_a.datatype || '';

		switch (strType)
		{
			case 'int':
			case 'byte':
			case 'bool':
				return 'int';
			case 'str':
				return 'str';
			case '':
			case 'variant':
				return (objTypes[objEl_a.full] !== undefined) ? objTypes[objEl_a.full] : 'int';
			case 'long':
				return 'long';
			case 'single':
			case 'double':
			case 'cur':
			case 'object':
				error(objEl_a.id + ': type ' + strType + ' is not supported yet (Integer, Long, Byte, Boolean, String)');
				return 'int';
			default:
				return (objEl['#enum.' + strType] !== undefined) ? 'int' : strType;
		}
	}

	function cleanLabel(str_a)
	{
		return str_a.replace(/[^\w]/g, '_');
	}

	// storage label for an element (unique)
	function labelOf(objEl_a, strPrefix_a)
	{
		var strName = objEl_a.full;
		var strLabel = '';
		var intN = 2;

		if (objLabelNames[objEl_a.full] !== undefined)
		{
			return objLabelNames[objEl_a.full];
		}

		if ((strFirstModule.length > 0) && (strName.substr(0, strFirstModule.length + 1) === strFirstModule + '.'))
		{
			strName = strName.substr(strFirstModule.length + 1);
		}
		strLabel = strPrefix_a + cleanLabel(strName);
		while ((objLabelUsed[strLabel] !== undefined) && (objLabelUsed[strLabel] !== objEl_a.full))
		{
			strLabel = strPrefix_a + cleanLabel(strName) + '_' + intN;
			intN++;
		}
		objLabelUsed[strLabel] = objEl_a.full;
		objLabelNames[objEl_a.full] = strLabel;
		if (objEl_a.paged && (objMemory.scheme === 'cpcexpansion'))
		{
			objPagedLabel[strLabel] = objEl_a.module;		// lives in its overlay class's page
		}

		return strLabel;
	}

	function declare(strLabel_a, strKind_a, intSize_a)
	{
		if (objDecl[strLabel_a] === undefined)
		{
			objDecl[strLabel_a] = { label: strLabel_a, kind: strKind_a, size: intSize_a };
			arrDecl.push(objDecl[strLabel_a]);
		}

		return strLabel_a;
	}

	// String * n: n (1 .. 255), else 0
	function fixedLen(objEl_a)
	{
		var objValue = null;
		var strSaveModule = strModule;
		var strSaveProc = strProc;

		if (!objEl_a || !objEl_a.fixed || (typeOfEl(objEl_a) !== 'str'))
		{
			return 0;
		}
		strModule = objEl_a.module;
		strProc = objEl_a.proc || '';
		objValue = evalConst(String(objEl_a.fixed));
		strModule = strSaveModule;
		strProc = strSaveProc;
		if ((objValue === null) || (objValue.k !== 'l') || (objValue.v < 1) || (objValue.v > 255))
		{
			error('String * n: n must be a constant 1 .. 255 (' + objEl_a.id + ')');
			return 0;
		}

		return objValue.v;
	}

	// String Max n: n (1 .. 255), else 0
	function maxLen(objEl_a)
	{
		var objValue = null;
		var strSaveModule = strModule;
		var strSaveProc = strProc;

		if (!objEl_a || !objEl_a.strmax || (typeOfEl(objEl_a) !== 'str'))
		{
			return 0;
		}
		strModule = objEl_a.module;
		strProc = objEl_a.proc || '';
		objValue = evalConst(String(objEl_a.strmax));
		strModule = strSaveModule;
		strProc = strSaveProc;
		if ((objValue === null) || (objValue.k !== 'l') || (objValue.v < 1) || (objValue.v > 255))
		{
			error('String Max n: n must be a constant 1 .. 255 (' + objEl_a.id + ')');
			return 0;
		}

		return objValue.v;
	}

	// the most characters a string element holds. Every scalar string buffer
	// has this capacity in the byte before it ([cap][text...0]); array elements
	// are cap + 1 bytes each with no capacity byte (the stride says it).
	// Parameters, function results and Select values take the program's longest
	// (intStrMax), so nothing passed in is cut
	function strCap(objEl_a)
	{
		var intCap = fixedLen(objEl_a) || maxLen(objEl_a);

		if (intCap > 0)
		{
			return intCap;
		}
		if (objEl_a && ((objEl_a.etype === 'param') || (objEl_a.etype === 'result') || /^__sel\d+$/.test(objEl_a.id || '')))
		{
			return intStrMax;
		}

		return 40;
	}

	// the longest string the program declares (at least 40): temps, parameters,
	// results and the library's own buffers (NTC_STRMAX) are this long
	function findStrMax()
	{
		var intMax = 40;
		var strKey = '';
		var objItem = null;

		for (strKey in objEl)
		{
			if (objEl.hasOwnProperty(strKey))
			{
				objItem = objEl[strKey];
				if (((objItem.etype === 'var') || (objItem.etype === 'array')) && (typeOfEl(objItem) === 'str') && (objItem.fixed || objItem.strmax))
				{
					intMax = Math.max(intMax, fixedLen(objItem) || maxLen(objItem));
				}
			}
		}
		return intMax;
	}

	// label of a scalar variable / param / function result, declared
	function varLabel(objEl_a)
	{
		var strLabel = labelOf(objEl_a, 'var_');

		if (fixedLen(objEl_a) > 0)
		{
			declare(strLabel, 'strfix', fixedLen(objEl_a));		// starts as n spaces
			return strLabel;
		}
		declare(strLabel, (typeOfEl(objEl_a) === 'str') ? 'str' : ((typeOfEl(objEl_a) === 'long') ? 'long' : 'int'), (typeOfEl(objEl_a) === 'str') ? strCap(objEl_a) : 0);

		return strLabel;
	}

	function procBase(objProc_a)
	{
		var strName = objProc_a.full;

		if ((strFirstModule.length > 0) && (strName.substr(0, strFirstModule.length + 1) === strFirstModule + '.'))
		{
			strName = strName.substr(strFirstModule.length + 1);
		}

		return 'p_' + cleanLabel(strName);
	}

	// label of a procedure's body for a mode (normal copy gets _n when there are two)
	function procLabel(objProc_a, strMode_a)
	{
		var objModes = objProcModes[objProc_a.full] || {};

		return procBase(objProc_a) + (((strMode_a === 'n') && objModes.t && objModes.n) ? '_n' : '');
	}

	function find(strFull_a)
	{
		var objResult = objEl[strFull_a];

		return ((objResult !== undefined) && (objResult.etype !== 'module') && (objResult.etype !== 'class')) ? objResult : null;
	}

	// a class member: var / const / proc / property
	function classMember(strClass_a, strMember_a, blnWrite_a)
	{
		var objResult = find(strClass_a + '.' + strMember_a);

		if (objResult === null)
		{
			objResult = find(strClass_a + '.' + strMember_a + (blnWrite_a ? '.let' : '.get'));
			if ((objResult === null) && blnWrite_a)
			{
				objResult = find(strClass_a + '.' + strMember_a + '.set');
			}
		}
		// a Private member used from outside its class
		if ((objResult !== null) && (strModule !== strClass_a) && (objResult.scope === 'module') && !objResult.pub)
		{
			error(strClass_a + '.' + strMember_a + ' is Private');
		}

		return objResult;
	}

	// name -> element (null if not found). blnImplicit_a: make an undeclared variable
	function resolve(strName_a, blnImplicit_a, blnWrite_a)
	{
		var objSuffix = splitSuffix(strName_a.toLowerCase());
		var strName = objSuffix.name;
		var arrParts = [];
		var objBase = null;
		var objResult = null;
		var strType = '';
		var strRest = '';

		if (strName.indexOf('.') > -1)
		{
			arrParts = strName.split('.');
			strRest = arrParts.slice(1).join('.');

			// me.member inside a class
			if ((arrParts[0] === 'me') && blnInClass)
			{
				return classMember(strModule, strRest, blnWrite_a);
			}

			objBase = resolve(arrParts[0], false, false);
			if (objBase !== null)
			{
				strType = objBase.datatype || '';
				if (objBase.udt)
				{
					return find(objBase.full + '.' + strRest);
				}
				if (isClass(strType))
				{
					return classMember(strType, strRest, blnWrite_a);
				}
				return null;
			}

			// EnumName.Member
			if (objEl['#enum.' + arrParts[0]] !== undefined)
			{
				return find(strName);
			}

			// module.name / class.name
			if (objEl['#' + arrParts[0]] !== undefined)
			{
				objResult = classMember(arrParts[0], strRest, blnWrite_a);
				if (objResult === null)
				{
					objResult = find(strRest);
				}
				return objResult;
			}

			return null;
		}

		if (strProc.length > 0)
		{
			objResult = find(strProc + '.' + strName);
			if (objResult !== null)
			{
				return implicitCheck(objResult);
			}
		}
		objResult = find(strModule + '.' + strName);
		if (objResult !== null)
		{
			return implicitCheck(objResult);
		}
		if (blnInClass)
		{
			objResult = classMember(strModule, strName, blnWrite_a);
			if (objResult !== null)
			{
				return objResult;
			}
		}
		objResult = find(strName);
		if (objResult !== null)
		{
			return objResult;
		}

		if (blnImplicit_a)
		{
			if (objExplicit[strModule])
			{
				error('not declared: ' + strName + ' (Option Explicit)');
			}
			objResult = {
				etype: 'var', scope: (strProc.length > 0) ? 'local' : 'module',
				full: ((strProc.length > 0) ? strProc : strModule) + '.' + strName,
				id: strName, module: strModule, proc: strProc,
				datatype: objSuffix.type, typed: (objSuffix.type.length > 0), implicit: true
			};
			if ((objSuffix.type !== '') && (objSuffix.type !== 'str') && (objSuffix.type !== 'int') && (objSuffix.type !== 'long'))
			{
				error(strName + ': type ' + objSuffix.type + ' is not supported yet');
				objResult.datatype = 'int';
			}
			objEl[objResult.full] = objResult;
		}

		return objResult;
	}

	// an undeclared variable (made in pass 1) under Option Explicit
	function implicitCheck(objEl_a)
	{
		if (objEl_a.implicit && objExplicit[objEl_a.module])
		{
			error('not declared: ' + objEl_a.id + ' (Option Explicit)');
		}

		return objEl_a;
	}

	// UDT variables become one variable per field (name.field)
	function expandUdts()
	{
		var arrQueue = [];
		var intI = 0;
		var objField = null;
		var objNew = null;
		var objType = null;
		var objItem = null;
		var strKey = '';

		for (strKey in objEl)
		{
			if (objEl.hasOwnProperty(strKey) && ((objEl[strKey].etype === 'var') || (objEl[strKey].etype === 'array') || (objEl[strKey].etype === 'param')) && isUdt(objEl[strKey].datatype || ''))
			{
				arrQueue.push(objEl[strKey]);
			}
		}

		while (arrQueue.length > 0)
		{
			objItem = arrQueue.shift();
			if (objItem.udt)
			{
				continue;
			}
			objItem.udt = true;
			objType = objEl[objItem.datatype];
			for (intI = 0; intI < objType.fields.length; intI++)
			{
				objField = objType.fields[intI];
				objNew = {
					etype: ((objItem.etype === 'array') || (objField.dims !== null)) ? 'array' : 'var',
					scope: objItem.scope, full: objItem.full + '.' + objField.name, id: objItem.id + '.' + objField.name,
					module: objItem.module, proc: objItem.proc, file: objItem.file, line: objItem.line,
					datatype: objField.type, typed: true, fixed: objField.fixed, strmax: objField.strmax,
					dims: (objItem.etype === 'array') ? objItem.dims : objField.dims, isstatic: objItem.isstatic
				};
				// a field of an array of a Type parameter: an array parameter with its own descriptor
				if ((objItem.etype === 'array') && (objItem.index !== undefined))
				{
					objNew.index = objItem.index;
					if (objField.dims !== null)
					{
						intLine = objItem.line;
						strFile = objItem.file;
						error('a Type with an array inside can not be a parameter: ' + objItem.id);
					}
				}
				// a field of a Type parameter: filled by the call stub, not zeroed
				if ((objItem.etype === 'param') || objItem.pfield)
				{
					objNew.pfield = objItem.pfield || objItem.full;
					if (objField.dims !== null)
					{
						intLine = objItem.line;
						strFile = objItem.file;
						error('a Type with an array inside can not be a parameter: ' + objItem.id);
					}
				}
				if ((objItem.etype === 'array') && (objField.dims !== null))
				{
					intLine = objItem.line;
					strFile = objItem.file;
					error('arrays inside an array of a Type are not supported: ' + objNew.id);
				}
				objEl[objNew.full] = objNew;
				if (isUdt(objField.type))
				{
					arrQueue.push(objNew);
				}
			}
		}
	}

	// ------------------------------------------------------------
	// literals, strings, temps
	// ------------------------------------------------------------

	// a temp slot: pass 1 notes how many the procedure uses; pass 2 moves them above the
	// temps its callers still hold during the call (a Function in an expression), so a
	// call doesn't overwrite them
	function tmpSlot(intIndex_a)
	{
		if (intPass === 1)
		{
			if ((objTmpSize[strProc] || 0) < intIndex_a + 1)
			{
				objTmpSize[strProc] = intIndex_a + 1;
			}
			return intIndex_a;
		}

		return (objTmpBase[strProc] || 0) + intIndex_a;
	}

	// after pass 1: each procedure's first temp slot. A call made while slots 0 .. live-1
	// hold values puts the callee at least live slots above the caller's base. Interrupt
	// Ticks, Interrupt hooks and AddressOf targets can run at any point, so they (and what
	// they call) go above everything else.
	// pages: a procedure called from code in a page it is in too gets the local entry check
	function decideLocalCalls()
	{
		arrScanProcCalls.forEach(function(objCall_a)
		{
			var objFrom = objEl[objCall_a.from];
			var objTo = objEl[objCall_a.to];
			var arrFrom = null;
			var arrTo = null;

			if (!objTo)
			{
				return;
			}
			arrTo = objClassPages[objTo.module];
			if (!arrTo || (arrTo.length === 0))
			{
				return;			// callee not in a page: nothing to decide
			}
			if (objCall_a.root || !objFrom)
			{
				objFarCalled[objCall_a.to] = true;		// main / Tick / hook / AddressOf (root): far
				return;
			}
			arrFrom = objClassPages[objFrom.module];
			if (!arrFrom || (arrFrom.length === 0))
			{
				objFarCalled[objCall_a.to] = true;		// caller not in a page (main-RAM class): far
				return;
			}
			// the caller may be copied into several pages: the call is local from a copy whose page
			// also holds the callee, and far from a copy whose page does not. Mark both as they apply,
			// so a callee reached locally from one copy but far from another keeps its main stub.
			if (arrFrom.some(function(str_a) { return arrTo.indexOf(str_a) > -1; }))
			{
				objLocalCalled[objCall_a.to] = true;
			}
			if (arrFrom.some(function(str_a) { return arrTo.indexOf(str_a) === -1; }))
			{
				objFarCalled[objCall_a.to] = true;
			}
		});
	}

	function decideTempBases()
	{
		var intRound = 0;
		var blnChanged = true;
		var intTop = 0;
		var strKey = '';

		objTmpBase = {};
		function raise(objCall_a, intFrom_a)
		{
			var intNew = intFrom_a + (objCall_a.live || 0);

			if ((objTmpBase[objCall_a.to] || 0) < intNew)
			{
				objTmpBase[objCall_a.to] = intNew;
				blnChanged = true;
			}
		}
		while (blnChanged && (intRound < 64))
		{
			blnChanged = false;
			intRound++;
			arrScanProcCalls.forEach(function(objCall_a)
			{
				if (!objCall_a.root)
				{
					raise(objCall_a, objTmpBase[objCall_a.from] || 0);
				}
			});
		}
		for (strKey in objTmpSize)
		{
			if (objTmpSize.hasOwnProperty(strKey) && ((objTmpBase[strKey] || 0) + objTmpSize[strKey] > intTop))
			{
				intTop = (objTmpBase[strKey] || 0) + objTmpSize[strKey];
			}
		}
		blnChanged = true;
		intRound = 0;
		while (blnChanged && (intRound < 64))
		{
			blnChanged = false;
			intRound++;
			arrScanProcCalls.forEach(function(objCall_a)
			{
				if (objCall_a.root)
				{
					raise({ to: objCall_a.to, live: 0 }, intTop);
				}
				else if ((objTmpBase[objCall_a.from] || 0) >= intTop)
				{
					raise(objCall_a, objTmpBase[objCall_a.from] || 0);
				}
			});
		}
	}

	function tmp(intIndex_a)
	{
		var intN = tmpSlot(intIndex_a);

		if (intN > intMaxTemp)
		{
			intMaxTemp = intN;
		}

		return 'tmp' + intN;
	}

	function stmp(intIndex_a)
	{
		var intN = tmpSlot(intIndex_a);

		if (intN > intMaxSTemp)
		{
			intMaxSTemp = intN;
		}

		return 'stmp' + intN;
	}

	function ltmp(intIndex_a)
	{
		var intN = tmpSlot(intIndex_a);

		if (intN > intMaxLTemp)
		{
			intMaxLTemp = intN;
		}

		return 'ltmp' + intN;
	}

	// a Long literal as the address of 4 bytes holding it
	function llitLabel(int_a)
	{
		var intValue = int_a | 0;
		var strLabel = 'llit_' + ((intValue < 0) ? ('m' + (-intValue)) : intValue);

		if (objLits[strLabel] === undefined)
		{
			objLits[strLabel] = (intValue & 0xffff) + ', ' + ((intValue >>> 16) & 0xffff);
			arrLits.push(strLabel);
		}

		return strLabel;
	}

	function stringLabel(strText_a)
	{
		var strLabel = '';

		if (objStrings['_' + strText_a] === undefined)
		{
			strLabel = 'str' + arrStrings.length;
			objStrings['_' + strText_a] = strLabel;
			arrStrings.push({ label: strLabel, text: strText_a });
		}

		return objStrings['_' + strText_a];
	}

	// a literal number as the address of a word holding it
	function litLabel(int_a)
	{
		var intValue = s16(int_a);
		var strLabel = 'lit_' + ((intValue < 0) ? ('m' + (-intValue)) : intValue);

		if (objLits[strLabel] === undefined)
		{
			objLits[strLabel] = intValue;
			arrLits.push(strLabel);
		}

		return strLabel;
	}

	// "text" token from IFtoPF -> the text
	function tokenText(strToken_a)
	{
		return strToken_a.substr(1, strToken_a.length - 2).replace(/\\s/g, ' ').replace(/""/g, '"');
	}

	function textToBytes(str_a)
	{
		var arrResult = [];
		var intI = 0;

		for (intI = 0; intI < str_a.length; intI++)
		{
			arrResult.push(str_a.charCodeAt(intI) & 0xff);
		}

		return arrResult;
	}

	// db line from byte codes: printable runs in quotes, the rest as numbers - 96 bytes a line at
	// most (sjasmplus takes 128 in one DB): a longer string goes on as more db lines
	function dbText(arrBytes_a)
	{
		var arrLines = [];
		var arrParts = [];
		var intI = 0;
		var intCode = 0;
		var intCount = 0;
		var strRun = '';

		for (intI = 0; intI < arrBytes_a.length; intI++)
		{
			intCode = arrBytes_a[intI];
			if (intCount === 96)
			{
				if (strRun.length > 0)
				{
					arrParts.push('"' + strRun + '"');
					strRun = '';
				}
				arrLines.push('db ' + arrParts.join(', '));
				arrParts = [];
				intCount = 0;
			}
			if ((intCode >= 32) && (intCode <= 126) && (intCode !== 34) && (intCode !== 92))
			{
				strRun += String.fromCharCode(intCode);
			}
			else
			{
				if (strRun.length > 0)
				{
					arrParts.push('"' + strRun + '"');
					strRun = '';
				}
				arrParts.push(String(intCode));
			}
			intCount++;
		}
		if (strRun.length > 0)
		{
			arrParts.push('"' + strRun + '"');
		}
		arrLines.push('db ' + arrParts.join(', '));

		return arrLines.join('\n\t\t\t');
	}

	// ------------------------------------------------------------
	// output
	// ------------------------------------------------------------

	function argText(obj_a)
	{
		if (typeof obj_a === 'string')
		{
			return obj_a;
		}
		if (typeof obj_a === 'number')
		{
			return String(obj_a);
		}
		if (obj_a.k === 'l')
		{
			return String(obj_a.v);
		}

		return obj_a.n;
	}

	function emit(strKeyword_a, arrArgs_a)
	{
		var arrArgs = [];
		var intI = 0;
		var arrMatch = null;
		var objTarget = null;

		for (intI = 0; intI < arrArgs_a.length; intI++)
		{
			arrArgs.push(argText(arrArgs_a[intI]));
		}
		arrOut.push({ t: 'kw', kw: strKeyword_a, args: arrArgs, mode: kwMode() });
	}

	// a word that is already the right name for the mode (stubs, turbo keywords)
	function emitRaw(strName_a, arrArgs_a, blnTerm_a)
	{
		var arrArgs = [];
		var intI = 0;

		for (intI = 0; intI < arrArgs_a.length; intI++)
		{
			arrArgs.push(argText(arrArgs_a[intI]));
		}
		arrOut.push({ t: 'stub', name: strName_a, args: arrArgs, term: !!blnTerm_a, mode: kwMode() });
	}

	// a procedure's return: its return stub (p_x_r), or with Option CompactCalls the shared one
	// with the position word's address after it (dw ntc_pret, p_x_rs)
	function rsBody(objPlaced_a)
	{
		return (typeof objPlaced_a === 'object') ? objPlaced_a.body : objPlaced_a;		// (a string: the body; an object: body + the locals block)
	}

	function emitReturn(objProc_a)
	{
		var strBody = procLabel(objProc_a, kwMode());
		var strRs = procBase(objProc_a) + '_rs';

		if (objRetCompact[strBody] === true)
		{
			arrOut.push({ t: 'stub', name: 'ntc_pret' + ((kwMode() === 'n') ? '_n' : ''), args: [strRs], term: true, mode: kwMode() });
			return;
		}
		emitRaw(strBody + '_r', [], true);
	}

	function emitLabel(str_a)
	{
		arrOut.push({ t: 'label', name: str_a });
		if (intPass === 2)
		{
			objLabelMode[str_a] = kwMode();
		}
	}

	function emitComment(str_a)
	{
		arrOut.push({ t: 'comment', text: str_a });
	}

	// inline ZOSCII text: kw_printzoscii then one glyph word per char, 0 ends it
	function emitZoscii(arrBytes_a)
	{
		var arrCodes = [];
		var intCode = 0;
		var intI = 0;
		var strText = '';

		if (objPlat.text === 'byte')
		{
			// a byte text platform: the text goes in the string pool, a new
			// line is kw_printnl
			for (intI = 0; intI <= arrBytes_a.length; intI++)
			{
				intCode = (intI < arrBytes_a.length) ? arrBytes_a[intI] : -2;
				if ((intCode === 13) || (intCode === 10) || (intCode === -2))
				{
					if (strText.length > 0)
					{
						emit('kw_printstrvar', [stringLabel(strText)]);
						strText = '';
					}
					if ((intCode === 13) && (arrBytes_a[intI + 1] === 10))
					{
						intI++;
					}
					if (intCode !== -2)
					{
						emit('kw_printnl', []);
					}
				}
				else
				{
					strText += String.fromCharCode(((intCode < 32) || (intCode === 127)) ? 63 : intCode);	// (128-255 kept: a code page's letters - KOI8-R, Latin-1; dbText writes them as numbers)
				}
			}
			return;
		}

		emit('kw_printzoscii', []);
		for (intI = 0; intI < arrBytes_a.length; intI++)
		{
			intCode = arrBytes_a[intI];
			if ((intCode === 13) || (intCode === 10))
			{
				if ((intCode === 13) && (arrBytes_a[intI + 1] === 10))
				{
					intI++;
				}
				arrCodes.push(-1);		// newline word
			}
			else
			{
				if ((intCode < 32) || (intCode > 126))
				{
					intCode = 63;		// '?'
				}
				objGlyphs[intCode] = true;
				arrCodes.push(intCode);
			}
		}
		arrOut.push({ t: 'zw', bytes: arrCodes });
	}

	function glyphLabel(intCode_a)
	{
		var strHex = intCode_a.toString(16).toUpperCase();

		return 'glyph_' + ((strHex.length < 2) ? '0' : '') + strHex;
	}

	// ------------------------------------------------------------
	// labels (user labels are per procedure)
	// ------------------------------------------------------------

	function procPart()
	{
		var objProc = (strProc.length > 0) ? objEl[strProc] : null;

		return (objProc !== null) ? (procBase(objProc).substr(2) + '_') : '';
	}

	// base label (without the copy suffix) of a label / line number
	function baseLabel(str_a)
	{
		if (/^\d+$/.test(str_a))
		{
			return 'ln_' + procPart() + parseInt(str_a, 10);
		}
		if (/^[a-z_]\w*$/i.test(str_a))
		{
			return 'lbl_' + procPart() + str_a.toLowerCase();
		}

		return '';
	}

	function targetLabel(str_a, strKind_a)
	{
		var strResult = baseLabel(str_a);

		if (strResult.length > 0)
		{
			arrLabelRefs.push({ label: strResult, line: intLine, file: strFile });
			if (intPass === 1)
			{
				if (strKind_a === 'gosub')
				{
					arrScanCalls.push({ label: strResult, line: intLine, proc: strProc, file: strFile });
				}
				else
				{
					arrScanJumps.push({ label: strResult, line: intLine, proc: strProc, file: strFile });
				}
			}
			else
			{
				arrGotoRefs.push({ label: strResult + strCopy, mode: kwMode(), line: intLine, file: strFile });
			}
			return strResult;
		}

		error('bad label: ' + str_a);
		return 'ntc_badlabel';
	}

	function declareLabel(strBase_a)
	{
		if (intPass === 1)
		{
			if (objLabels[strBase_a] !== undefined)
			{
				errorAlways('label used twice: ' + strBase_a.replace(/^(ln|lbl)_/, '').replace(/^\w+?_(?=\w)/, '') + ' (also line ' + objLabels[strBase_a] + ')');
			}
			else
			{
				objLabels[strBase_a] = intLine;
			}
			objScanFallIn[strBase_a] = (!blnLastTransfer) || (arrCtl.length > 0);
		}
		emitLabel(strBase_a + strCopy);
	}

	// ------------------------------------------------------------
	// expressions
	// operand: { k: 'l', v: n }	literal number
	//			{ k: 'v', n: label }	number variable (16 bit word at label)
	//			{ k: 's', n: label }	string (address of 0 terminated text)
	//			{ k: 'f' }			compare result in the Z flag
	// .el = the element of a plain variable, .done = already in the target
	// ------------------------------------------------------------

	// .raw keeps 32768..65535 for when the literal is used as a Long
	function lit(int_a)
	{
		var objResult = { k: 'l', v: s16(int_a) };

		if ((objResult.v !== int_a) && (int_a >= 0) && (int_a <= 65535))
		{
			objResult.raw = int_a;
		}

		return objResult;
	}

	// a number: Integer literal when it fits 16 bits, else a Long literal
	// { k: 'd', n: llit label, lv: value }
	function numLit(int_a)
	{
		var intValue = 0;

		if ((int_a >= -32768) && (int_a <= 65535))
		{
			return lit(int_a);
		}
		intValue = int_a | 0;

		return { k: 'd', n: llitLabel(intValue), lv: intValue };
	}

	// a number token: 1000& / &HFFFF& are Long whatever the size
	function numToken(strToken_a, int_a)
	{
		if (strToken_a.substr(strToken_a.length - 1) === '&')
		{
			return { k: 'd', n: llitLabel(int_a), lv: int_a | 0 };
		}

		return numLit(int_a);
	}

	// a value known now (Integer or Long literal)
	function isConstNum(objOp_a)
	{
		return (objOp_a.k === 'l') || ((objOp_a.k === 'd') && (objOp_a.lv !== undefined));
	}

	function constNum(objOp_a)
	{
		if (objOp_a.k === 'l')
		{
			return (objOp_a.raw !== undefined) ? objOp_a.raw : objOp_a.v;
		}

		return objOp_a.lv;
	}

	// whole number power, wrapping like the keywords (16 or 32 bit); exp < 0 gives 0
	function powInt(intA_a, intB_a, bln32_a)
	{
		var intResult = 1;
		var intI = 0;

		if (intB_a < 0)
		{
			return 0;
		}
		for (intI = 0; (intI < intB_a) && (intI < 64); intI++)
		{
			intResult = bln32_a ? mul32(intResult, intA_a) : s16(intResult * intA_a);
		}
		if (intB_a >= 64)
		{
			// past 64 steps the value has settled for 0, 1, -1 and wrapped to 0 otherwise
			intResult = (intA_a === 0) ? 0 : ((intA_a === 1) ? 1 : ((intA_a === -1) ? ((intB_a % 2 === 0) ? 1 : -1) : 0));
		}

		return intResult;
	}

	function mul32(intA_a, intB_a)
	{
		var intAh = (intA_a >>> 16) & 0xffff;
		var intAl = intA_a & 0xffff;
		var intBh = (intB_a >>> 16) & 0xffff;
		var intBl = intB_a & 0xffff;

		return ((intAl * intBl) + (((intAh * intBl + intAl * intBh) << 16) >>> 0)) | 0;
	}

	// 32 bit version of fold
	function fold32(strOp_a, intA_a, intB_a)
	{
		var intA = intA_a | 0;
		var intB = intB_a | 0;

		switch (strOp_a)
		{
			case '+': return (intA + intB) | 0;
			case '-': return (intA - intB) | 0;
			case '*': return mul32(intA, intB);
			case '^': return powInt(intA, intB, true);
			case '/':
			case '\\': return (intB === 0) ? 0 : (trunc(intA / intB) | 0);
			case 'MOD': return (intB === 0) ? intA : ((intA - trunc(intA / intB) * intB) | 0);
			case 'AND': return intA & intB;
			case 'OR': return intA | intB;
			case 'XOR': return intA ^ intB;
			case '=': return (intA === intB) ? -1 : 0;
			case '<>': return (intA !== intB) ? -1 : 0;
			case '<': return (intA < intB) ? -1 : 0;
			case '<=': return (intA <= intB) ? -1 : 0;
			case '>': return (intA > intB) ? -1 : 0;
			case '>=': return (intA >= intB) ? -1 : 0;
			default: return 0;
		}
	}

	// is this label (maybe with +n) a Long or Long array
	function isLongLabel(strLabel_a)
	{
		var strBase = String(strLabel_a).replace(/[+-]\d+$/, '');

		if (/^(ltmp\d+|llit_m?\d+)$/.test(strBase))
		{
			return true;
		}

		return ((objDecl[strBase] !== undefined) && ((objDecl[strBase].kind === 'long') || (objDecl[strBase].kind === 'larr')));
	}

	function longTarget(strTarget_a)
	{
		return (strTarget_a && isLongLabel(strTarget_a)) ? strTarget_a : null;
	}

	// address of a Long for an operand: an Integer is widened into ltmp slot
	function longAddr(objOp_a, intSlot_a)
	{
		var strAddr = '';

		if (objOp_a.k === 'd')
		{
			return objOp_a.n;
		}
		if (objOp_a.k === 'l')
		{
			return llitLabel(constNum(objOp_a));
		}
		if (objOp_a.k === 's')
		{
			emit('kw_l_val', [objOp_a.n, ltmp(intSlot_a)]);		// VB turns text into a number
			return ltmp(intSlot_a);
		}
		strAddr = numAddr(objOp_a, intSlot_a);
		emit('kw_l_itol', [strAddr, ltmp(intSlot_a)]);

		return ltmp(intSlot_a);
	}

	function vr(str_a)
	{
		return { k: 'v', n: str_a };
	}

	function sv(str_a)
	{
		return { k: 's', n: str_a };
	}

	// is this label (maybe with +n) a string buffer
	function isStrLabel(strLabel_a)
	{
		var strBase = String(strLabel_a).replace(/[+-]\d+$/, '');

		if (/^stmp\d+$/.test(strBase))
		{
			return true;
		}

		return ((objDecl[strBase] !== undefined) && ((objDecl[strBase].kind === 'str') || (objDecl[strBase].kind === 'strfix') || (objDecl[strBase].kind === 'sarr')));
	}

	function numTarget(strTarget_a)
	{
		return (strTarget_a && !isStrLabel(strTarget_a) && !isLongLabel(strTarget_a)) ? strTarget_a : null;
	}

	// a string function may write straight into the target only when it is a
	// whole string variable (not an array element) as long as the longest string:
	// the library cuts at NTC_STRMAX, so nothing can run past it
	function strTarget(strTarget_a)
	{
		return (strScalar(strTarget_a) && (objDecl[strTarget_a].size >= intStrMax) && (objDecl[strTarget_a].kind === 'str')) ? strTarget_a : null;
	}

	// a whole string variable (has its capacity byte), not an array element
	function strScalar(strLabel_a)
	{
		return !!strLabel_a && (objDecl[strLabel_a] !== undefined) && ((objDecl[strLabel_a].kind === 'str') || (objDecl[strLabel_a].kind === 'strfix'));
	}

	// store a string: a whole variable through kw_strcpy (it cuts at the variable's
	// capacity byte), an array element through kw_strcpyn with the element's capacity
	function storeStr(strDest_a, strSrc_a)
	{
		var strBase = String(strDest_a).replace(/[+-]\d+$/, '');

		if (strDest_a === strSrc_a)
		{
			return;
		}
		if ((objDecl[strBase] !== undefined) && (objDecl[strBase].kind === 'sarr'))
		{
			emit('kw_strcpyn', [strDest_a, strSrc_a, (objDecl[strBase].stride || 41) - 1]);
			return;
		}
		emit('kw_strcpy', [strDest_a, strSrc_a]);
	}

	// flags on the value stack must become a var before anything else runs
	function materialize(arrStack_a, intBase_a)
	{
		var intI = 0;
		var strTemp = '';

		for (intI = 0; intI < arrStack_a.length; intI++)
		{
			if (arrStack_a[intI].k === 'f')
			{
				strTemp = tmp(intBase_a + intI);
				emit('kw_ftov', [strTemp]);
				arrStack_a[intI] = vr(strTemp);
			}
		}
	}

	function parseNumber(str_a)
	{
		var arrMatch = null;
		var intResult = NaN;

		if (/^\d+$/.test(str_a))
		{
			intResult = parseInt(str_a, 10);
		}
		else if ((arrMatch = str_a.match(/^&H([0-9A-F]+)&?$/i)) || (arrMatch = str_a.match(/^#([0-9A-F]+)$/i)))
		{
			intResult = parseInt(arrMatch[1], 16);
		}
		else if ((arrMatch = str_a.match(/^&X([01]+)$/i)))
		{
			intResult = parseInt(arrMatch[1], 2);
		}
		else if ((arrMatch = str_a.match(/^&O([0-7]+)$/i)))
		{
			intResult = parseInt(arrMatch[1], 8);
		}
		else if ((arrMatch = str_a.match(/^&([0-9A-F]+)$/i)))
		{
			intResult = parseInt(arrMatch[1], 16);
		}
		else if ((arrMatch = str_a.match(/^(\d+)[%&]$/)))
		{
			intResult = parseInt(arrMatch[1], 10);
		}

		return intResult;
	}

	// constant value: lit / { k: 'str', text } / null (not constant)
	function constValue(objConst_a)
	{
		var objResult = null;
		var strSaveModule = strModule;
		var strSaveProc = strProc;

		if (objConstCache[objConst_a.full] !== undefined)
		{
			return objConstCache[objConst_a.full];
		}
		objConstCache[objConst_a.full] = lit(0);	// cycle guard
		strModule = objConst_a.module;
		strProc = objConst_a.proc || '';
		objResult = evalConst(objConst_a.value);
		strModule = strSaveModule;
		strProc = strSaveProc;
		if (objResult === null)
		{
			error('Const ' + objConst_a.id + ' is not a constant value');
			objResult = lit(0);
		}
		objConstCache[objConst_a.full] = objResult;

		return objResult;
	}

	// compile time value of an expression with numbers, strings and consts
	function evalConst(strExpr_a)
	{
		var arrStack = [];
		var arrTokens = IFtoPF(trim(strExpr_a), []).split(' ');
		var intI = 0;
		var intValue = 0;
		var objA = null;
		var objB = null;
		var objEl_ = null;
		var strToken = '';

		for (intI = 0; intI < arrTokens.length; intI++)
		{
			strToken = arrTokens[intI];
			if (strToken.length === 0)
			{
				continue;
			}
			if (strToken.substr(0, 1) === '"')
			{
				arrStack.push({ k: 'str', text: tokenText(strToken) });
			}
			else if (BINARY[strToken] !== undefined)
			{
				objB = arrStack.pop();
				objA = arrStack.pop();
				if ((objA === undefined) || (objB === undefined))
				{
					return null;
				}
				if ((objA.k === 'str') || (objB.k === 'str'))
				{
					if ((strToken === '&') || (strToken === '+'))
					{
						arrStack.push({ k: 'str', text: ((objA.k === 'str') ? objA.text : String(constNum(objA))) + ((objB.k === 'str') ? objB.text : String(constNum(objB))) });
					}
					else
					{
						return null;
					}
				}
				else if (strToken === '&')
				{
					arrStack.push({ k: 'str', text: String(constNum(objA)) + String(constNum(objB)) });
				}
				else if ((objA.k === 'd') || (objB.k === 'd'))
				{
					arrStack.push(numLit(fold32(strToken, constNum(objA), constNum(objB))));
				}
				else
				{
					arrStack.push(lit(fold(strToken, objA.v, objB.v)));
				}
			}
			else if ((strToken === 'NEG') || (strToken === 'NOT'))
			{
				objA = arrStack.pop();
				if ((objA === undefined) || !isConstNum(objA))
				{
					return null;
				}
				if (objA.k === 'd')
				{
					arrStack.push(numLit((strToken === 'NEG') ? ((-objA.lv) | 0) : ~objA.lv));
				}
				else if ((strToken === 'NEG') && (objA.raw !== undefined))
				{
					arrStack.push(numLit(-objA.raw));
				}
				else
				{
					arrStack.push(lit((strToken === 'NEG') ? -objA.v : ~objA.v));
				}
			}
			else if (strToken.indexOf('@') > -1)
			{
				return null;
			}
			else
			{
				intValue = parseNumber(strToken);
				if (!isNaN(intValue))
				{
					arrStack.push(numToken(strToken, intValue));
				}
				else if (strToken.toUpperCase() === 'TRUE')
				{
					arrStack.push(lit(-1));
				}
				else if (strToken.toUpperCase() === 'FALSE')
				{
					arrStack.push(lit(0));
				}
				else
				{
					objEl_ = resolve(strToken, false, false);
					if ((objEl_ === null) || (objEl_.etype !== 'const'))
					{
						// a #Const's value (the program's, or the compile's own): Const MAXN = TREE_NODES   <--- NEW
						if ((objEl_ === null) && objParse && objParse.defines && (typeof objParse.defines[strToken.toLowerCase()] === 'number'))
						{
							arrStack.push(numLit(objParse.defines[strToken.toLowerCase()]));
							continue;
						}
						return null;
					}
					arrStack.push(constValue(objEl_));
				}
			}
		}

		return (arrStack.length === 1) ? arrStack[0] : null;
	}

	function fold(strOp_a, intA_a, intB_a)
	{
		var intResult = 0;

		switch (strOp_a)
		{
			case '+': intResult = intA_a + intB_a; break;
			case '-': intResult = intA_a - intB_a; break;
			case '*': intResult = s16(intA_a * intB_a); break;
			case '^': intResult = powInt(intA_a, intB_a, false); break;
			case '/':
			case '\\': intResult = (intB_a === 0) ? 0 : trunc(intA_a / intB_a); break;
			case 'MOD': intResult = (intB_a === 0) ? intA_a : intA_a - trunc(intA_a / intB_a) * intB_a; break;
			case 'AND': intResult = intA_a & intB_a; break;
			case 'OR': intResult = intA_a | intB_a; break;
			case 'XOR': intResult = intA_a ^ intB_a; break;
			case '=': intResult = (intA_a === intB_a) ? -1 : 0; break;
			case '<>': intResult = (intA_a !== intB_a) ? -1 : 0; break;
			case '<': intResult = (intA_a < intB_a) ? -1 : 0; break;
			case '<=': intResult = (intA_a <= intB_a) ? -1 : 0; break;
			case '>': intResult = (intA_a > intB_a) ? -1 : 0; break;
			case '>=': intResult = (intA_a >= intB_a) ? -1 : 0; break;
			default: break;
		}

		return s16(intResult);
	}

	// pass 1: note how an undeclared variable is used
	function noteUse(objOp_a, strKind_a)
	{
		if ((intPass === 1) && objOp_a && objOp_a.el && !objOp_a.el.typed)
		{
			if (strKind_a === 's')
			{
				objScanStrUse[objOp_a.el.full] = true;
			}
			else
			{
				objScanNumUse[objOp_a.el.full] = true;
			}
		}
	}

	// address of a number operand (a literal goes through the lit pool)
	function numAddr(objOp_a, intSlot_a)
	{
		var objOp = objOp_a;

		if (objOp.k === 'f')
		{
			emit('kw_ftov', [tmp(intSlot_a)]);
			objOp = vr(tmp(intSlot_a));
		}
		if (objOp.k === 's')
		{
			error('string used where a number is needed');
			return litLabel(0);
		}
		if (objOp.k === 'l')
		{
			return litLabel(objOp.v);
		}
		if (objOp.k === 'd')
		{
			// a Long where an Integer is needed: the low 16 bits
			if (objOp.lv !== undefined)
			{
				return litLabel(objOp.lv);
			}
			emit('kw_l_ltoi', [objOp.n, tmp(intSlot_a)]);
			return tmp(intSlot_a);
		}

		return objOp.n;
	}

	// number operand as a var (literal goes to a temp)
	function numVar(objOp_a, intSlot_a)
	{
		if (objOp_a.k === 'l')
		{
			emitAssignLiteral(objOp_a.v, tmp(intSlot_a));
			return vr(tmp(intSlot_a));
		}
		if (objOp_a.k === 'f')
		{
			emit('kw_ftov', [tmp(intSlot_a)]);
			return vr(tmp(intSlot_a));
		}
		if (objOp_a.k === 's')
		{
			error('string used where a number is needed');
			return vr(tmp(intSlot_a));
		}
		if (objOp_a.k === 'd')
		{
			if (objOp_a.lv !== undefined)
			{
				emitAssignLiteral(s16(objOp_a.lv), tmp(intSlot_a));
			}
			else
			{
				emit('kw_l_ltoi', [objOp_a.n, tmp(intSlot_a)]);
			}
			return vr(tmp(intSlot_a));
		}

		return objOp_a;
	}

	// string operand: a number is turned to text in stmp slot
	function strOf(objOp_a, intSlot_a)
	{
		var strDest = '';

		if (objOp_a.k === 's')
		{
			return objOp_a;
		}
		if (objOp_a.k === 'l')
		{
			return sv(stringLabel(String(constNum(objOp_a))));
		}
		strDest = stmp(intSlot_a);
		if (objOp_a.k === 'd')
		{
			if (objOp_a.lv !== undefined)
			{
				return sv(stringLabel(String(objOp_a.lv)));
			}
			emit('kw_l_cstr', [strDest, objOp_a.n]);
			return sv(strDest);
		}
		emit('kw_strcstr', [strDest, numAddr(objOp_a, intSlot_a)]);

		return sv(strDest);
	}

	function emitCompare(strOp_a, objA_a, objB_a)
	{
		var objA = objA_a;
		var objB = objB_a;
		var objSwap = null;
		var strOp = strOp_a;
		var strKeyword = '';

		if (objA.k === 'l')
		{
			objSwap = objA;
			objA = objB;
			objB = objSwap;
			strOp = FLIP[strOp];
		}

		if ((strOp === '=') || (strOp === '<>'))
		{
			strKeyword = 'kw_cp' + COMPARE[strOp];
		}
		else
		{
			strKeyword = 'kw_scp' + COMPARE[strOp];
		}
		strKeyword += 'v' + ((objB.k === 'l') ? 'l' : 'v');
		emit(strKeyword, [objA, objB]);

		return { k: 'f' };
	}

	// a temp from a deeper slot handed back as this slot's value would be
	// overwritten by the next sub expression, so move it down
	function keepSlot(obj_a, intSlot_a)
	{
		var arrMatch = (obj_a.k === 'v') ? obj_a.n.match(/^tmp(\d+)$/) : null;
		var arrSMatch = (obj_a.k === 's') ? obj_a.n.match(/^stmp(\d+)$/) : null;
		var arrLMatch = (obj_a.k === 'd') ? obj_a.n.match(/^ltmp(\d+)$/) : null;

		if ((arrLMatch !== null) && (parseInt(arrLMatch[1], 10) > intSlot_a))
		{
			emit('kw_l_mov', [obj_a.n, ltmp(intSlot_a)]);
			return { k: 'd', n: ltmp(intSlot_a) };
		}
		if ((arrMatch !== null) && (parseInt(arrMatch[1], 10) > intSlot_a))
		{
			emit('kw_vtov', [obj_a, tmp(intSlot_a)]);
			return vr(tmp(intSlot_a));
		}
		if ((arrSMatch !== null) && (parseInt(arrSMatch[1], 10) > intSlot_a))
		{
			emit('kw_strcpy', [stmp(intSlot_a), obj_a.n]);
			return sv(stmp(intSlot_a));
		}

		return obj_a;
	}

	// Option Compare Text: a string compared in this module goes through UCase$ first
	function foldStr(objOp_a, intSlot_a)
	{
		if ((objCompareText[strModule] !== true) || (objOp_a.k !== 's'))
		{
			return objOp_a;
		}
		emit('kw_strucase', [stmp(intSlot_a), objOp_a.n]);

		return sv(stmp(intSlot_a));
	}

	// string & string (or + with a string)
	function concat(objA_a, objB_a, intDest_a, strTarget_a)
	{
		var objA = strOf(objA_a, intDest_a);
		var objB = strOf(objB_a, intDest_a + 1);
		var strDest = strScalar(strTarget_a) ? strTarget_a : stmp(intDest_a);

		// the right side is the target: build in a temp first
		if (objB.n === strDest)
		{
			strDest = stmp(intDest_a);
		}
		if (objA.n !== strDest)
		{
			emit('kw_strcpy', [strDest, objA.n]);
		}
		emit('kw_strcat', [strDest, objB.n]);

		return { k: 's', n: strDest, done: (strDest === strTarget_a) };
	}

	function binaryOp(strOp_a, objA_a, objB_a, intDest_a, strTarget_a)
	{
		var objA = objA_a;
		var objB = objB_a;
		var objSwap = null;
		var objResult = null;
		var strDest = '';

		// strings
		if ((objA.k === 's') || (objB.k === 's') || (strOp_a === '&'))
		{
			if ((strOp_a === '&') || (strOp_a === '+'))
			{
				if (isConstNum(objA) && isConstNum(objB))
				{
					return sv(stringLabel(String(constNum(objA)) + String(constNum(objB))));
				}
				noteUse(objA, 's');
				noteUse(objB, 's');
				return concat(objA, objB, intDest_a, strTarget_a);		// concat cuts at a variable's capacity
			}
			if (strOp_a === 'LIKE')
			{
				if ((objA.k !== 's') || (objB.k !== 's'))
				{
					error('Like needs strings');
					return lit(0);
				}
				objA = foldStr(objA, intDest_a);
				objB = foldStr(objB, intDest_a + 1);
				emit('kw_strlike', [objA.n, objB.n]);
				if (numTarget(strTarget_a))
				{
					emit('kw_ftov', [strTarget_a]);
					return { k: 'v', n: strTarget_a, done: true };
				}
				return { k: 'f' };
			}
			if (COMPARE[strOp_a] !== undefined)
			{
				if ((objA.k !== 's') || (objB.k !== 's'))
				{
					noteUse(objA, 's');
					noteUse(objB, 's');
					error('string compared with a number');
					return lit(0);
				}
				objA = foldStr(objA, intDest_a);
				objB = foldStr(objB, intDest_a + 1);
				emit('kw_strcmp' + COMPARE[strOp_a], [objA.n, objB.n]);
				if (numTarget(strTarget_a))
				{
					emit('kw_ftov', [strTarget_a]);
					return { k: 'v', n: strTarget_a, done: true };
				}
				return { k: 'f' };
			}
			error('string used in a number expression');
			return lit(0);
		}

		noteUse(objA, 'n');
		noteUse(objB, 'n');
		if (strOp_a === 'LIKE')
		{
			error('Like needs strings');
			return lit(0);
		}

		// a Long on either side: 32 bit
		if ((objA.k === 'd') || (objB.k === 'd'))
		{
			return longBinary(strOp_a, objA, objB, intDest_a, strTarget_a);
		}

		// both literal - work it out now
		if ((objA.k === 'l') && (objB.k === 'l'))
		{
			return lit(fold(strOp_a, objA.v, objB.v));
		}

		if (COMPARE[strOp_a] !== undefined)
		{
			emitCompare(strOp_a, objA, objB);
			if (numTarget(strTarget_a))
			{
				emit('kw_ftov', [strTarget_a]);
				return { k: 'v', n: strTarget_a, done: true };
			}
			return { k: 'f' };
		}

		// literal second for things that don't care about order
		if ((objA.k === 'l') && ((strOp_a === '+') || (strOp_a === '*') || (strOp_a === 'AND') || (strOp_a === 'OR') || (strOp_a === 'XOR')))
		{
			objSwap = objA;
			objA = objB;
			objB = objSwap;
		}

		// things that need no code
		if (objB.k === 'l')
		{
			if (((strOp_a === '+') || (strOp_a === '-') || (strOp_a === 'OR') || (strOp_a === 'XOR')) && (objB.v === 0))
			{
				return keepSlot(objA, intDest_a);
			}
			if (((strOp_a === '*') || (strOp_a === '/') || (strOp_a === '\\')) && (objB.v === 1))
			{
				return keepSlot(objA, intDest_a);
			}
			if ((strOp_a === 'AND') && (objB.v === -1))
			{
				return keepSlot(objA, intDest_a);
			}
			if (((strOp_a === '*') || (strOp_a === 'AND')) && (objB.v === 0))
			{
				return lit(0);
			}
		}

		strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intDest_a);

		switch (strOp_a)
		{
			case '+':
			case '-':
				if (objB.k === 'l')
				{
					objB = lit((strOp_a === '-') ? -objB.v : objB.v);
					if ((objB.v === 1) && (objA.n === strDest))
					{
						emit('kw_inc', [strDest]);
					}
					else if ((objB.v === -1) && (objA.n === strDest))
					{
						emit('kw_dec', [strDest]);
					}
					else
					{
						emit('kw_addl', [objA, objB, strDest]);
					}
				}
				else if (strOp_a === '+')
				{
					emit('kw_add', [objA, objB, strDest]);
				}
				else if (objA.k === 'l')
				{
					emit('kw_sublv', [objA, objB, strDest]);
				}
				else
				{
					emit('kw_subvv', [objA, objB, strDest]);
				}
				break;

			case '*':
				if ((objB.k === 'l') && (objB.v === 2))
				{
					emit('kw_2x', [objA, strDest]);
				}
				else if ((objB.k === 'l') && (objB.v === 4))
				{
					emit('kw_4x', [objA, strDest]);
				}
				else
				{
					emit((objB.k === 'l') ? 'kw_mulvl' : 'kw_mulvv', [objA, objB, strDest]);
				}
				break;

			case '/':
			case '\\':
			case 'MOD':
				emit(((strOp_a === 'MOD') ? 'kw_mod' : 'kw_div') + objA.k + objB.k, [objA, objB, strDest]);
				break;

			case '^':
				emit('kw_pow', [numAddr(objA, intDest_a), numAddr(objB, intDest_a + 1), strDest]);
				break;

			case 'AND':
			case 'OR':
			case 'XOR':
				emit('kw_' + strOp_a.toLowerCase() + 'v' + objB.k, [objA, objB, strDest]);
				break;

			default:
				error('operator not supported: ' + strOp_a);
				break;
		}

		objResult = vr(strDest);
		objResult.done = (strDest === strTarget_a);

		return objResult;
	}

	// Long operation: every argument is an address, an Integer side is widened
	function longBinary(strOp_a, objA_a, objB_a, intDest_a, strTarget_a)
	{
		var objNames = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '\\': 'div', 'MOD': 'mod', 'AND': 'and', 'OR': 'or', 'XOR': 'xor', '^': 'pow' };
		var strA = '';
		var strB = '';
		var strDest = '';

		if (isConstNum(objA_a) && isConstNum(objB_a))
		{
			return numLit(fold32(strOp_a, constNum(objA_a), constNum(objB_a)));
		}
		strA = longAddr(objA_a, intDest_a);
		strB = longAddr(objB_a, intDest_a + 1);

		if (COMPARE[strOp_a] !== undefined)
		{
			emit('kw_l_cp' + COMPARE[strOp_a], [strA, strB]);
			if (numTarget(strTarget_a))
			{
				emit('kw_ftov', [strTarget_a]);
				return { k: 'v', n: strTarget_a, done: true };
			}
			return { k: 'f' };
		}
		if (objNames[strOp_a] === undefined)
		{
			error('operator not supported: ' + strOp_a);
			return lit(0);
		}
		strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intDest_a);
		emit('kw_l_' + objNames[strOp_a], [strA, strB, strDest]);

		return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
	}

	function unaryOp(strOp_a, objA_a, intDest_a, strTarget_a)
	{
		var objA = objA_a;
		var objResult = null;
		var strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intDest_a);

		if (objA.k === 's')
		{
			error('string used in a number expression');
			return lit(0);
		}
		noteUse(objA, 'n');
		if (objA.k === 'd')
		{
			if (objA.lv !== undefined)
			{
				return numLit((strOp_a === 'NEG') ? ((-objA.lv) | 0) : ~objA.lv);
			}
			strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intDest_a);
			emit((strOp_a === 'NEG') ? 'kw_l_neg' : 'kw_l_not', [objA.n, strDest]);
			return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
		}
		if (objA.k === 'l')
		{
			if ((strOp_a === 'NEG') && (objA.raw !== undefined))
			{
				return numLit(-objA.raw);		// -40000 is a Long
			}
			return lit((strOp_a === 'NEG') ? -objA.v : ~objA.v);
		}
		emit((strOp_a === 'NEG') ? 'kw_negv' : 'kw_notv', [objA, strDest]);
		objResult = vr(strDest);
		objResult.done = (strDest === strTarget_a);

		return objResult;
	}

	// ------------------------------------------------------------
	// arrays
	// ------------------------------------------------------------

	// an array parameter: a(), reached through a descriptor
	function isParamArray(objEl_a)
	{
		return (objEl_a !== null) && (objEl_a.etype === 'array') && (objEl_a.index !== undefined) && (objEl_a.scope === 'local');
	}

	// an array of Byte: 1 byte per element (scalar Byte variables stay 16 bit)
	function isByteArray(objEl_a)
	{
		return (objEl_a.etype === 'array') && (objEl_a.datatype === 'byte');
	}

	// a dynamic array: Dim a() then ReDim a(n) - reached through a descriptor too
	function isDynArray(objEl_a)
	{
		return (objEl_a !== null) && (objEl_a.etype === 'array') && (objEl_a.index === undefined) && (objEl_a.dims !== null) && (objEl_a.dims !== undefined) && (objEl_a.dims.length === 0);
	}

	// an array reached through a descriptor (parameter or dynamic)
	function isDescArray(objEl_a)
	{
		return isParamArray(objEl_a) || isDynArray(objEl_a);
	}

	function elementSize(objEl_a)
	{
		var strType = typeOfEl(objEl_a);

		if (isByteArray(objEl_a))
		{
			return 1;
		}

		return (strType === 'str') ? (strCap(objEl_a) + 1) : ((strType === 'long') ? 4 : 2);
	}

	// the array parameter's own descriptor (filled by the call stub)
	function descLabel(objEl_a)
	{
		return declare(labelOf(objEl_a, 'pa_'), 'desc', 0);
	}

	// address of a descriptor for an array argument
	function arrayDesc(objEl_a)
	{
		var arrDims = null;
		var strLabel = '';

		if (isDescArray(objEl_a))
		{
			return descLabel(objEl_a);
		}
		arrDims = dimsOf(objEl_a);
		if (arrDims.length > 2)
		{
			error('only 1 and 2 dimension arrays can be passed: ' + objEl_a.id);
		}
		strLabel = 'ad_' + arrayLabel(objEl_a);
		if (objDecl[strLabel] === undefined)
		{
			declare(strLabel, 'adesc', 0);
			objDecl[strLabel].words = (arrDims.length > 1) ?
				[arrayLabel(objEl_a), arrDims[0].lo, arrDims[1].lo, arrDims[0].n, arrDims[1].n, elementSize(objEl_a)] :
				[arrayLabel(objEl_a), arrDims[0].lo, 0, arrDims[0].n, 1, elementSize(objEl_a)];
		}

		return strLabel;
	}

	// [{ lo, n }] for each dimension
	function dimsOf(objArray_a)
	{
		var arrResult = [];
		var arrTo = null;
		var intBase = objBase[objArray_a.module] || 0;
		var intI = 0;
		var objHi = null;
		var objLo = null;
		var strSaveModule = strModule;
		var strSaveProc = strProc;

		if (objArray_a.dimcache !== undefined)
		{
			return objArray_a.dimcache;
		}
		strModule = objArray_a.module;
		strProc = objArray_a.proc || '';
		for (intI = 0; intI < objArray_a.dims.length; intI++)
		{
			arrTo = objArray_a.dims[intI].toLowerCase().split(/\s+to\s+/);
			objLo = (arrTo.length > 1) ? evalConst(arrTo[0]) : lit(intBase);
			objHi = evalConst(arrTo[arrTo.length - 1]);
			if ((objLo === null) || (objHi === null) || (objLo.k !== 'l') || (objHi.k !== 'l') || (objHi.v < objLo.v))
			{
				error('array size must be a constant: ' + objArray_a.id);
				objLo = lit(0);
				objHi = lit(0);
			}
			arrResult.push({ lo: objLo.v, n: objHi.v - objLo.v + 1 });
		}
		strModule = strSaveModule;
		strProc = strSaveProc;
		if (arrResult.length === 0)
		{
			error('dynamic arrays are not supported: ' + objArray_a.id);
			arrResult.push({ lo: 0, n: 1 });
		}
		objArray_a.dimcache = arrResult;

		return arrResult;
	}

	function arrayLabel(objArray_a)
	{
		var arrDims = dimsOf(objArray_a);
		var intCount = 1;
		var intI = 0;
		var strLabel = labelOf(objArray_a, 'arr_');

		for (intI = 0; intI < arrDims.length; intI++)
		{
			intCount *= arrDims[intI].n;
		}
		declare(strLabel, (typeOfEl(objArray_a) === 'str') ? 'sarr' : ((typeOfEl(objArray_a) === 'long') ? 'larr' : (isByteArray(objArray_a) ? 'barr' : 'arr')), intCount);
		if (typeOfEl(objArray_a) === 'str')
		{
			objDecl[strLabel].stride = elementSize(objArray_a);
		}

		return strLabel;
	}

	function offsetLabel(strLabel_a, intBytes_a)
	{
		if (intBytes_a === 0)
		{
			return strLabel_a;
		}

		return strLabel_a + ((intBytes_a > 0) ? '+' : '-') + Math.abs(intBytes_a);
	}

	// element index operands -> { lit: n } or { v: operand, adjust: n } (element units)
	function arrayIndex(objArray_a, arrIndex_a, intSlot_a)
	{
		var arrDims = dimsOf(objArray_a);
		var intAdjust = 0;
		var intI = 0;
		var intMul = 1;
		var objIndex = null;
		var objPart = null;

		if (arrIndex_a.length !== arrDims.length)
		{
			error(objArray_a.id + ' needs ' + arrDims.length + ' index' + ((arrDims.length > 1) ? 'es' : ''));
			return { lit: 0 };
		}
		for (intI = arrDims.length - 1; intI >= 0; intI--)
		{
			objPart = arrIndex_a[intI];
			if (objPart.k === 's')
			{
				error('string used as an index');
				objPart = lit(0);
			}
			if ((objPart.k === 'f') || (objPart.k === 'd'))
			{
				objPart = (objPart.lv !== undefined) ? lit(objPart.lv) : numVar(objPart, intSlot_a + intI);
			}
			if ((objPart.k === 'l') && ((objPart.v < arrDims[intI].lo) || (objPart.v >= arrDims[intI].lo + arrDims[intI].n)))
			{
				error('index out of range: ' + objArray_a.id + '(' + objPart.v + ')');
			}
			intAdjust += arrDims[intI].lo * intMul;
			if (intMul !== 1)
			{
				objPart = binaryOp('*', objPart, lit(intMul), intSlot_a + intI, null);
			}
			objIndex = (objIndex === null) ? objPart : binaryOp('+', objPart, objIndex, intSlot_a, null);
			intMul *= arrDims[intI].n;
		}
		if (objIndex.k === 'l')
		{
			return { lit: objIndex.v - intAdjust };
		}

		return { v: objIndex, adjust: intAdjust };
	}

	// element of an array parameter
	function paramArrayGet(objArray_a, arrArgs_a, intSlot_a, strTarget_a)
	{
		var strType = typeOfEl(objArray_a);
		var strIndex = '';
		var strIndex2 = '';
		var strDest = '';

		if ((arrArgs_a.length !== 1) && (arrArgs_a.length !== 2))
		{
			error(objArray_a.id + ': 1 or 2 indexes');
			return lit(0);
		}
		strIndex = numAddr(arrArgs_a[0], intSlot_a);
		if (arrArgs_a.length === 2)
		{
			strIndex2 = numAddr(arrArgs_a[1], intSlot_a + 1);
		}
		if (strType === 'str')
		{
			strDest = strTarget(strTarget_a) ? strTarget_a : stmp(intSlot_a);
			emit((strIndex2.length > 0) ? 'kw_pget2' : 'kw_pget', [descLabel(objArray_a), strIndex].concat((strIndex2.length > 0) ? [strIndex2] : []).concat([strDest]));
			return { k: 's', n: strDest, done: (strDest === strTarget_a) };
		}
		if (strType === 'long')
		{
			strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intSlot_a);
			emit((strIndex2.length > 0) ? 'kw_pget2' : 'kw_pget', [descLabel(objArray_a), strIndex].concat((strIndex2.length > 0) ? [strIndex2] : []).concat([strDest]));
			return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
		}
		strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);
		if (isByteArray(objArray_a))
		{
			// the destination zeroed before kw_pget copies its 1 byte: not the index's own temp (an
			// index expression on an array parameter - CLng(a(i + 1)) - was zeroed with it, and the
			// element read was a(0)'s: 2026-11-01)
			if ((strDest === strIndex) || (strDest === strIndex2))
			{
				strDest = tmp(intSlot_a + 2);
			}
			emit('kw_ztov', [strDest]);		// kw_pget copies 1 byte: high byte 0
		}
		emit((strIndex2.length > 0) ? 'kw_pget2' : 'kw_pget', [descLabel(objArray_a), strIndex].concat((strIndex2.length > 0) ? [strIndex2] : []).concat([strDest]));

		return { k: 'v', n: strDest, done: (strDest === strTarget_a) };
	}

	function arrayGet(objArray_a, arrArgs_a, intSlot_a, strTarget_a)
	{
		var strBase = '';
		var objIndex = null;
		var blnStr = (typeOfEl(objArray_a) === 'str');
		var strDest = '';
		var objResult = null;

		if (isDescArray(objArray_a))
		{
			return paramArrayGet(objArray_a, arrArgs_a, intSlot_a, strTarget_a);
		}
		strBase = arrayLabel(objArray_a);
		objIndex = arrayIndex(objArray_a, arrArgs_a, intSlot_a);
		if (isByteArray(objArray_a))
		{
			strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);
			if (objIndex.lit !== undefined)
			{
				emit('kw_lptrtov8', [offsetLabel(strBase, objIndex.lit), strDest]);
			}
			else
			{
				emit('kw_aget8', [offsetLabel(strBase, -objIndex.adjust), objIndex.v, strDest]);
			}
			return { k: 'v', n: strDest, done: (strDest === strTarget_a) };
		}

		if (typeOfEl(objArray_a) === 'long')
		{
			if (objIndex.lit !== undefined)
			{
				return { k: 'd', n: offsetLabel(strBase, objIndex.lit * 4) };
			}
			strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intSlot_a);
			emit('kw_l_aget', [offsetLabel(strBase, -objIndex.adjust * 4), objIndex.v, strDest]);
			return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
		}
		if (objIndex.lit !== undefined)
		{
			return blnStr ? sv(offsetLabel(strBase, objIndex.lit * elementSize(objArray_a))) : vr(offsetLabel(strBase, objIndex.lit * 2));
		}
		if (blnStr)
		{
			strDest = stmp(intSlot_a);
			emit('kw_sget', [offsetLabel(strBase, -objIndex.adjust * elementSize(objArray_a)), objIndex.v, strDest, elementSize(objArray_a)]);
			return sv(strDest);
		}
		strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);
		emit('kw_aget', [offsetLabel(strBase, -objIndex.adjust * 2), objIndex.v, strDest]);
		objResult = vr(strDest);
		objResult.done = (strDest === strTarget_a);

		return objResult;
	}

	// ------------------------------------------------------------
	// procedures (Sub / Function / Property)
	// Call: dw p_x_c, arg address, ... - the stub copies the args into the
	// parameters, zeroes the locals, saves the return point (SP) and jumps
	// into the body. The body ends with dw p_x_r: copy ByRef params back,
	// load SP from the return point. No recursion: each procedure has one
	// set of parameters, locals and one return point.
	// ------------------------------------------------------------

	function procParams(objProc_a)
	{
		return objProc_a.params || [];
	}

	function paramEl(objProc_a, intIndex_a)
	{
		return objEl[objProc_a.full + '.' + objProc_a.params[intIndex_a].name];
	}

	// a ByRef parameter that its procedure writes is copied back at the end
	function copyBack(objProc_a, intIndex_a)
	{
		var objParam = objProc_a.params[intIndex_a];

		return !objParam.byval && (objWritten[objProc_a.full + '.' + objParam.name] === true);
	}

	// the argument may be written through its address: a ByRef parameter the
	// procedure writes, or any ByRef parameter of an asm keyword procedure
	function argBack(objProc_a, intIndex_a)
	{
		return objProc_a.asmkw ? !objProc_a.params[intIndex_a].byval : copyBack(objProc_a, intIndex_a);
	}

	// the call stub's ";@REF body label" line (HL = the argument's address) becomes the stores into
	// the body's operands: ld (site), hl each; an operand with an offset (a Long's high word ...)
	// gets the address plus it
	function refSiteCode(arrLines_a)
	{
		var arrOutLines = [];

		arrLines_a.forEach(function(strLine_a)
		{
			var arrM = String(strLine_a).match(/^;@REF (\S+) (\S+)$/);
			var arrSites = [];
			var arrOff = [];

			if (!arrM)
			{
				arrOutLines.push(strLine_a);
				return;
			}
			arrSites = (objRefSites[arrM[1]] || {})[arrM[2]] || [];
			arrSites.filter(function(objS_a) { return objS_a.off === ''; }).forEach(function(objS_a)
			{
				arrOutLines.push('\t\t\tld (' + objS_a.at + '), hl\t\t; (by reference: ' + arrM[2] + ')');
			});
			arrOff = arrSites.filter(function(objS_a) { return objS_a.off !== ''; });
			if (arrOff.length > 0)
			{
				arrOutLines.push('\t\t\tex de, hl');
				arrOff.forEach(function(objS_a)
				{
					arrOutLines.push('\t\t\tld hl, 0 ' + objS_a.off);
					arrOutLines.push('\t\t\tadd hl, de');
					arrOutLines.push('\t\t\tld (' + objS_a.at + '), hl\t\t; (by reference: ' + arrM[2] + ' ' + objS_a.off + ')');
				});
			}
		});
		return arrOutLines;
	}

	function addrLabel(objProc_a, intIndex_a)
	{
		return procBase(objProc_a) + '_a' + intIndex_a;
	}

	// ByRef in place: is this parameter the caller's variable itself (no copy in, no copy back)?
	// Not ByVal, not an array (its descriptor is copied, the data is the caller's already), not an
	// asm keyword's (it gets the addresses as they are), not a class in a page (for now), not when
	// the procedure's #asm names it (the block reads a variable), not a String the procedure writes
	// (its code may count on the parameter's own capacity), and only where the thread is in RAM.
	function refParam(objProc_a, intIndex_a)
	{
		var objParam = objProc_a.params[intIndex_a];
		var objP = paramEl(objProc_a, intIndex_a);

		if (objPlat.rom || blnM68k || blnM65 || !objP)
		{
			return false;
		}
		if (objParam.byval || objParam.isarray || objProc_a.asmkw || isOverlayProc(objProc_a) || (objAsmParam[objP.full] === true))
		{
			return false;
		}
		if (objP.udt)
		{
			return true;
		}
		if ((typeOfEl(objP) === 'str') && (objWritten[objP.full] === true))
		{
			return false;
		}
		return (objPagedLabel[varLabel(objP)] === undefined);
	}

	// the stub copies a written parameter back only when it has a value of its own
	function stubBack(objProc_a, intIndex_a)
	{
		return copyBack(objProc_a, intIndex_a) && !refParam(objProc_a, intIndex_a);
	}

	// an argument for a by-reference parameter: a variable of the parameter's own type (or a
	// constant the procedure doesn't write) is passed as it is - its address is what the body
	// uses. Anything else (an expression's temporary, another type, a function's result) is a
	// value: it goes into the parameter's own variable just before the call (arrMoves_a), and
	// that variable is what is passed.
	function refArg(objProc_a, intIndex_a, strAddr_a, objArg_a, strType_a, blnConst_a, arrMoves_a)
	{
		var objP = paramEl(objProc_a, intIndex_a);
		var strSlot = '';

		if (!refParam(objProc_a, intIndex_a))
		{
			return strAddr_a;
		}
		if (objArg_a && objArg_a.el && !objArg_a.fres && !objArg_a.el.udt
			&& ((objArg_a.el.etype === 'var') || (objArg_a.el.etype === 'param') || (objArg_a.el.etype === 'result'))
			&& (typeOfEl(objArg_a.el) === typeOfEl(objP)) && (fixedLen(objArg_a.el) === 0) && (strAddr_a === varLabel(objArg_a.el)))
		{
			return strAddr_a;
		}
		if (blnConst_a && !copyBack(objProc_a, intIndex_a))
		{
			return strAddr_a;
		}
		strSlot = varLabel(objP);
		objRefSlotUsed[strSlot] = true;
		arrMoves_a.push((strType_a === 'str') ? { kw: 'kw_strcpy', args: [strSlot, strAddr_a] } : ((strType_a === 'long') ? { kw: 'kw_l_mov', args: [strAddr_a, strSlot] } : { kw: 'kw_vtov', args: [strAddr_a, strSlot] }));
		return strSlot;
	}

	// call a procedure. arrArgs_a: argument expression strings, or operands
	// when blnOps_a. Returns the result operand for a function.
	function procCall(objProc_a, arrArgs_a, blnOps_a, intSlot_a, strTarget_a)
	{
		var arrRefix = [];
		var arrRefMoves = [];		// by-reference parameters given a value: moved into their own variables just before the call
		var arrParams = procParams(objProc_a);
		var arrAddr = [];
		var intI = 0;
		var objArg = null;
		var objParam = null;
		var objResult = null;
		var objRes = null;
		var strArg = '';
		var strType = '';
		var strDest = '';

		if (objProc_a.full === strProc)
		{
			error('recursion is not supported: ' + objProc_a.id);
		}
		if (arrArgs_a.length > arrParams.length)
		{
			error(objProc_a.id + ' takes ' + arrParams.length + ' argument' + ((arrParams.length === 1) ? '' : 's'));
		}

		for (intI = 0; intI < arrParams.length; intI++)
		{
			objParam = arrParams[intI];
			strType = typeOfEl(paramEl(objProc_a, intI));
			objArg = null;
			strArg = '';
			if (intI < arrArgs_a.length)
			{
				if (blnOps_a)
				{
					objArg = arrArgs_a[intI];
				}
				else
				{
					strArg = trim(arrArgs_a[intI]);
				}
			}
			if (objParam.isarray)
			{
				// an array: pass the address of its descriptor
				if ((objArg === null) && (strArg.length > 0))
				{
					objArg = /^[a-z_][\w.]*[$%&!#@]?$/i.test(strArg) ? resolve(strArg, false, false) : null;
					objArg = ((objArg !== null) && (objArg.etype === 'array')) ? { k: 'a', el: objArg } : null;
				}
				if ((objArg === null) || (objArg.k !== 'a'))
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' (' + objParam.name + ') must be an array');
					arrAddr.push(litLabel(0));
					continue;
				}
				if (paramEl(objProc_a, intI).udt)
				{
					// an array of a Type: one descriptor per field array
					if (!objArg.el.udt || (objArg.el.datatype !== paramEl(objProc_a, intI).datatype))
					{
						error(objProc_a.id + ': argument ' + (intI + 1) + ' (' + objParam.name + ') must be an array of ' + paramEl(objProc_a, intI).datatype);
						continue;
					}
					udtLeaves(objArg.el.datatype, '').forEach(function(objLeaf_a)
					{
						arrAddr.push(arrayDesc(objEl[objArg.el.full + objLeaf_a.path]));
					});
					continue;
				}
				if (objArg.el.udt || (typeOfEl(objArg.el) !== typeOfEl(paramEl(objProc_a, intI))))
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' (' + objParam.name + ') is an array of the wrong type');
				}
				arrAddr.push(arrayDesc(objArg.el));
				continue;
			}
			if (paramEl(objProc_a, intI).udt)
			{
				// a Type: the address of each field of the argument (a Type variable)
				if ((objArg === null) && (strArg.length > 0))
				{
					objArg = /^[a-z_][\w.]*$/i.test(strArg) ? resolve(strArg, false, false) : null;
					objArg = ((objArg !== null) && objArg.udt && (objArg.etype !== 'array')) ? { k: 'a', el: objArg } : null;
				}
				if ((objArg === null) || (objArg.k !== 'a') || !objArg.el.udt || (objArg.el.etype === 'array') || (objArg.el.datatype !== paramEl(objProc_a, intI).datatype))
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' (' + objParam.name + ') must be a ' + paramEl(objProc_a, intI).datatype + ' variable');
					continue;
				}
				if (!objParam.byval)
				{
					noteWrite(objArg.el);		// passed on ByRef: may be written
				}
				udtLeaves(objArg.el.datatype, '').forEach(function(objLeaf_a)
				{
					arrAddr.push(varLabel(objEl[objArg.el.full + objLeaf_a.path]));
				});
				continue;
			}
			if ((objArg !== null) && (objArg.k === 'a'))
			{
				error(wholeMsg(objArg.el));
				objArg = lit(0);
			}
			if ((objArg === null) && (strArg.length === 0))
			{
				if (!objParam.optional)
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' (' + objParam.name + ') is missing');
				}
				strArg = (objParam.def.length > 0) ? objParam.def : ((strType === 'str') ? '""' : '0');
			}
			if (objArg === null)
			{
				objArg = compileExpr(strArg, null, intSlot_a + intI);
				// pass 1: a plain variable passed ByRef may be written
				if ((intPass === 1) && objArg.el && !objParam.byval && (objArg.el.etype === 'param'))
				{
					objWritten[objArg.el.full] = true;
				}
				// a function's result: a later argument's call would overwrite it - keep a copy
				if (objArg.fres)
				{
					if (objArg.k === 's')
					{
						emit('kw_strcpy', [stmp(intSlot_a + intI), objArg.n]);
						objArg = sv(stmp(intSlot_a + intI));
					}
					else if (objArg.k === 'd')
					{
						emit('kw_l_mov', [objArg.n, ltmp(intSlot_a + intI)]);
						objArg = { k: 'd', n: ltmp(intSlot_a + intI) };
					}
					else if (objArg.k === 'v')
					{
						emit('kw_vtov', [objArg, tmp(intSlot_a + intI)]);
						objArg = vr(tmp(intSlot_a + intI));
					}
				}
			}

			if (strType === 'str')
			{
				objArg = strOf(objArg, intSlot_a + intI);
				if (argBack(objProc_a, intI) && objArg.el && (fixedLen(objArg.el) > 0))
				{
					arrRefix.push({ label: objArg.n, n: fixedLen(objArg.el) });	// String * n: pad again after
				}
				if (argBack(objProc_a, intI) && !objArg.el && !/^stmp\d+$/.test(objArg.n))
				{
					emit('kw_strcpy', [stmp(intSlot_a + intI), objArg.n]);	// a literal must not be written to
					objArg = sv(stmp(intSlot_a + intI));
				}
				arrAddr.push(refArg(objProc_a, intI, objArg.n, objArg, 'str', !objArg.el && !/^stmp\d+$/.test(objArg.n), arrRefMoves));
			}
			else if (strType === 'long')
			{
				if (argBack(objProc_a, intI) && (objArg.k === 'v') && objArg.el)
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' is ByRef As Long - pass a Long variable or make it ByVal');
				}
				strArg = longAddr(objArg, intSlot_a + intI);
				if (argBack(objProc_a, intI) && /^llit_/.test(strArg))
				{
					emit('kw_l_mov', [strArg, ltmp(intSlot_a + intI)]);		// a literal must not be written to
					strArg = ltmp(intSlot_a + intI);
				}
				arrAddr.push(refArg(objProc_a, intI, strArg, objArg, 'long', /^llit_/.test(strArg), arrRefMoves));
			}
			else
			{
				if (argBack(objProc_a, intI) && (objArg.k === 'd') && objArg.el)
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' is ByRef As Integer - pass an Integer variable or make it ByVal');
				}
				if (objArg.k === 's')
				{
					error(objProc_a.id + ': argument ' + (intI + 1) + ' must be a number');
					objArg = lit(0);
				}
				if (argBack(objProc_a, intI) && (objArg.k !== 'v'))
				{
					objArg = numVar(objArg, intSlot_a + intI);
				}
				arrAddr.push(refArg(objProc_a, intI, numAddr(objArg, intSlot_a + intI), objArg, 'int', (objArg.k === 'l'), arrRefMoves));
			}
		}
		arrRefMoves.forEach(function(objMove_a) { emit(objMove_a.kw, objMove_a.args); });

		if (intPass === 1)
		{
			arrScanProcCalls.push({ from: strProc, to: objProc_a.full, mode: strMode, line: intLine, file: strFile, live: intSlot_a });
		}
		if (objProc_a.asmkw)
		{
			// An asm keyword in a page, called from OUTSIDE its page (far: main or another page),
			// has to switch the page into the window first - the bare dw fn_x would run whatever is
			// in the window. The body stays pure asm; the call is bracketed in the thread with
			// ntc_ovl_kwin (page in) ... ntc_ovl_kwback (page back), so the keyword still reads its
			// own inline args and returns to the thread as normal. A call from inside the page is
			// local (the page is already in) and keeps the bare dw. (Single-page classes for now;
			// a copied class far-calling its keyword keeps the bare dw - documented limitation.)
			// the compiler-added lifecycle members (Load / Unload / Loaded / Page / Local*) are
			// asm keywords too, but their bodies stay in main (asmInBank: they run while the class
			// is NOT loaded) - they must NOT be page-switched. Only a user keyword, whose body lives
			// in the page, is wrapped.
			var objKwKind = objClassKind[objProc_a.module];
			// the words kwin copies to its main-RAM buffer: fn_x, the args, kwback (the caller's
			// thread may be in the window, paged out while the keyword runs)
			function kwFarWords(arrArgs_a)
			{
				var intN = arrArgs_a.length + 2;

				if (intN > 8)
				{
					error(objProc_a.id + ': a far call to an asm keyword in a page takes 6 arguments at most (the call is copied to an 8 word buffer)');
				}
				return intN;
			}
			var objKwLifecycle = { load: 1, unload: 1, loaded: 1, page: 1, localstart: 1, localsize: 1, localalloc: 1, localfree: 1 };
			var blnKwFar = objKwKind && (objKwKind.kind === 'overlay') && (objKwKind.pages.length === 1) && objFarCalled[objProc_a.full] && !objKwLifecycle[String(objProc_a.id).toLowerCase()];

			// asm keyword: the result address goes last, the block stores into it
			if (objProc_a.kind === 'function')
			{
				// x = F(...): the block stores straight into x (not when x is an argument)
				objRes = objEl[objProc_a.full + '.' + objProc_a.id];
				strDest = (typeOfEl(objRes) === 'long') ? longTarget(strTarget_a) : ((typeOfEl(objRes) === 'str') ? null : numTarget(strTarget_a));
				if (strDest && (arrAddr.indexOf(strDest) < 0))
				{
					arrAddr.push(strDest);
					if (blnKwFar) { emitRaw('ntc_ovl_kwin', [objKwKind.blk, String(kwFarWords(arrAddr))], false); }
					emit(asmKwLabel(objProc_a), arrAddr);
					if (blnKwFar) { emitRaw('ntc_ovl_kwback', [], false); }
					return (typeOfEl(objRes) === 'long') ? { k: 'd', n: strDest, done: true } : { k: 'v', n: strDest, done: true };
				}
				arrAddr.push(varLabel(objRes));
			}
			if (blnKwFar) { emitRaw('ntc_ovl_kwin', [objKwKind.blk, String(kwFarWords(arrAddr))], false); }
			emit(asmKwLabel(objProc_a), arrAddr);
			if (blnKwFar) { emitRaw('ntc_ovl_kwback', [], false); }
		}
		else
		{
			emitRaw(procLabel(objProc_a, kwMode()) + '_c', arrAddr, false);
		}
		arrRefix.forEach(function(objFix_a)
		{
			emit('kw_strfix', [objFix_a.label, objFix_a.n]);
		});

		if ((objProc_a.kind === 'function') || (objProc_a.kind === 'propget'))
		{
			objRes = objEl[objProc_a.full + '.' + objProc_a.id];
			if (typeOfEl(objRes) === 'str')
			{
				objResult = sv(varLabel(objRes));
			}
			else if (typeOfEl(objRes) === 'long')
			{
				objResult = { k: 'd', n: varLabel(objRes) };
			}
			else
			{
				objResult = vr(varLabel(objRes));
			}
			objResult.fres = true;
		}

		return objResult;
	}

	// the call and return stubs of a procedure for a mode (once each)
	// stub code: copy the 0 terminated string at HL into strDest_a (a label, or
	// '' for the address in DE), at most intCap_a chars (0: the destination's
	// capacity byte), always ending with a 0
	function stubStrCopy(arrCode_a, strDest_a, intCap_a, strLoop_a)
	{
		var strIndent = '\t\t\t';

		if (strDest_a.length > 0)
		{
			arrCode_a.push(strIndent + 'ld de, ' + strDest_a);
		}
		if (intCap_a > 0)
		{
			arrCode_a.push(strIndent + 'ld b, ' + intCap_a);
		}
		else
		{
			arrCode_a.push(strIndent + 'dec de');
			arrCode_a.push(strIndent + 'ld a, (de)\t\t; the destination\'s capacity');
			arrCode_a.push(strIndent + 'ld b, a');
			arrCode_a.push(strIndent + 'inc de');
		}
		arrCode_a.push(strLoop_a + ':');
		arrCode_a.push(strIndent + 'ld a, (hl)');
		arrCode_a.push(strIndent + 'ld (de), a');
		arrCode_a.push(strIndent + 'or a');
		arrCode_a.push(strIndent + 'jr z, ' + strLoop_a + '_e');
		arrCode_a.push(strIndent + 'inc hl');
		arrCode_a.push(strIndent + 'inc de');
		arrCode_a.push(strIndent + 'djnz ' + strLoop_a);
		arrCode_a.push(strIndent + 'xor a');
		arrCode_a.push(strIndent + 'ld (de), a');
		arrCode_a.push(strLoop_a + '_e:');
	}

	// 68000 stub code: copy the 0 terminated string at a0 into strDest_a (a label, or ''
	// for the address in a1), at most intCap_a chars (0: the destination's capacity byte)
	function stubStrCopy68k(arrCode_a, strDest_a, intCap_a, strLoop_a)
	{
		var strIndent = '\t\t\t';

		if (blnArm)
		{
			// the ARM: the source is at r4, the destination at r5 (as a0 / a1)
			if (strDest_a.length > 0)
			{
				arrCode_a.push(strIndent + 'ldr r5, =' + strDest_a);
			}
			if (intCap_a > 0)
			{
				arrCode_a.push(strIndent + 'ldr r1, =' + intCap_a);
			}
			else
			{
				arrCode_a.push(strIndent + 'ldrb r1, [r5, #-1]\t\t; the destination\'s capacity');
			}
			arrCode_a.push(strIndent + 'cmp r1, #0');
			arrCode_a.push(strIndent + 'beq ' + strLoop_a + '_e');
			arrCode_a.push(strLoop_a + ':');
			arrCode_a.push(strIndent + 'ldrb r2, [r4], #1');
			arrCode_a.push(strIndent + 'strb r2, [r5], #1');
			arrCode_a.push(strIndent + 'cmp r2, #0');
			arrCode_a.push(strIndent + 'beq ' + strLoop_a + '_z');
			arrCode_a.push(strIndent + 'subs r1, r1, #1');
			arrCode_a.push(strIndent + 'bne ' + strLoop_a);
			arrCode_a.push(strLoop_a + '_e:');
			arrCode_a.push(strIndent + 'mov r2, #0');
			arrCode_a.push(strIndent + 'strb r2, [r5]');
			arrCode_a.push(strLoop_a + '_z:');
			return;
		}
		if (blnX86)
		{
			// the 80386: the source is at esi, the destination at edi (as a0 / a1)
			if (strDest_a.length > 0)
			{
				arrCode_a.push(strIndent + 'mov edi, ' + strDest_a);
			}
			if (intCap_a > 0)
			{
				arrCode_a.push(strIndent + 'mov ecx, ' + intCap_a);
			}
			else
			{
				arrCode_a.push(strIndent + 'movzx ecx, byte [edi-1]\t\t; the destination\'s capacity');
			}
			arrCode_a.push(strIndent + 'sub ecx, 1');
			arrCode_a.push(strIndent + 'js ' + strLoop_a + '_e');
			arrCode_a.push(strLoop_a + ':');
			arrCode_a.push(strIndent + 'lodsb');
			arrCode_a.push(strIndent + 'stosb');
			arrCode_a.push(strIndent + 'test al, al');
			arrCode_a.push(strIndent + 'jz ' + strLoop_a + '_z');
			arrCode_a.push(strIndent + 'sub ecx, 1');
			arrCode_a.push(strIndent + 'jnc ' + strLoop_a);
			arrCode_a.push(strLoop_a + '_e:');
			arrCode_a.push(strIndent + 'mov byte [edi], 0');
			arrCode_a.push(strLoop_a + '_z:');
			return;
		}
		if (strDest_a.length > 0)
		{
			arrCode_a.push(strIndent + 'lea ' + strDest_a + ', a1');
		}
		if (intCap_a > 0)
		{
			arrCode_a.push(strIndent + 'move.w #' + intCap_a + ', d1');
		}
		else
		{
			arrCode_a.push(strIndent + 'moveq #0, d1');
			arrCode_a.push(strIndent + 'move.b -1(a1), d1\t\t; the destination\'s capacity');
		}
		arrCode_a.push(strIndent + 'subq.w #1, d1');
		arrCode_a.push(strIndent + 'bmi ' + strLoop_a + '_e');
		arrCode_a.push(strLoop_a + ':');
		arrCode_a.push(strIndent + 'move.b (a0)+, (a1)+');
		arrCode_a.push(strIndent + 'dbeq d1, ' + strLoop_a);
		arrCode_a.push(strIndent + 'beq ' + strLoop_a + '_z');
		arrCode_a.push(strLoop_a + '_e:');
		arrCode_a.push(strIndent + 'clr.b (a1)');
		arrCode_a.push(strLoop_a + '_z:');
	}

	// the 68000's call and return stubs: the arguments' addresses come off the thread with
	// (sp)+, the return point (the thread position, a long) is kept in p_name_rs
	function procStubs68k(objProc_a, strMode_a)
	{
		var intBytes = 0;
		var arrCode = [];
		var arrParams = procParams(objProc_a);
		var intI = 0;
		var objLocal = null;
		var objParam = null;
		var strBody = procLabel(objProc_a, strMode_a);
		var strKey = '';
		var strLabel = '';
		var strRs = procBase(objProc_a) + '_rs';
		var strIndent = '\t\t\t';

		if (objProcStubDone[strBody] !== undefined)
		{
			return;
		}
		objProcStubDone[strBody] = true;
		declare(strRs, 'ptr', 0);
		if (isOverlayProc(objProc_a))
		{
			error('pages and overlay classes are not on the 68000 yet (' + objProc_a.id + ')');
		}

		function copyIn(strLabel_a, strType_a, strLoop_a, intCap_a)
		{
			if (strType_a === 'str')
			{
				stubStrCopy68k(arrCode, strLabel_a, intCap_a, strLoop_a);
			}
			else if (strType_a === 'long')
			{
				arrCode.push(strIndent + 'move.l (a0), ' + strLabel_a);
			}
			else
			{
				arrCode.push(strIndent + 'move.w (a0), ' + strLabel_a);
			}
		}

		arrCode.push(strBody + '_c:\t\t; call ' + objProc_a.id);
		for (intI = 0; intI < arrParams.length; intI++)
		{
			objParam = paramEl(objProc_a, intI);
			if (arrParams[intI].isarray && objParam.udt)
			{
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a)
				{
					arrCode.push(strIndent + 'movea.l (sp)+, a0\t\t; ' + arrParams[intI].name + '()' + objLeaf_a.path + ' descriptor');
					arrCode.push(strIndent + 'lea ' + descLabel(objEl[objParam.full + objLeaf_a.path]) + ', a1');
					arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
					arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
					arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
				});
				continue;
			}
			if (arrParams[intI].isarray)
			{
				arrCode.push(strIndent + 'movea.l (sp)+, a0\t\t; ' + arrParams[intI].name + '() descriptor');
				arrCode.push(strIndent + 'lea ' + descLabel(objParam) + ', a1');
				arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
				arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
				arrCode.push(strIndent + 'move.l (a0)+, (a1)+');
				continue;
			}
			if (objParam.udt)
			{
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					var objF = objEl[objParam.full + objLeaf_a.path];

					arrCode.push(strIndent + 'movea.l (sp)+, a0\t\t; ' + arrParams[intI].name + objLeaf_a.path);
					if (copyBack(objProc_a, intI))
					{
						declare(addrLabel(objProc_a, intI) + '_' + intLeaf_a, 'ptr', 0);
						arrCode.push(strIndent + 'move.l a0, ' + addrLabel(objProc_a, intI) + '_' + intLeaf_a);
					}
					copyIn(varLabel(objF), typeOfEl(objF), strBody + '_si' + intI + '_' + intLeaf_a, strCap(objF));
				});
				continue;
			}
			strLabel = varLabel(objParam);
			arrCode.push(strIndent + 'movea.l (sp)+, a0\t\t; ' + arrParams[intI].name);
			if (copyBack(objProc_a, intI))
			{
				declare(addrLabel(objProc_a, intI), 'ptr', 0);
				arrCode.push(strIndent + 'move.l a0, ' + addrLabel(objProc_a, intI));
			}
			copyIn(strLabel, typeOfEl(objParam), strBody + '_si' + intI, strCap(objParam));
		}

		// locals start at 0 / "" on every call (not Static)
		if (!objProc_a.isstatic)
		{
			for (strKey in objEl)
			{
				if (objEl.hasOwnProperty(strKey))
				{
					objLocal = objEl[strKey];
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && (objLocal.etype === 'array') && !objLocal.isstatic && !objLocal.udt && !isParamArray(objLocal) && !objLocal.pfield)
					{
						if (isDynArray(objLocal))
						{
							strLabel = descLabel(objLocal);
							intBytes = 12;
						}
						else
						{
							strLabel = arrayLabel(objLocal);
							intBytes = elementSize(objLocal);
							dimsOf(objLocal).forEach(function(objDim_a) { intBytes *= objDim_a.n; });
						}
						arrCode.push(strIndent + 'lea ' + strLabel + ', a0\t\t; clear ' + objLocal.id + '()');
						arrCode.push(strIndent + 'move.l #' + intBytes + ', d0');
						arrCode.push(strBody + '_cl' + intI + '_' + cleanLabel(objLocal.id) + ':');
						arrCode.push(strIndent + 'clr.b (a0)+');
						arrCode.push(strIndent + 'subq.l #1, d0');
						arrCode.push(strIndent + 'bne ' + strBody + '_cl' + intI + '_' + cleanLabel(objLocal.id));
						continue;
					}
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && ((objLocal.etype === 'var') || (objLocal.etype === 'result')) && !objLocal.isstatic && !objLocal.udt && !objLocal.pfield)
					{
						strLabel = varLabel(objLocal);
						if (fixedLen(objLocal) > 0)
						{
							arrCode.push(strIndent + 'lea ' + strLabel + ', a0\t\t; String * ' + fixedLen(objLocal) + ': spaces');
							arrCode.push(strIndent + 'move.w #' + (fixedLen(objLocal) - 1) + ', d0');
							arrCode.push(strBody + '_fx_' + cleanLabel(objLocal.id) + ':');
							arrCode.push(strIndent + 'move.b #32, (a0)+');
							arrCode.push(strIndent + 'dbra d0, ' + strBody + '_fx_' + cleanLabel(objLocal.id));
							arrCode.push(strIndent + 'clr.b (a0)');
						}
						else if (typeOfEl(objLocal) === 'str')
						{
							arrCode.push(strIndent + 'clr.b ' + strLabel);
						}
						else if (typeOfEl(objLocal) === 'long')
						{
							arrCode.push(strIndent + 'clr.l ' + strLabel);
						}
						else
						{
							arrCode.push(strIndent + 'clr.w ' + strLabel);
						}
					}
				}
			}
		}
		arrCode.push(strIndent + 'move.l sp, ' + strRs);
		arrCode.push(strIndent + 'lea ' + strBody + ', sp');
		arrCode.push(strIndent + 'rts');

		arrCode.push(strBody + '_r:\t\t; end of ' + objProc_a.id);
		for (intI = 0; intI < arrParams.length; intI++)
		{
			if (copyBack(objProc_a, intI) && paramEl(objProc_a, intI).udt)
			{
				objParam = paramEl(objProc_a, intI);
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					var objF = objEl[objParam.full + objLeaf_a.path];

					arrCode.push(strIndent + 'movea.l ' + addrLabel(objProc_a, intI) + '_' + intLeaf_a + ', a1');
					arrCode.push(strIndent + 'lea ' + varLabel(objF) + ', a0');
					if (typeOfEl(objF) === 'str')
					{
						stubStrCopy68k(arrCode, '', 0, strBody + '_so' + intI + '_' + intLeaf_a);
					}
					else if (typeOfEl(objF) === 'long')
					{
						arrCode.push(strIndent + 'move.l (a0), (a1)');
					}
					else
					{
						arrCode.push(strIndent + 'move.w (a0), (a1)');
					}
				});
				continue;
			}
			if (copyBack(objProc_a, intI))
			{
				objParam = paramEl(objProc_a, intI);
				strLabel = varLabel(objParam);
				arrCode.push(strIndent + 'movea.l ' + addrLabel(objProc_a, intI) + ', a1');
				if (typeOfEl(objParam) === 'str')
				{
					arrCode.push(strIndent + 'lea ' + strLabel + ', a0');
					stubStrCopy68k(arrCode, '', 0, strBody + '_so' + intI);		// cut at the caller's capacity
				}
				else if (typeOfEl(objParam) === 'long')
				{
					arrCode.push(strIndent + 'move.l ' + strLabel + ', (a1)');
				}
				else
				{
					arrCode.push(strIndent + 'move.w ' + strLabel + ', (a1)');
				}
			}
		}
		arrCode.push(strIndent + 'movea.l ' + strRs + ', sp');
		arrCode.push(strIndent + 'rts');

		arrProcStubs = arrProcStubs.concat(arrCode);
	}

	// 45GS02 stub code: copy the 0 terminated string at z_p0 into strDest_a (a label, or ''
	// for the address in z_p1), at most intCap_a chars (0: the destination's capacity byte).
	// Runs on the thread (no jsr)
	function stubStrCopy65(arrCode_a, strDest_a, intCap_a, strLoop_a)
	{
		var strIndent = '\t\t\t';

		if (strDest_a.length > 0)
		{
			arrCode_a.push(strIndent + 'lda #<' + strDest_a);
			arrCode_a.push(strIndent + 'sta z_p1');
			arrCode_a.push(strIndent + 'lda #>' + strDest_a);
			arrCode_a.push(strIndent + 'sta z_p1+1');
		}
		if (intCap_a > 0)
		{
			arrCode_a.push(strIndent + 'ldx #' + intCap_a);
		}
		else
		{
			arrCode_a.push(strIndent + 'NTC_DEW z_p1');
			arrCode_a.push(strIndent + 'ldy #0');
			arrCode_a.push(strIndent + 'lda (z_p1),y\t\t; the destination\'s capacity');
			arrCode_a.push(strIndent + 'tax');
			arrCode_a.push(strIndent + 'NTC_INW z_p1');
		}
		arrCode_a.push(strIndent + 'ldy #0');
		arrCode_a.push(strIndent + 'cpx #0');
		arrCode_a.push(strIndent + 'beq ' + strLoop_a + '_c');
		arrCode_a.push(strLoop_a + ':');
		arrCode_a.push(strIndent + 'lda (z_p0),y');
		arrCode_a.push(strIndent + 'sta (z_p1),y');
		arrCode_a.push(strIndent + 'beq ' + strLoop_a + '_e');
		arrCode_a.push(strIndent + 'iny');
		arrCode_a.push(strIndent + 'dex');
		arrCode_a.push(strIndent + 'bne ' + strLoop_a);
		arrCode_a.push(strLoop_a + '_c:');
		arrCode_a.push(strIndent + 'lda #0');
		arrCode_a.push(strIndent + 'sta (z_p1),y');
		arrCode_a.push(strLoop_a + '_e:');
	}

	// the 45GS02's call and return stubs: entered by the thread's rts (the thread word is the
	// stub - 1), the arguments' addresses come off the thread with pla, the return point (the
	// thread position: SP) is kept in p_name_rs; the body starts with SP = body - 1
	function procStubs65(objProc_a, strMode_a)
	{
		var intBytes = 0;
		var arrCode = [];
		var arrParams = procParams(objProc_a);
		var intI = 0;
		var objLocal = null;
		var objParam = null;
		var strBody = procLabel(objProc_a, strMode_a);
		var strKey = '';
		var strLabel = '';
		var strRs = procBase(objProc_a) + '_rs';
		var strIndent = '\t\t\t';

		if (objProcStubDone[strBody] !== undefined)
		{
			return;
		}
		objProcStubDone[strBody] = true;
		declare(strRs, 'int', 0);
		if (isOverlayProc(objProc_a))
		{
			error('pages and overlay classes are not on the MEGA65 yet (' + objProc_a.id + ')');
		}

		function popP0(strWhat_a)
		{
			arrCode.push(strIndent + 'pla\t\t\t\t; ' + strWhat_a);
			arrCode.push(strIndent + 'sta z_p0');
			arrCode.push(strIndent + 'pla');
			arrCode.push(strIndent + 'sta z_p0+1');
		}

		// n bytes from (z_p0) to a label (blnIn) or from a label to (z_p1) (out)
		function copyBytes(strLabel_a, intN_a, blnIn_a, strLoop_a)
		{
			arrCode.push(strIndent + 'ldy #' + (intN_a - 1));
			arrCode.push(strLoop_a + ':');
			if (blnIn_a)
			{
				arrCode.push(strIndent + 'lda (z_p0),y');
				arrCode.push(strIndent + 'sta ' + strLabel_a + ',y');
			}
			else
			{
				arrCode.push(strIndent + 'lda ' + strLabel_a + ',y');
				arrCode.push(strIndent + 'sta (z_p1),y');
			}
			arrCode.push(strIndent + 'dey');
			arrCode.push(strIndent + 'bpl ' + strLoop_a);
		}

		function sizeOfType(strType_a)
		{
			return (strType_a === 'long') ? 4 : ((strType_a === 'byte') ? 1 : 2);
		}

		function saveAddr(strLabel_a)
		{
			declare(strLabel_a, 'int', 0);
			arrCode.push(strIndent + 'lda z_p0');
			arrCode.push(strIndent + 'sta ' + strLabel_a);
			arrCode.push(strIndent + 'lda z_p0+1');
			arrCode.push(strIndent + 'sta ' + strLabel_a + '+1');
		}

		arrCode.push(strBody + '_c:\t\t; call ' + objProc_a.id);
		for (intI = 0; intI < arrParams.length; intI++)
		{
			objParam = paramEl(objProc_a, intI);
			if (arrParams[intI].isarray && objParam.udt)
			{
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					popP0(arrParams[intI].name + '()' + objLeaf_a.path + ' descriptor');
					copyBytes(descLabel(objEl[objParam.full + objLeaf_a.path]), 12, true, strBody + '_ad' + intI + '_' + intLeaf_a);
				});
				continue;
			}
			if (arrParams[intI].isarray)
			{
				popP0(arrParams[intI].name + '() descriptor');
				copyBytes(descLabel(objParam), 12, true, strBody + '_ad' + intI);
				continue;
			}
			if (objParam.udt)
			{
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					var objF = objEl[objParam.full + objLeaf_a.path];

					popP0(arrParams[intI].name + objLeaf_a.path);
					if (copyBack(objProc_a, intI))
					{
						saveAddr(addrLabel(objProc_a, intI) + '_' + intLeaf_a);
					}
					if (typeOfEl(objF) === 'str')
					{
						stubStrCopy65(arrCode, varLabel(objF), strCap(objF), strBody + '_si' + intI + '_' + intLeaf_a);
					}
					else
					{
						copyBytes(varLabel(objF), leafSize(typeOfEl({ datatype: objLeaf_a.type, full: '' })), true, strBody + '_sb' + intI + '_' + intLeaf_a);
					}
				});
				continue;
			}
			strLabel = varLabel(objParam);
			popP0(arrParams[intI].name);
			if (copyBack(objProc_a, intI))
			{
				saveAddr(addrLabel(objProc_a, intI));
			}
			if (typeOfEl(objParam) === 'str')
			{
				stubStrCopy65(arrCode, strLabel, strCap(objParam), strBody + '_si' + intI);
			}
			else if (typeOfEl(objParam) === 'long')
			{
				copyBytes(strLabel, 4, true, strBody + '_sb' + intI);
			}
			else
			{
				arrCode.push(strIndent + 'ldy #0');
				arrCode.push(strIndent + 'lda (z_p0),y');
				arrCode.push(strIndent + 'sta ' + strLabel);
				arrCode.push(strIndent + 'iny');
				arrCode.push(strIndent + 'lda (z_p0),y');
				arrCode.push(strIndent + 'sta ' + strLabel + '+1');
			}
		}

		// locals start at 0 / "" on every call (not Static)
		if (!objProc_a.isstatic)
		{
			for (strKey in objEl)
			{
				if (objEl.hasOwnProperty(strKey))
				{
					objLocal = objEl[strKey];
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && (objLocal.etype === 'array') && !objLocal.isstatic && !objLocal.udt && !isParamArray(objLocal) && !objLocal.pfield)
					{
						if (isDynArray(objLocal))
						{
							strLabel = descLabel(objLocal);
							intBytes = 12;
						}
						else
						{
							strLabel = arrayLabel(objLocal);
							intBytes = elementSize(objLocal);
							dimsOf(objLocal).forEach(function(objDim_a) { intBytes *= objDim_a.n; });
						}
						arrCode.push(strIndent + 'lda #<' + strLabel + '\t\t; clear ' + objLocal.id + '()');
						arrCode.push(strIndent + 'sta z_p0');
						arrCode.push(strIndent + 'lda #>' + strLabel);
						arrCode.push(strIndent + 'sta z_p0+1');
						arrCode.push(strIndent + 'lda #<' + intBytes);
						arrCode.push(strIndent + 'sta z_a');
						arrCode.push(strIndent + 'lda #>' + intBytes);
						arrCode.push(strIndent + 'sta z_a+1');
						arrCode.push(strBody + '_cl_' + cleanLabel(objLocal.id) + ':');
						arrCode.push(strIndent + 'ldy #0');
						arrCode.push(strIndent + 'tya');
						arrCode.push(strIndent + 'sta (z_p0),y');
						arrCode.push(strIndent + 'NTC_INW z_p0');
						arrCode.push(strIndent + 'lda z_a');
						arrCode.push(strIndent + 'bne ' + strBody + '_cm_' + cleanLabel(objLocal.id));
						arrCode.push(strIndent + 'dec z_a+1');
						arrCode.push(strBody + '_cm_' + cleanLabel(objLocal.id) + ':');
						arrCode.push(strIndent + 'dec z_a');
						arrCode.push(strIndent + 'lda z_a');
						arrCode.push(strIndent + 'ora z_a+1');
						arrCode.push(strIndent + 'bne ' + strBody + '_cl_' + cleanLabel(objLocal.id));
						continue;
					}
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && ((objLocal.etype === 'var') || (objLocal.etype === 'result')) && !objLocal.isstatic && !objLocal.udt && !objLocal.pfield)
					{
						strLabel = varLabel(objLocal);
						if (fixedLen(objLocal) > 0)
						{
							arrCode.push(strIndent + 'ldy #' + (fixedLen(objLocal) - 1) + '\t\t; String * ' + fixedLen(objLocal) + ': spaces');
							arrCode.push(strIndent + 'lda #0');
							arrCode.push(strIndent + 'sta ' + strLabel + '+' + fixedLen(objLocal));
							arrCode.push(strIndent + 'lda #32');
							arrCode.push(strBody + '_fx_' + cleanLabel(objLocal.id) + ':');
							arrCode.push(strIndent + 'sta ' + strLabel + ',y');
							arrCode.push(strIndent + 'dey');
							arrCode.push(strIndent + 'bpl ' + strBody + '_fx_' + cleanLabel(objLocal.id));
						}
						else if (typeOfEl(objLocal) === 'str')
						{
							arrCode.push(strIndent + 'lda #0');
							arrCode.push(strIndent + 'sta ' + strLabel);
						}
						else
						{
							arrCode.push(strIndent + 'lda #0');
							arrCode.push(strIndent + 'sta ' + strLabel);
							arrCode.push(strIndent + 'sta ' + strLabel + '+1');
							if (typeOfEl(objLocal) === 'long')
							{
								arrCode.push(strIndent + 'sta ' + strLabel + '+2');
								arrCode.push(strIndent + 'sta ' + strLabel + '+3');
							}
						}
					}
				}
			}
		}
		if (blnWin)
		{
			arrCode.push(strIndent + 'NTC_POS\t\t\t\t; the return point (a thread position)');
			arrCode.push(strIndent + 'stx ' + strRs);
			arrCode.push(strIndent + 'sty ' + strRs + '+1');
			arrCode.push(strIndent + 'ldx #<' + strBody);
			arrCode.push(strIndent + 'ldy #>' + strBody);
			arrCode.push(strIndent + 'jmp ntc_goxy');
		}
		else
		{
		arrCode.push(strIndent + 'tsx\t\t\t\t; the return point');
		arrCode.push(strIndent + 'stx ' + strRs);
		arrCode.push(strIndent + 'tsy');
		arrCode.push(strIndent + 'sty ' + strRs + '+1');
		arrCode.push(strIndent + 'ldx #<(' + strBody + '-1)');
		arrCode.push(strIndent + 'txs');
		arrCode.push(strIndent + 'ldy #>(' + strBody + '-1)');
		arrCode.push(strIndent + 'tys');
		arrCode.push(strIndent + 'rts');
		}

		arrCode.push(strBody + '_r:\t\t; end of ' + objProc_a.id);
		for (intI = 0; intI < arrParams.length; intI++)
		{
			if (copyBack(objProc_a, intI) && paramEl(objProc_a, intI).udt)
			{
				objParam = paramEl(objProc_a, intI);
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					var objF = objEl[objParam.full + objLeaf_a.path];
					var strA = addrLabel(objProc_a, intI) + '_' + intLeaf_a;

					arrCode.push(strIndent + 'lda ' + strA);
					arrCode.push(strIndent + 'sta z_p1');
					arrCode.push(strIndent + 'lda ' + strA + '+1');
					arrCode.push(strIndent + 'sta z_p1+1');
					if (typeOfEl(objF) === 'str')
					{
						arrCode.push(strIndent + 'lda #<' + varLabel(objF));
						arrCode.push(strIndent + 'sta z_p0');
						arrCode.push(strIndent + 'lda #>' + varLabel(objF));
						arrCode.push(strIndent + 'sta z_p0+1');
						stubStrCopy65(arrCode, '', 0, strBody + '_so' + intI + '_' + intLeaf_a);
					}
					else
					{
						copyBytes(varLabel(objF), leafSize(typeOfEl({ datatype: objLeaf_a.type, full: '' })), false, strBody + '_sc' + intI + '_' + intLeaf_a);
					}
				});
				continue;
			}
			if (copyBack(objProc_a, intI))
			{
				objParam = paramEl(objProc_a, intI);
				strLabel = varLabel(objParam);
				arrCode.push(strIndent + 'lda ' + addrLabel(objProc_a, intI));
				arrCode.push(strIndent + 'sta z_p1');
				arrCode.push(strIndent + 'lda ' + addrLabel(objProc_a, intI) + '+1');
				arrCode.push(strIndent + 'sta z_p1+1');
				if (typeOfEl(objParam) === 'str')
				{
					arrCode.push(strIndent + 'lda #<' + strLabel);
					arrCode.push(strIndent + 'sta z_p0');
					arrCode.push(strIndent + 'lda #>' + strLabel);
					arrCode.push(strIndent + 'sta z_p0+1');
					stubStrCopy65(arrCode, '', 0, strBody + '_so' + intI);		// cut at the caller's capacity
				}
				else
				{
					copyBytes(strLabel, (typeOfEl(objParam) === 'long') ? 4 : 2, false, strBody + '_sc' + intI);
				}
			}
		}
		arrCode.push(strIndent + 'ldx ' + strRs + '\t\t; back to the caller\'s thread');
		if (blnWin)
		{
			arrCode.push(strIndent + 'ldy ' + strRs + '+1');
			arrCode.push(strIndent + 'jmp ntc_goxy');
		}
		else
		{
		arrCode.push(strIndent + 'txs');
		arrCode.push(strIndent + 'ldy ' + strRs + '+1');
		arrCode.push(strIndent + 'tys');
		arrCode.push(strIndent + 'rts');
		}

		arrProcStubs = arrProcStubs.concat(arrCode);
	}

	function procStubs(objProc_a, strMode_a)
	{
		var intBytes = 0;
		if (blnM68k)
		{
			procStubs68k(objProc_a, strMode_a);
			return;
		}
		if (blnM65)
		{
			procStubs65(objProc_a, strMode_a);
			return;
		}
		var arrCode = [];
		var arrParams = procParams(objProc_a);
		var intI = 0;
		var objLocal = null;
		var objParam = null;
		var strBody = procLabel(objProc_a, strMode_a);
		var strKey = '';
		var strLabel = '';
		var strRs = procBase(objProc_a) + '_rs';
		var strIndent = '\t\t\t';

		if (objProcStubDone[strBody] !== undefined)
		{
			return;
		}
		objProcStubDone[strBody] = true;
		objBodyProc[strBody] = objProc_a.full;
		// Option CompactCalls: the call through ntc_pcall (the thread position saved in the word in
		// front of the body: rs, and the body is rs + 2) and the return through ntc_pret, a word in
		// the thread (dw ntc_pret, rs). Not a class in a page (its entry switches pages), and one rs
		// a procedure: a second mode's body uses the long form
		var blnCompact = blnCompactCalls && !isOverlayProc(objProc_a) && (objRsPlaced[strRs] === undefined);
		if (blnCompact)
		{
			objRsPlaced[strRs] = strBody;
		}
		else if (objRsPlaced[strRs] === undefined)
		{
			declare(strRs, 'int', 0);		// (placed in front of the other mode's body otherwise: the same word)
		}
		// a run of two or more Integer parameters: their variables one block (objParamBlocks), the
		// copies through DE - ld de, first once, then pop hl / ldi / ldi each (5 bytes, not 8)
		var arrRun = [];
		var intRunAt = -1;
		var strRunDe = '';
		function isWordParam(intP_a)
		{
			var objP = paramEl(objProc_a, intP_a);
			if (refParam(objProc_a, intP_a))
			{
				return false;		// by reference in place: no variable to copy into
			}
			return !arrParams[intP_a].isarray && !objP.udt && (typeOfEl(objP) !== 'str') && (typeOfEl(objP) !== 'long');
		}
		// Option CompactCalls: the Integer parameters (when every parameter is one, none copied back)
		// and the Integer locals as one block after rs (dw block, db parameters, db locals): ntc_pcallb
		// copies the arguments in and clears the locals - the stub has none of that code
		var arrZero = [];		// the Integer locals (cleared on the way in)
		var arrBlk = [];
		var blnBlockParams = false;
		if (blnCompact && !objProc_a.isstatic)
		{
			for (strKey in objEl)
			{
				if (objEl.hasOwnProperty(strKey))
				{
					objLocal = objEl[strKey];
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && ((objLocal.etype === 'var') || (objLocal.etype === 'result')) && !objLocal.isstatic && !objLocal.udt && !objLocal.pfield
						&& (fixedLen(objLocal) === 0) && (typeOfEl(objLocal) !== 'str') && (typeOfEl(objLocal) !== 'long') && (objPagedLabel[varLabel(objLocal)] === undefined) && (objParamBlockOf[varLabel(objLocal)] === undefined))
					{
						arrZero.push(varLabel(objLocal));
					}
				}
			}
		}
		if (blnCompact)
		{
			blnBlockParams = (arrParams.length > 0) && (arrParams.length <= 255);
			for (intI = 0; intI < arrParams.length; intI++)
			{
				if (!isWordParam(intI) || stubBack(objProc_a, intI) || (objPagedLabel[varLabel(paramEl(objProc_a, intI))] !== undefined) || (objParamBlockOf[varLabel(paramEl(objProc_a, intI))] !== undefined))
				{
					blnBlockParams = false;
				}
			}
			if (blnBlockParams)
			{
				for (intI = 0; intI < arrParams.length; intI++)
				{
					arrBlk.push(varLabel(paramEl(objProc_a, intI)));
				}
			}
			if (arrZero.length > 255)
			{
				arrZero = [];		// (a byte counts them)
			}
			arrBlk = arrBlk.concat(arrZero);
			if (arrBlk.length > 0)
			{
				objParamBlocks[arrBlk[0]] = arrBlk;
				arrBlk.forEach(function(str_a) { objParamBlockOf[str_a] = arrBlk[0]; });
				objRsPlaced[strRs] = { body: strBody, blk: arrBlk[0], np: blnBlockParams ? arrParams.length : 0, nz: arrZero.length };
			}
		}
		// a class in a page (one page, its paged variables in it): the number parameters that are only
		// copied in go in the page, side by side in the order declared - the stub fills ntc_pkbuf with
		// them, ntc_pkin moves them in one LDIR when the page is in (20261116-9). A String, an array,
		// a Type and a parameter that is copied back stay ordinary variables
		var arrPk = [];			// the parameters' indexes
		var objPkAt = {};		// index -> offset in the block
		var intPkSize = 0;
		var blnPkDe = false;	// DE is at the next free byte of ntc_pkbuf
		var strPkFirst = '';
		if (isOverlayProc(objProc_a) && !blnCompact && !objPlat.rom && (objMemory.scheme === 'cpcexpansion') && (objClassKind[objProc_a.module].pages.length === 1) && (objOvlVars[objProc_a.module] !== undefined))
		{
			for (intI = 0; intI < arrParams.length; intI++)
			{
				objParam = paramEl(objProc_a, intI);
				if (objParam && !arrParams[intI].isarray && !objParam.udt && !objParam.paged && (typeOfEl(objParam) !== 'str') && (fixedLen(objParam) === 0) && !refParam(objProc_a, intI) && !stubBack(objProc_a, intI))
				{
					objPkAt[intI] = intPkSize;
					intPkSize += (typeOfEl(objParam) === 'long') ? 4 : 2;
					arrPk.push(intI);
				}
			}
			if (arrPk.length > 0)
			{
				strPkFirst = varLabel(paramEl(objProc_a, arrPk[0]));
				if (objPkBlocks[strPkFirst] === undefined)		// (the other mode's stub made it already)
				{
					objPkBlocks[strPkFirst] = { labels: arrPk.map(function(int_a) { return varLabel(paramEl(objProc_a, int_a)); }), sizes: arrPk.map(function(int_a) { return (typeOfEl(paramEl(objProc_a, int_a)) === 'long') ? 4 : 2; }), total: intPkSize, module: objProc_a.module };
					objPkBlocks[strPkFirst].labels.forEach(function(str_a) { objPkOf[str_a] = strPkFirst; objPagedLabel[str_a] = objProc_a.module; });
				}
				objPkBody[strBody] = strPkFirst;
				objPkModes[(strMode_a === 'n') ? 'n' : 't'] = true;
				if (intPkSize > intPkMax) { intPkMax = intPkSize; }
			}
			objParam = null;
		}
		for (intI = 0; intI < (blnBlockParams ? 0 : arrParams.length); intI++)
		{
			if (isWordParam(intI) && (objPkAt[intI] === undefined))
			{
				arrRun.push(varLabel(paramEl(objProc_a, intI)));
			}
			if (!isWordParam(intI) || (objPkAt[intI] !== undefined) || (intI === arrParams.length - 1))
			{
				if ((arrRun.length > 1) && (objParamBlockOf[arrRun[0]] === undefined) && !arrRun.some(function(str_a) { return objPagedLabel[str_a] !== undefined; }))
				{
					objParamBlocks[arrRun[0]] = arrRun;
					arrRun.forEach(function(str_a) { objParamBlockOf[str_a] = arrRun[0]; });
				}
				arrRun = [];
			}
		}

		arrCode.push(strBody + '_c:\t\t; call ' + objProc_a.id + ((strMode_a === 'n') ? ' (normal)' : ' (turbo)'));
		for (intI = 0; intI < (blnBlockParams ? 0 : arrParams.length); intI++)
		{
			objParam = paramEl(objProc_a, intI);
			if (arrParams[intI].isarray || objParam.udt)
			{
				blnPkDe = false;		// (their copies use DE)
			}
			if (arrParams[intI].isarray && objParam.udt)
			{
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a)
				{
					arrCode.push(strIndent + 'pop hl\t\t\t; ' + arrParams[intI].name + '()' + objLeaf_a.path + ' descriptor');
					arrCode.push(strIndent + 'ld de, ' + descLabel(objEl[objParam.full + objLeaf_a.path]));
					arrCode.push(strIndent + 'ld bc, 12');
					arrCode.push(strIndent + 'ldir');
				});
				continue;
			}
			if (arrParams[intI].isarray)
			{
				arrCode.push(strIndent + 'pop hl\t\t\t; ' + arrParams[intI].name + '() descriptor');
				arrCode.push(strIndent + 'ld de, ' + descLabel(objParam));
				arrCode.push(strIndent + 'ld bc, 12');
				arrCode.push(strIndent + 'ldir');
				continue;
			}
			if (objParam.udt)
			{
				// a Type: one address per field
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					arrCode.push(strIndent + 'pop hl\t\t\t; ' + arrParams[intI].name + objLeaf_a.path);
					if (refParam(objProc_a, intI))
					{
						objRefLabel[varLabel(objEl[objParam.full + objLeaf_a.path])] = objProc_a.full;
						arrCode.push(';@REF ' + strBody + ' ' + varLabel(objEl[objParam.full + objLeaf_a.path]));
						return;
					}
					if (stubBack(objProc_a, intI))
					{
						declare(addrLabel(objProc_a, intI) + '_' + intLeaf_a, 'int', 0);
						arrCode.push(strIndent + 'ld (' + addrLabel(objProc_a, intI) + '_' + intLeaf_a + '), hl');
					}
					if (typeOfEl(objEl[objParam.full + objLeaf_a.path]) === 'str')
					{
						stubStrCopy(arrCode, varLabel(objEl[objParam.full + objLeaf_a.path]), strCap(objEl[objParam.full + objLeaf_a.path]), strBody + '_si' + intI + '_' + intLeaf_a);
						return;
					}
					arrCode.push(strIndent + 'ld de, ' + varLabel(objEl[objParam.full + objLeaf_a.path]));
					arrCode.push(strIndent + 'ld bc, ' + leafSize(typeOfEl({ datatype: objLeaf_a.type, full: '' })));
					arrCode.push(strIndent + 'ldir');
				});
				continue;
			}
			strLabel = varLabel(objParam);
			arrCode.push(strIndent + 'pop hl\t\t\t; ' + arrParams[intI].name);
			if (objPkAt[intI] !== undefined)
			{
				// into ntc_pkbuf, side by side: its variable is in the page (ntc_pkin moves them all)
				if (!blnPkDe)
				{
					arrCode.push(strIndent + 'ld de, ntc_pkbuf' + ((objPkAt[intI] > 0) ? ' + ' + objPkAt[intI] : '') + '\t; (the page\'s ' + arrPk.length + ' parameter(s), ' + intPkSize + ' bytes)');
					blnPkDe = true;
				}
				if (typeOfEl(objParam) === 'long')
				{
					arrCode.push(strIndent + 'ld bc, 4');
					arrCode.push(strIndent + 'ldir');
				}
				else
				{
					arrCode.push(strIndent + 'ldi');
					arrCode.push(strIndent + 'ldi');
				}
				strRunDe = '';
				continue;
			}
			blnPkDe = false;		// (the code below uses DE)
			if (refParam(objProc_a, intI))
			{
				// by reference in place: the argument's address into the body's operands (filled in
				// when the body has been laid out: refSiteCode)
				objRefLabel[strLabel] = objProc_a.full;
				arrCode.push(';@REF ' + strBody + ' ' + strLabel);
				continue;
			}
			if (stubBack(objProc_a, intI))
			{
				declare(addrLabel(objProc_a, intI), 'int', 0);
				arrCode.push(strIndent + 'ld (' + addrLabel(objProc_a, intI) + '), hl');
			}
			if (typeOfEl(objParam) === 'str')
			{
				stubStrCopy(arrCode, strLabel, strCap(objParam), strBody + '_si' + intI);
			}
			else if (typeOfEl(objParam) === 'long')
			{
				arrCode.push(strIndent + 'ld de, ' + strLabel);
				arrCode.push(strIndent + 'ld bc, 4');
				arrCode.push(strIndent + 'ldir');
			}
			else if ((objParamBlockOf[strLabel] !== undefined) && (objParamBlocks[objParamBlockOf[strLabel]].indexOf(strLabel) === (intRunAt + 1)) && (strRunDe === objParamBlockOf[strLabel]))
			{
				intRunAt++;			// the next word of the block: DE is already there
				arrCode.push(strIndent + 'ldi');
				arrCode.push(strIndent + 'ldi');
			}
			else if ((objParamBlockOf[strLabel] !== undefined) && (objParamBlocks[objParamBlockOf[strLabel]][0] === strLabel))
			{
				strRunDe = strLabel;		// the first word of a block: DE points at it, the copies run on
				intRunAt = 0;
				arrCode.push(strIndent + 'ld de, ' + strLabel + '\t\t; (the block of ' + objParamBlocks[strLabel].length + ' parameters)');
				arrCode.push(strIndent + 'ldi');
				arrCode.push(strIndent + 'ldi');
			}
			else
			{
				strRunDe = '';
				arrCode.push(strIndent + 'ld e, (hl)');
				arrCode.push(strIndent + 'inc hl');
				arrCode.push(strIndent + 'ld d, (hl)');
				arrCode.push(strIndent + 'ld (' + strLabel + '), de');
			}
		}

		// locals start at 0 / "" on every call (not Static). HL = 0 is loaded once and kept for the
		// numeric locals that follow (a string's clear uses A; an array's or a String * n's clear
		// uses HL, so it is loaded again after one)
		var blnHlZero = false;

		if (!objProc_a.isstatic)
		{
			for (strKey in objEl)
			{
				if (objEl.hasOwnProperty(strKey))
				{
					objLocal = objEl[strKey];
					if ((arrZero.length > 0) && (objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && (arrZero.indexOf(varLabel(objLocal)) >= 0))
					{
						continue;		// cleared by ntc_pcallb
					}
					// a local array (not Static) is cleared on every call, as in VB
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && (objLocal.etype === 'array') && !objLocal.isstatic && !objLocal.udt && !isParamArray(objLocal) && !objLocal.pfield)
					{
						if (isDynArray(objLocal))
						{
							strLabel = descLabel(objLocal);
							intBytes = 12;
						}
						else
						{
							strLabel = arrayLabel(objLocal);
							intBytes = elementSize(objLocal);
							dimsOf(objLocal).forEach(function(objDim_a) { intBytes *= objDim_a.n; });
						}
						blnHlZero = false;
						arrCode.push(strIndent + 'ld hl, ' + strLabel + '\t\t; clear ' + objLocal.id + '()');
						arrCode.push(strIndent + 'ld (hl), 0');
						if (intBytes > 1)
						{
							arrCode.push(strIndent + 'ld de, ' + strLabel + '+1');
							arrCode.push(strIndent + 'ld bc, ' + (intBytes - 1));
							arrCode.push(strIndent + 'ldir');
						}
						continue;
					}
					if ((objLocal.proc === objProc_a.full) && (objLocal.scope === 'local') && ((objLocal.etype === 'var') || (objLocal.etype === 'result')) && !objLocal.isstatic && !objLocal.udt && !objLocal.pfield)
					{
						strLabel = varLabel(objLocal);
						if (fixedLen(objLocal) > 0)
						{
							blnHlZero = false;
							arrCode.push(strIndent + 'ld hl, ' + strLabel + '\t\t; String * ' + fixedLen(objLocal) + ': spaces');
							arrCode.push(strIndent + 'ld b, ' + fixedLen(objLocal));
							arrCode.push(strIndent + 'ld a, \' \'');
							arrCode.push(strIndent + 'ld (hl), a');
							arrCode.push(strIndent + 'inc hl');
							arrCode.push(strIndent + 'djnz $-2');
							arrCode.push(strIndent + 'ld (hl), 0');
						}
						else if (typeOfEl(objLocal) === 'str')
						{
							arrCode.push(strIndent + 'xor a');
							arrCode.push(strIndent + 'ld (' + strLabel + '), a');
						}
						else
						{
							if (!blnHlZero)
							{
								arrCode.push(strIndent + 'ld hl, 0');
								blnHlZero = true;
							}
							arrCode.push(strIndent + 'ld (' + strLabel + '), hl');
							if (typeOfEl(objLocal) === 'long')
							{
								arrCode.push(strIndent + 'ld (' + strLabel + '+2), hl');
							}
						}
					}
				}
			}
		}
		if (blnCompact)
		{
			if (arrBlk.length > 0)
			{
				arrCode.push(strIndent + 'ld hl, ' + strRs + '\t\t; Option CompactCalls: the thread position to rs, ' + (blnBlockParams ? arrParams.length + ' argument(s) copied in, ' : '') + arrZero.length + ' local word(s) cleared, the body (rs + 6) runs');
				arrCode.push(strIndent + 'jp ntc_pcallb' + ((strMode_a === 'n') ? '_n' : ''));
				objCompactModes[(strMode_a === 'n') ? 'zn' : 'zt'] = true;
			}
			else
			{
				arrCode.push(strIndent + 'ld hl, ' + strRs + '\t\t; Option CompactCalls: the thread position to rs, the body (rs + 2) runs');
				arrCode.push(strIndent + 'jp ntc_pcall' + ((strMode_a === 'n') ? '_n' : ''));
			}
			objCompactModes[strMode_a] = true;		// (ntc_pcall / ntc_pret linked in this mode: marked with the stubs' output)
			// the return through ntc_pret too (dw ntc_pret, rs ends the body) when nothing is done
			// on the way back; a ByRef argument written (copied back) or a Tick's flag keep the stub
			var blnRetWork = (objClassKind[objProc_a.module] && objClassKind[objProc_a.module].isl && (objProc_a.id.toLowerCase() === 'tick'));
			for (intI = 0; intI < arrParams.length; intI++)
			{
				if (stubBack(objProc_a, intI)) { blnRetWork = true; }
			}
			if (!blnRetWork)
			{
				objRetCompact[strBody] = true;
				arrProcStubs = arrProcStubs.concat(arrCode);
				return;
			}
		}
		else
		{
		arrCode.push(strIndent + 'ld (' + strRs + '), sp');
		if (isOverlayProc(objProc_a))
		{
			// a class in a page: keep the caller's page, switch the class's in (loading it
			// first). A call from code in the same page (its local entry set ntc_ovl_lc) needs
			// no switch. A class in more than one page: the copy is picked (ntc_ovl_enterc)
			declare(procBase(objProc_a) + '_pg', 'int', 0);
			objStubClass[strBody] = { module: objProc_a.module, proc: objProc_a.full, mode: strMode_a };
			if (objLocalCalled[objProc_a.full])
			{
				arrCode.push(strIndent + 'ld a, (ntc_ovl_lc)\t; called from its own page?');
				arrCode.push(strIndent + 'or a');
				arrCode.push(strIndent + 'jr z, ' + strBody + '_far');
				arrCode.push(strIndent + 'xor a');
				arrCode.push(strIndent + 'ld (ntc_ovl_lc), a');
				arrCode.push(strIndent + 'dec a');
				arrCode.push(strIndent + 'ld (' + procBase(objProc_a) + '_pg), a\t; #FF..: no page back on return');
				arrCode.push(strIndent + 'ld (' + procBase(objProc_a) + '_pg+1), a');
				arrCode.push(strIndent + 'jr ' + strBody + '_in');
				arrCode.push(strBody + '_far:');
			}
			if (objClassKind[objProc_a.module].pages.length > 1)
			{
				arrCode.push(strIndent + 'ld hl, ' + strBody + '_ct\t; its copies (' + objClassKind[objProc_a.module].pages.map(function(str_a) { return objPages[str_a].name; }).join(', ') + ')');
				arrCode.push(strIndent + 'ld de, ' + procBase(objProc_a) + '_pg');
				arrCode.push(strIndent + 'ld ix, ' + strBody + '_in');
				arrCode.push(strIndent + 'jp ntc_ovl_enterc');
				arrCode.push(strBody + '_in:');
				arrCode.push(strIndent + 'ld sp, (ntc_ovl_body)');
			}
			else
			{
				arrCode.push(strIndent + 'ld hl, ' + objClassKind[objProc_a.module].blk + '\t; page ' + objClassKind[objProc_a.module].file);
				arrCode.push(strIndent + 'ld de, ' + procBase(objProc_a) + '_pg');
				arrCode.push(strIndent + 'ld ix, ' + strBody + '_in');
				arrCode.push(strIndent + 'jp ntc_ovl_enter');
				arrCode.push(strBody + '_in:');
				arrCode.push(strIndent + 'ld sp, ' + strBody);
			}
		}
		else
		{
			arrCode.push(strIndent + 'ld sp, ' + strBody);
		}
		if (arrPk.length > 0)
		{
			arrCode.push(strIndent + 'jp ntc_pkin_' + ((strMode_a === 'n') ? 'n' : 't') + '\t\t; the page is in: its parameters from ntc_pkbuf to ' + strPkFirst + ' (dw block, length start the body), then the body');
		}
		else
		{
		arrCode.push(strIndent + exitCode(strMode_a));
		}
		}

		arrCode.push(strBody + '_r:\t\t; end of ' + objProc_a.id);
		// a class in a RAM page: the caller's page comes back FIRST, the arguments are copied back
		// after it (20261116-9) - a caller in another page may have given a variable of its own page
		// (a Paged variable, a parameter in its page). The copies' sources are in main memory
		var intBackAt = arrCode.length;
		var arrBack = [];
		for (intI = 0; intI < arrParams.length; intI++)
		{
			if (stubBack(objProc_a, intI) && paramEl(objProc_a, intI).udt)
			{
				objParam = paramEl(objProc_a, intI);
				udtLeaves(objParam.datatype, '').forEach(function(objLeaf_a, intLeaf_a)
				{
					arrCode.push(strIndent + 'ld de, (' + addrLabel(objProc_a, intI) + '_' + intLeaf_a + ')');
					arrCode.push(strIndent + 'ld hl, ' + varLabel(objEl[objParam.full + objLeaf_a.path]));
					if (typeOfEl(objEl[objParam.full + objLeaf_a.path]) === 'str')
					{
						stubStrCopy(arrCode, '', 0, strBody + '_so' + intI + '_' + intLeaf_a);
						return;
					}
					arrCode.push(strIndent + 'ld bc, ' + leafSize(typeOfEl({ datatype: objLeaf_a.type, full: '' })));
					arrCode.push(strIndent + 'ldir');
				});
				continue;
			}
			if (stubBack(objProc_a, intI))
			{
				objParam = paramEl(objProc_a, intI);
				strLabel = varLabel(objParam);
				if ((typeOfEl(objParam) === 'str') || (typeOfEl(objParam) === 'long'))
				{
					arrCode.push(strIndent + 'ld de, (' + addrLabel(objProc_a, intI) + ')');
					arrCode.push(strIndent + 'ld hl, ' + strLabel);
					if (typeOfEl(objParam) === 'str')
					{
						stubStrCopy(arrCode, '', 0, strBody + '_so' + intI);		// cut at the caller's capacity
					}
					else
					{
						arrCode.push(strIndent + 'ld bc, 4');
						arrCode.push(strIndent + 'ldir');
					}
				}
				else
				{
					arrCode.push(strIndent + 'ld hl, (' + addrLabel(objProc_a, intI) + ')');
					arrCode.push(strIndent + 'ld de, (' + strLabel + ')');
					arrCode.push(strIndent + 'ld (hl), e');
					arrCode.push(strIndent + 'inc hl');
					arrCode.push(strIndent + 'ld (hl), d');
				}
			}
		}
		if (isOverlayProc(objProc_a) && (objMemory.scheme !== 'small'))
		{
			arrBack = arrCode.splice(intBackAt);
		}
		if ((objHookProcs[objProc_a.full] === true) && (strMode_a === 'n'))
		{
			arrCode.push(strIndent + 'ld a, (ntc_hookset)\t; Interrupt hook done: may run again');
			arrCode.push(strIndent + 'ld (ntc_hookon), a');
		}
		if (isOverlayProc(objProc_a) && objLocalCalled[objProc_a.full])
		{
			arrCode.push(strIndent + 'ld hl, (' + procBase(objProc_a) + '_pg)');
			arrCode.push(strIndent + 'ld a, h');
			arrCode.push(strIndent + 'and l');
			arrCode.push(strIndent + 'inc a');
			arrCode.push(strIndent + 'jr z, ' + strBody + '_rb\t; a call from its own page: nothing to switch back');
		}
		if (isOverlayProc(objProc_a) && (objMemory.scheme === 'small'))
		{
			// one overlay area: the caller's page back in it, if another took its place
			arrCode.push(strIndent + 'ld hl, (' + procBase(objProc_a) + '_pg)\t; the caller\'s page back in the overlay area');
			arrCode.push(strIndent + 'ld ix, ' + strBody + '_rb');
			arrCode.push(strIndent + 'jp ntc_ovl_ret');
			arrCode.push(strBody + '_rb:');
		}
		else if (isOverlayProc(objProc_a))
		{
			arrCode.push(strIndent + 'ld sp, (ntc_csp)\t\t; the caller\'s page back');
			arrCode.push(strIndent + 'ld hl, (' + procBase(objProc_a) + '_pg)');
			arrCode.push(strIndent + 'call mem_sel');
			if (objLocalCalled[objProc_a.full])
			{
				arrCode.push(strBody + '_rb:');
			}
			arrCode = arrCode.concat(arrBack);		// (the arguments back: the caller's page is in)
		}
		if (objClassKind[objProc_a.module] && objClassKind[objProc_a.module].isl && (objProc_a.id.toLowerCase() === 'tick'))
		{
			arrCode.push(strIndent + 'xor a\t\t\t; Tick done: it may run again');
			arrCode.push(strIndent + 'ld (ntc_isl + ' + (objClassKind[objProc_a.module].isl.slot * 8 + 4) + '), a');
		}
		arrCode.push(strIndent + 'ld sp, (' + strRs + ')');
		arrCode.push(strIndent + exitCode(strMode_a));

		if (isOverlayProc(objProc_a) && objClassKind[objProc_a.module] && (objClassKind[objProc_a.module].pages.length === 1)
			&& objLocalCalled[objProc_a.full] && !objFarCalled[objProc_a.full])
		{
			objBankStubs[objProc_a.module] = (objBankStubs[objProc_a.module] || []).concat(arrCode);
		}
		else
		{
			arrProcStubs = arrProcStubs.concat(arrCode);
		}
	}

	// ------------------------------------------------------------
	// functions: built in, arrays, procedures
	// ------------------------------------------------------------

	// IIf(cond, a, b) / Choose(n, a, b, ...): the values are worked out first (as
	// in VB), then one is copied into the result by branches
	function chooseValue(strName_a, arrArgs_a, intSlot_a, strTarget_a)
	{
		var arrValues = arrArgs_a.slice(1);
		var blnLong = false;
		var blnStr = false;
		var intI = 0;
		var intId = newId();
		var objSel = arrArgs_a[0];
		var strDest = '';
		var strEnd = 'ch' + intId + '_e';
		var strNext = '';

		for (intI = 0; intI < arrValues.length; intI++)
		{
			blnStr = blnStr || (arrValues[intI].k === 's');
			blnLong = blnLong || (arrValues[intI].k === 'd');
		}
		if (objSel.k === 's')
		{
			error(strName_a + ': the first value must be a number');
			return lit(0);
		}
		// known now: just that value
		if (isConstNum(objSel))
		{
			intI = (strName_a === 'iif') ? ((constNum(objSel) !== 0) ? 0 : 1) : (constNum(objSel) - 1);
			if ((intI >= 0) && (intI < arrValues.length))
			{
				return keepSlot(arrValues[intI], intSlot_a);
			}
			return blnStr ? sv(stringLabel('')) : lit(0);
		}
		// the selector is only read before the one copy that happens, so the
		// result can use this slot (the values sit in the slots after it)
		objSel = numVar(objSel, intSlot_a);
		if (blnStr)
		{
			strDest = strTarget(strTarget_a) ? strTarget_a : stmp(intSlot_a);
		}
		else if (blnLong)
		{
			strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intSlot_a);
		}
		else
		{
			strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);
		}
		for (intI = 0; intI < arrValues.length; intI++)
		{
			strNext = 'ch' + intId + '_' + intI;
			if (strName_a === 'iif')
			{
				if (intI === 0)
				{
					emit('kw_goto_ifzero', [objSel, strNext]);
				}
			}
			else
			{
				emitCompare('<>', objSel, lit(intI + 1));
				emit('kw_goto_iftrue', [strNext]);
			}
			if (blnStr)
			{
				emit('kw_strcpy', [strDest, strOf(arrValues[intI], intSlot_a + arrArgs_a.length + 1).n]);
			}
			else if (blnLong)
			{
				storeLong(arrValues[intI], strDest, intSlot_a + arrArgs_a.length + 1);
			}
			else
			{
				storeNum(arrValues[intI], strDest, intSlot_a + arrArgs_a.length + 2);
			}
			emit('kw_goto', [strEnd]);
			emitLabel(strNext);
		}
		// Choose out of range: 0 / ""
		if (blnStr)
		{
			emit('kw_strcpy', [strDest, stringLabel('')]);
		}
		else if (blnLong)
		{
			emit('kw_l_mov', [llitLabel(0), strDest]);
		}
		else
		{
			emit('kw_ztov', [strDest]);
		}
		emitLabel(strEnd);

		return blnStr ? { k: 's', n: strDest, done: (strDest === strTarget_a) } :
			(blnLong ? { k: 'd', n: strDest, done: (strDest === strTarget_a) } : { k: 'v', n: strDest, done: (strDest === strTarget_a) });
	}

	// Format$ number pattern: text before the first 0 / #, text after the last, the
	// number of 0s (least digits), a comma anywhere = groups of 3. null: no 0 / #
	function formatPattern(strPattern_a)
	{
		var intFirst = strPattern_a.search(/[0#]/);
		var intLast = Math.max(strPattern_a.lastIndexOf('0'), strPattern_a.lastIndexOf('#'));
		var strBody = '';

		if (intFirst < 0)
		{
			return null;
		}
		var strDec = '';

		strBody = strPattern_a.substring(intFirst, intLast + 1);
		// whole numbers only: ".00" prints as ".00"
		if (strBody.indexOf('.') > -1)
		{
			strDec = '.' + new Array((strBody.substr(strBody.indexOf('.') + 1).match(/0/g) || []).length + 1).join('0');
			strBody = strBody.substr(0, strBody.indexOf('.'));
		}

		return {
			pre: strPattern_a.substr(0, intFirst), suf: ((strDec === '.') ? '' : strDec) + strPattern_a.substr(intLast + 1),
			min: Math.max(1, (strBody.match(/0/g) || []).length), group: (strBody.indexOf(',') > -1)
		};
	}

	function formatNumber(int_a, objFmt_a)
	{
		var strDigits = String(Math.abs(int_a));
		var strResult = '';
		var intI = 0;

		while (strDigits.length < objFmt_a.min)
		{
			strDigits = '0' + strDigits;
		}
		if (objFmt_a.group)
		{
			for (intI = 0; intI < strDigits.length; intI++)
			{
				if ((intI > 0) && ((strDigits.length - intI) % 3 === 0))
				{
					strResult += ',';
				}
				strResult += strDigits.charAt(intI);
			}
			strDigits = strResult;
		}

		return ((int_a < 0) ? '-' : '') + objFmt_a.pre + strDigits + objFmt_a.suf;
	}

	function callFunction(strName_a, arrArgs_a, intSlot_a, strTarget_a)
	{
		var strName = strName_a.toLowerCase();
		var objBuiltin = BUILTINS[strName];
		var objElement = null;
		var objA = null;
		var objB = null;
		var objC = null;
		var objResult = null;
		var strDest = '';
		var strNum = '';
		var intI = 0;
		var arrDims = null;
		var objFmt = null;

		objElement = resolve(strName, false, false);
		if ((objElement === null) || (objElement.etype !== 'proc'))
		{
			for (intI = 0; intI < arrArgs_a.length; intI++)
			{
				if ((arrArgs_a[intI].k === 'a') && !((intI === 0) && ((strName === 'lbound') || (strName === 'ubound') || (strName === 'join') || (strName === 'join$'))))
				{
					error(wholeMsg(arrArgs_a[intI].el));
					return lit(0);
				}
			}
		}
		if (((strName === 'lbound') || (strName === 'ubound')) && ((objElement === null) || (objElement.etype !== 'proc')))
		{
			if ((arrArgs_a.length < 1) || (arrArgs_a[0].k !== 'a') || (arrArgs_a[0].el.etype !== 'array'))
			{
				error(strName + ' needs an array');
				return lit(0);
			}
			if (arrArgs_a[0].el.udt)
			{
				arrArgs_a[0] = { k: 'a', el: objEl[arrArgs_a[0].el.full + udtLeaves(arrArgs_a[0].el.datatype, '')[0].path] };
			}
			if (isDescArray(arrArgs_a[0].el))
			{
				intI = (arrArgs_a.length > 1) ? ((arrArgs_a[1].k === 'l') ? arrArgs_a[1].v : 0) : 1;
				if ((intI !== 1) && (intI !== 2))
				{
					error(strName + ': dimension must be 1 or 2');
					return lit(0);
				}
				strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);
				emit('kw_' + strName, [offsetLabel(descLabel(arrArgs_a[0].el), 2 * (intI - 1)), strDest]);
				return { k: 'v', n: strDest, done: (strDest === strTarget_a) };
			}
			arrDims = dimsOf(arrArgs_a[0].el);
			intI = (arrArgs_a.length > 1) ? ((arrArgs_a[1].k === 'l') ? arrArgs_a[1].v : 0) : 1;
			if ((intI < 1) || (intI > arrDims.length))
			{
				error(strName + ': dimension must be a number from 1 to ' + arrDims.length);
				return lit(0);
			}
			return lit((strName === 'lbound') ? arrDims[intI - 1].lo : arrDims[intI - 1].lo + arrDims[intI - 1].n - 1);
		}
		if ((objElement !== null) && (objElement.etype === 'array'))
		{
			return arrayGet(objElement, arrArgs_a, intSlot_a, strTarget_a);
		}
		if ((objElement !== null) && (objElement.etype === 'proc'))
		{
			return procCall(objElement, arrArgs_a, true, intSlot_a, strTarget_a);
		}
		if ((objElement !== null) && (objElement.etype === 'result'))
		{
			error('recursion is not supported: ' + strName + ' calls itself');
			return lit(0);
		}
		if ((objElement !== null) && (objElement.etype !== 'const') && (objBuiltin === undefined))
		{
			error(strName + ' is not an array or function');
			return lit(0);
		}
		if (objBuiltin === undefined)
		{
			error(libClassMissing(strName) || ('unknown function or array: ' + strName));
			return lit(0);
		}
		if ((arrArgs_a.length < objBuiltin[0]) || (arrArgs_a.length > objBuiltin[1]))
		{
			error(strName + ' needs ' + objBuiltin[0] + ((objBuiltin[1] > objBuiltin[0]) ? ' or ' + objBuiltin[1] : '') + ' argument' + ((objBuiltin[1] > 1) ? 's' : ''));
			return (objBuiltin[2] === 's') ? sv(stringLabel('')) : lit(0);
		}

		strName = strName.replace(/\$$/, '');
		objA = arrArgs_a[0];
		objB = arrArgs_a[1];
		objC = arrArgs_a[2];

		if ((strName === 'iif') || (strName === 'choose'))
		{
			return chooseValue(strName, arrArgs_a, intSlot_a, strTarget_a);
		}
		if (strName === 'strcomp')
		{
			// (a < b) - (a > b): -1, 0 or 1
			if ((objA.k !== 's') || (objB.k !== 's'))
			{
				error('StrComp needs strings');
				return lit(0);
			}
			binaryOp('<', objA, objB, intSlot_a, tmp(intSlot_a));
			binaryOp('>', objA, objB, intSlot_a + 1, tmp(intSlot_a + 1));
			return binaryOp('-', vr(tmp(intSlot_a)), vr(tmp(intSlot_a + 1)), intSlot_a, strTarget_a);
		}

		// string results: into the target if it is a string var, else stmp
		if (objBuiltin[2] === 's')
		{
			strDest = strTarget(strTarget_a) ? strTarget_a : stmp(intSlot_a);
			switch (strName)
			{
				case 'left':
				case 'right':
					emit('kw_str' + strName, [strDest, strArgOf(objA, intSlot_a), numAddr(objB, intSlot_a + 1)]);
					break;
				case 'mid':
					emit('kw_strmid', [strDest, strArgOf(objA, intSlot_a), numAddr(objB, intSlot_a + 1), (objC !== undefined) ? numAddr(objC, intSlot_a + 2) : litLabel(255)]);
					break;
				case 'chr':
					if (objA.k === 'l')
					{
						return sv(stringLabel(String.fromCharCode(objA.v & 255)));
					}
					emit('kw_strchr', [strDest, numAddr(objA, intSlot_a)]);
					break;
				case 'str':
				case 'cstr':
					if (objA.k === 's')
					{
						return objA;
					}
					if (isConstNum(objA))
					{
						return sv(stringLabel(((strName === 'str') && (constNum(objA) >= 0) ? ' ' : '') + String(constNum(objA))));
					}
					if (objA.k === 'd')
					{
						emit((strName === 'str') ? 'kw_l_str' : 'kw_l_cstr', [strDest, objA.n]);
						break;
					}
					emit((strName === 'str') ? 'kw_strstr' : 'kw_strcstr', [strDest, numAddr(objA, intSlot_a)]);
					break;
				case 'hex':
					if (objA.k === 'l')
					{
						return sv(stringLabel((objA.v & 0xffff).toString(16).toUpperCase()));
					}
					if ((objA.k === 'd') && (objA.lv !== undefined))
					{
						return sv(stringLabel((objA.lv >>> 0).toString(16).toUpperCase()));
					}
					if (objA.k === 'd')
					{
						emit('kw_l_hex', [strDest, objA.n]);
						break;
					}
					emit('kw_strhex', [strDest, numAddr(objA, intSlot_a)]);
					break;
				case 'space':
				case 'spc':
					emit('kw_strspace', [strDest, numAddr(objA, intSlot_a)]);
					break;
				case 'string':
					if (objB.k === 's')
					{
						emit('kw_strasc', [objB.n, tmp(intSlot_a + 1)]);
						objB = vr(tmp(intSlot_a + 1));
					}
					emit('kw_strstring', [strDest, numAddr(objA, intSlot_a), numAddr(objB, intSlot_a + 1)]);
					break;
				case 'ucase':
				case 'lcase':
				case 'ltrim':
				case 'rtrim':
				case 'trim':
					emit('kw_str' + strName, [strDest, strArgOf(objA, intSlot_a)]);
					break;
				case 'replace':
					emit('kw_strreplace', [strDest, strArgOf(objA, intSlot_a), strArgOf(objB, intSlot_a + 1), strArgOf(objC, intSlot_a + 2)]);
					break;
				case 'join':
					if ((objA.k !== 'a') || (objA.el.etype !== 'array') || objA.el.udt || (typeOfEl(objA.el) !== 'str'))
					{
						error('Join needs a String array');
						return sv(stringLabel(''));
					}
					if (!isDescArray(objA.el) && (dimsOf(objA.el).length !== 1))
					{
						error('Join: 1 dimension arrays only');
						return sv(stringLabel(''));
					}
					emit('kw_strjoin', [strDest, arrayDesc(objA.el), (objB !== undefined) ? strArgOf(objB, intSlot_a + 1) : stringLabel(' ')]);
					break;
				case 'format':
					if (objA.k === 's')
					{
						return objA;
					}
					if (objB === undefined)
					{
						return callFunction('cstr', [objA], intSlot_a, strTarget_a);
					}
					if ((objB.k !== 's') || !/^str\d+$/.test(objB.n))
					{
						error('Format$: the pattern must be a constant string');
						return sv(stringLabel(''));
					}
					objFmt = formatPattern(arrStrings[parseInt(objB.n.substr(3), 10)].text);
					if (objFmt === null)
					{
						return objB;		// no 0 / # in it: the text itself
					}
					if (isConstNum(objA))
					{
						return sv(stringLabel(formatNumber(constNum(objA), objFmt)));
					}
					emit((objA.k === 'd') ? 'kw_l_strfmt' : 'kw_strfmt', [strDest, (objA.k === 'd') ? objA.n : numAddr(objA, intSlot_a), objFmt.min, objFmt.group ? 1 : 0, stringLabel(objFmt.pre), stringLabel(objFmt.suf)]);
					break;
				case 'strreverse':
					emit('kw_strrev', [strDest, strArgOf(objA, intSlot_a)]);
					break;
				case 'oct':
					if (objA.k === 'l')
					{
						return sv(stringLabel((objA.v & 0xffff).toString(8)));
					}
					emit('kw_stroct', [strDest, numAddr(objA, intSlot_a)]);
					break;
				default:
					break;
			}
			return sv(strDest);
		}

		// number results
		strDest = numTarget(strTarget_a) ? strTarget_a : tmp(intSlot_a);

		switch (strName)
		{
			case 'len':
			case 'asc':
			case 'val':
				if (objA.k !== 's')
				{
					if ((strName === 'len') || (strName === 'asc'))
					{
						error(strName + ' needs a string');
						return lit(0);
					}
					return objA;
				}
				if ((strName === 'val') && longTarget(strTarget_a))
				{
					emit('kw_l_val', [objA.n, strTarget_a]);
					return { k: 'd', n: strTarget_a, done: true };
				}
				emit((strName === 'len') ? 'kw_strlen' : ((strName === 'asc') ? 'kw_strasc' : 'kw_strval'), [objA.n, strDest]);
				break;
			case 'instrrev':
				if ((objA.k !== 's') || (objB.k !== 's'))
				{
					error('InStrRev needs strings');
					return lit(0);
				}
				objA = foldStr(objA, intSlot_a);
				objB = foldStr(objB, intSlot_a + 1);
				emit('kw_strinstrrev', [objA.n, objB.n, (objC !== undefined) ? numAddr(objC, intSlot_a + 2) : litLabel(-1), strDest]);
				break;
			case 'sqr':
				if (objA.k === 'l')
				{
					return lit((objA.v < 0) ? 0 : Math.floor(Math.sqrt(objA.v)));
				}
				emit('kw_sqr', [numAddr(objA, intSlot_a), strDest]);
				break;
			case 'instr':
				if (arrArgs_a.length === 2)
				{
					objC = objB;
					objB = objA;
					objA = lit(1);
				}
				if ((objB.k !== 's') || (objC.k !== 's'))
				{
					error('InStr needs strings');
					return lit(0);
				}
				objB = foldStr(objB, intSlot_a + 1);
				objC = foldStr(objC, intSlot_a + 2);
				emit('kw_strinstr', [numAddr(objA, intSlot_a), objB.n, objC.n, strDest]);
				break;
			case 'clng':
				// to a Long: text with kw_l_val, an Integer sign extended
				if (isConstNum(objA))
				{
					return { k: 'd', n: llitLabel(constNum(objA)), lv: constNum(objA) | 0 };
				}
				if (objA.k === 'd')
				{
					return keepSlot(objA, intSlot_a);
				}
				strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intSlot_a);
				if (objA.k === 's')
				{
					emit('kw_l_val', [objA.n, strDest]);
				}
				else
				{
					emit('kw_l_itol', [numAddr(objA, intSlot_a), strDest]);
				}
				return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
			case 'cint':
				if (objA.k === 'd')
				{
					return numVar(objA, intSlot_a);
				}
				if (objA.k === 's')
				{
					emit('kw_strval', [objA.n, strDest]);
					break;
				}
				return keepSlot(objA, intSlot_a);
			case 'int':
			case 'fix':
				if (objA.k === 's')
				{
					emit('kw_strval', [objA.n, strDest]);
					break;
				}
				return keepSlot(objA, intSlot_a);
			case 'cbool':
				if (isConstNum(objA))
				{
					return lit((constNum(objA) !== 0) ? -1 : 0);
				}
				if (objA.k === 'd')
				{
					return binaryOp('<>', objA, lit(0), intSlot_a, strTarget_a);
				}
				return binaryOp('<>', numVar(objA, intSlot_a), lit(0), intSlot_a, strTarget_a);
			case 'cbyte':
				return binaryOp('AND', objA, lit(255), intSlot_a, strTarget_a);
			default:
				if (objA.k === 's')
				{
					error('string used in a number expression');
					return lit(0);
				}
				if (objA.k === 'l')
				{
					if (strName === 'abs')
					{
						return lit(Math.abs(objA.v));
					}
					if (strName === 'sgn')
					{
						return lit((objA.v > 0) ? 1 : ((objA.v < 0) ? -1 : 0));
					}
				}
				if (objA.k === 'd')
				{
					if ((objA.lv !== undefined) && (strName === 'abs'))
					{
						return numLit(Math.abs(objA.lv));
					}
					if ((objA.lv !== undefined) && (strName === 'sgn'))
					{
						return lit((objA.lv > 0) ? 1 : ((objA.lv < 0) ? -1 : 0));
					}
					if (strName === 'abs')
					{
						strDest = longTarget(strTarget_a) ? strTarget_a : ltmp(intSlot_a);
						emit('kw_l_abs', [objA.n, strDest]);
						return { k: 'd', n: strDest, done: (strDest === strTarget_a) };
					}
					if (strName === 'sgn')
					{
						emit('kw_l_sgn', [objA.n, strDest]);
						objResult = vr(strDest);
						objResult.done = (strDest === strTarget_a);
						return objResult;
					}
					objA = numVar(objA, intSlot_a);
				}
				noteUse(objA, 'n');
				switch (strName)
				{
					case 'abs': emit('kw_absv', [numVar(objA, intSlot_a), strDest]); break;
					case 'sgn': emit('kw_sgnv', [numVar(objA, intSlot_a), strDest]); break;
					case 'peek': emit((objA.k === 'l') ? 'kw_lptrtov8' : 'kw_vptrtov8', [objA, strDest]); break;
					case 'deek': emit((objA.k === 'l') ? 'kw_lptrtov' : 'kw_vptrtov', [objA, strDest]); break;
					case 'rnd': emit((objA.k === 'l') ? 'kw_rndl' : 'kw_rndv', [objA, strDest]); break;
					case 'inp': emit('kw_inp', [numAddr(objA, intSlot_a), strDest]); break;
					default: error('function not supported: ' + strName); break;
				}
				break;
		}

		objResult = vr(strDest);
		objResult.done = (strDest === strTarget_a);

		return objResult;
	}

	function strArgOf(objOp_a, intSlot_a)
	{
		if (objOp_a.k !== 's')
		{
			return strOf(objOp_a, intSlot_a).n;
		}

		return objOp_a.n;
	}

	// AddressOf Proc: a read only word holding the address of the procedure's call
	// stub for the mode at this line (call it with CallAddr)
	function addressOf(strName_a)
	{
		var objProc = resolve(strName_a, false, false);
		var strLabel = '';

		if ((objProc === null) || (objProc.etype !== 'proc'))
		{
			error('AddressOf needs a Sub or Function: ' + strName_a);
			return lit(0);
		}
		if (intPass === 1)
		{
			arrScanProcCalls.push({ from: strProc, to: objProc.full, mode: strMode, line: intLine, file: strFile, root: true });
		}
		strLabel = 'ap_' + procLabel(objProc, kwMode()) + '_c';
		if (objLits[strLabel] === undefined)
		{
			objLits[strLabel] = procLabel(objProc, kwMode()) + '_c';
			arrLits.push(strLabel);
		}

		return vr(strLabel);
	}

	// VarPtr(name): a read only word holding the address of a variable (its value; a
	// String: its first character) or of a fixed size array's first element
	function varPtr(strName_a)
	{
		var objElement = resolve(strName_a, false, false);
		var strTarget = '';
		var strLabel = '';

		if ((objElement !== null) && (objElement.etype === 'array') && !isDescArray(objElement) && !objElement.udt)
		{
			strTarget = arrayLabel(objElement);
		}
		else if ((objElement !== null) && ((objElement.etype === 'var') || (objElement.etype === 'param') || (objElement.etype === 'result')) && !objElement.udt)
		{
			strTarget = varLabel(objElement);
		}
		else
		{
			error('VarPtr needs a variable or a fixed size array: ' + strName_a);
			return lit(0);
		}
		noteWrite(objElement);		// memory behind it may be written (Load, #asm)
		strLabel = 'vp_' + strTarget;
		if (objLits[strLabel] === undefined)
		{
			objLits[strLabel] = strTarget;
			arrLits.push(strLabel);
		}

		return vr(strLabel);
	}

	// a name on its own in an expression
	function operand(strToken_a, arrStack_a, intBase_a)
	{
		var strUpper = strToken_a.toUpperCase();
		var intValue = parseNumber(strToken_a);
		var objElement = null;
		var objValue = null;
		var objResult = lit(0);
		var objConst = null;
		var strTemp = '';

		if (strToken_a.substr(0, 1) === '"')
		{
			return sv(stringLabel(tokenText(strToken_a)));
		}
		if (!isNaN(intValue))
		{
			if (intValue > 4294967295)
			{
				error('number too big: ' + strToken_a);
			}
			return numToken(strToken_a, intValue);
		}
		if (/^\d*\.\d+$/.test(strToken_a))
		{
			error('decimal numbers are not supported (16 bit integers): ' + strToken_a);
			return lit(0);
		}
		if (strUpper === 'TRUE')
		{
			return lit(-1);
		}
		if (strUpper === 'FALSE')
		{
			return lit(0);
		}
		if (!/^[a-z_][\w.]*[$%&!#@]?$/i.test(strToken_a))
		{
			error('bad value: ' + strToken_a);
			return lit(0);
		}

		objElement = resolve(strToken_a, false, false);
		if ((objElement === null) && /^__addressof_/i.test(strToken_a))
		{
			return addressOf(strToken_a.substr(12).replace(/__dot__/gi, '.'));
		}
		if ((objElement === null) && /^__varptr_/i.test(strToken_a))
		{
			return varPtr(strToken_a.substr(9).replace(/__dot__/gi, '.'));
		}
		if ((objElement === null) && ((strUpper === 'INKEY$') || (strUpper === 'INKEY')) && consoleVia())
		{
			// the project's own StdIO: GetKey (Inkey$ = Chr$ of it, Chr$(0) = "")
			materialize(arrStack_a, intBase_a);
			objValue = consoleCall('GetKey', [], intBase_a + arrStack_a.length);
			if ((objValue === null) || (strUpper === 'INKEY'))
			{
				return (objValue === null) ? lit(0) : objValue;
			}
			strTemp = stmp(intBase_a + arrStack_a.length);
			emit('kw_strchr', [strTemp, numAddr(objValue, intBase_a + arrStack_a.length)]);
			return sv(strTemp);
		}
		if ((objElement === null) && (strUpper === 'INKEY$'))
		{
			strTemp = stmp(intBase_a + arrStack_a.length);
			emit('kw_inkeys', [strTemp]);
			return sv(strTemp);
		}
		if ((objElement === null) && ((strUpper === 'INKEY') || (strUpper === 'TICKS') || (strUpper === 'TIMER')))
		{
			materialize(arrStack_a, intBase_a);
			strTemp = tmp(intBase_a + arrStack_a.length);
			emit((strUpper === 'INKEY') ? 'kw_inkey' : 'kw_ticks', [strTemp]);
			return vr(strTemp);
		}
		if (objElement === null)
		{
			objElement = resolve(strToken_a, true, false);
		}
		if (objElement === null)
		{
			error('not found: ' + strToken_a);
			return lit(0);
		}

		switch (objElement.etype)
		{
			case 'const':
				objConst = constValue(objElement);
				return (objConst.k === 'str') ? sv(stringLabel(objConst.text)) : objConst;
			case 'array':
				// a whole array: only as a procedure argument or in LBound / UBound
				return { k: 'a', el: objElement, n: '' };
			case 'proc':
				if ((objElement.kind === 'function') || (objElement.kind === 'propget'))
				{
					materialize(arrStack_a, intBase_a);
					return procCall(objElement, [], true, intBase_a + arrStack_a.length, null);
				}
				error(strToken_a + ' is a Sub, it has no value');
				return lit(0);
			case 'type':
				error(strToken_a + ' is a Type');
				return lit(0);
			default:
				if (objElement.udt)
				{
					return { k: 'a', el: objElement, n: '' };		// a whole Type: only as an argument
				}
				if (isClass(objElement.datatype || ''))
				{
					error(strToken_a + ' needs a .member');
					return lit(0);
				}
				if (typeOfEl(objElement) === 'str')
				{
					objResult = sv(varLabel(objElement));
				}
				else if (typeOfEl(objElement) === 'long')
				{
					objResult = { k: 'd', n: varLabel(objElement) };
				}
				else
				{
					objResult = vr(varLabel(objElement));
				}
				objResult.el = objElement;
				return objResult;
		}
	}

	// rewrite a(i).field -> a.field(i) (arrays of a Type)
	function rewriteFields(str_a)
	{
		var strResult = str_a;
		var strLast = '';

		while (strLast !== strResult)
		{
			strLast = strResult;
			strResult = strResult.replace(/([a-z_][\w.]*)\(([^()"]*)\)\.([a-z_]\w*)/gi, '$1.$3($2)');
		}

		return strResult;
	}

	// VarPtr(name(i)) - an element's address: VarPtr(name) + (i - the lower bound) * its size (a
	// fixed size array of one dimension); anything else in VarPtr's brackets an error (it was
	// compiled as a value, its address 0 - a copy to it wrote over the bottom of memory)
	function varPtrElements(strExpr_a)
	{
		var strOut = '';
		var strRest = strExpr_a;
		var arrMatch = null;
		var intI = 0;
		var intDepth = 0;
		var intStart = 0;
		var intEnd = 0;
		var strName = '';
		var strIndex = '';
		var objElement = null;
		var strLow = '0';
		var arrTo = null;
		var blnDone = false;

		while (!blnDone)
		{
			arrMatch = strRest.match(/\bvarptr\s*\(\s*([a-z_][\w.]*)\s*\(/i);
			if (arrMatch === null)
			{
				strOut = strOut + strRest;
				blnDone = true;
			}
			else
			{
				strName = arrMatch[1];
				intStart = arrMatch.index + arrMatch[0].length;
				intDepth = 1;
				intI = intStart;
				while ((intI < strRest.length) && (intDepth > 0))
				{
					if (strRest.charAt(intI) === '"')
					{
						intI = strRest.indexOf('"', intI + 1);
						if (intI < 0)
						{
							intI = strRest.length;
						}
					}
					else if (strRest.charAt(intI) === '(')
					{
						intDepth = intDepth + 1;
					}
					else if (strRest.charAt(intI) === ')')
					{
						intDepth = intDepth - 1;
					}
					intI = intI + 1;
				}
				strIndex = strRest.substring(intStart, intI - 1);
				intEnd = intI;
				while ((intEnd < strRest.length) && /\s/.test(strRest.charAt(intEnd)))
				{
					intEnd = intEnd + 1;
				}
				objElement = resolve(strName, false, false);
				if ((intDepth !== 0) || (strRest.charAt(intEnd) !== ')') || (objElement === null) || (objElement.etype !== 'array') || isDescArray(objElement) || objElement.udt || (objElement.dims === null) || (objElement.dims.length !== 1) || (strIndex.indexOf(',') >= 0))
				{
					error('VarPtr(' + strName + '(...)): an element of a fixed size array of one dimension only (else VarPtr(' + strName + '))');
					strOut = strOut + strRest.substring(0, arrMatch.index) + '0';
					strRest = (strRest.charAt(intEnd) === ')') ? strRest.substring(intEnd + 1) : strRest.substring(intEnd);
				}
				else
				{
					strLow = '0';
					arrTo = objElement.dims[0].toLowerCase().split(/\s+to\s+/);
					if (arrTo.length > 1)
					{
						strLow = arrTo[0];
					}
					strOut = strOut + strRest.substring(0, arrMatch.index) + '(VarPtr(' + strName + ') + ((' + strIndex + ') - (' + strLow + ')) * ' + elementSize(objElement) + ')';
					strRest = strRest.substring(intEnd + 1);
				}
			}
		}

		return strOut;
	}

	function toPostfix(strExpr_a)
	{
		// AddressOf Name -> one operand token
		var strExpr = varPtrElements(trim(strExpr_a)).replace(/\baddressof\s+([a-z_][\w.]*)/gi, function(strAll_a, strName_a)
		{
			return '__addressof_' + strName_a.replace(/\./g, '__dot__');
		}).replace(/\bvarptr\s*\(\s*([a-z_][\w.]*[$%&]?)\s*\)/gi, function(strAll_a, strName_a)
		{
			// VarPtr(name) -> one operand token
			return '__varptr_' + strName_a.replace(/\$/g, '').replace(/\./g, '__dot__');
		});
		var strPostfix = IFtoPF(rewriteFields(strExpr), []);

		return (strPostfix.length > 0) ? strPostfix.split(' ') : [];
	}

	// compile an expression. strTarget_a (optional) receives the last
	// operation directly. intBase_a = first temp number this may use.
	function compileExpr(strExpr_a, strTarget_a, intBase_a)
	{
		if (/^\s*$/.test(strExpr_a))
		{
			error('missing value');
			return lit(0);
		}

		return compilePostfix(toPostfix(strExpr_a), strTarget_a, intBase_a || 0, strExpr_a);
	}

	function compilePostfix(arrTokens_a, strTarget_a, intBase_a, strText_a)
	{
		var arrArgs = [];
		var arrMatch = null;
		var arrStack = [];
		var blnLast = false;
		var intBase = intBase_a || 0;
		var intCount = 0;
		var intI = 0;
		var objA = null;
		var objB = null;
		var objResult = null;
		var strToken = '';

		for (intI = 0; intI < arrTokens_a.length; intI++)
		{
			strToken = arrTokens_a[intI];
			blnLast = (intI === arrTokens_a.length - 1);

			if (strToken === '?')
			{
				error('bad expression: ' + strText_a);
				return lit(0);
			}
			else if (BINARY[strToken] !== undefined)
			{
				if (arrStack.length < 2)
				{
					error('bad expression: ' + strText_a);
					return lit(0);
				}
				materialize(arrStack, intBase);
				objB = arrStack.pop();
				objA = arrStack.pop();
				if ((objA.k === 'a') || (objB.k === 'a'))
				{
					error(wholeMsg(((objA.k === 'a') ? objA : objB).el));
					return lit(0);
				}
				arrStack.push(binaryOp(strToken, objA, objB, intBase + arrStack.length, blnLast ? strTarget_a : null));
			}
			else if ((strToken === 'NEG') || (strToken === 'NOT'))
			{
				if (arrStack.length < 1)
				{
					error('bad expression: ' + strText_a);
					return lit(0);
				}
				materialize(arrStack, intBase);
				objA = arrStack.pop();
				if (objA.k === 'a')
				{
					error(wholeMsg(objA.el));
					return lit(0);
				}
				arrStack.push(unaryOp(strToken, objA, intBase + arrStack.length, blnLast ? strTarget_a : null));
			}
			else if ((arrMatch = strToken.match(/^(.+)@(\d+)$/)))
			{
				intCount = parseInt(arrMatch[2], 10);
				if (arrStack.length < intCount)
				{
					error('bad expression: ' + strText_a);
					return lit(0);
				}
				materialize(arrStack, intBase);
				arrArgs = arrStack.splice(arrStack.length - intCount, intCount);
				objResult = callFunction(arrMatch[1], arrArgs, intBase + arrStack.length, blnLast ? strTarget_a : null);
				// a function result is overwritten by the next call: keep it
				if (objResult && objResult.fres && !blnLast)
				{
					if (objResult.k === 's')
					{
						emit('kw_strcpy', [stmp(intBase + arrStack.length), objResult.n]);
						objResult = sv(stmp(intBase + arrStack.length));
					}
					else if (objResult.k === 'd')
					{
						emit('kw_l_mov', [objResult.n, ltmp(intBase + arrStack.length)]);
						objResult = { k: 'd', n: ltmp(intBase + arrStack.length) };
					}
					else
					{
						emit('kw_vtov', [objResult, tmp(intBase + arrStack.length)]);
						objResult = vr(tmp(intBase + arrStack.length));
					}
				}
				arrStack.push(objResult || lit(0));
			}
			else
			{
				arrStack.push(operand(strToken, arrStack, intBase));
			}
		}

		if (arrStack.length !== 1)
		{
			error('bad expression: ' + strText_a);
			return lit(0);
		}
		if (arrStack[0].k === 'a')
		{
			error(wholeMsg(arrStack[0].el));
			return lit(0);
		}

		return arrStack[0];
	}

	// expression type without making code: 's' or 'n'
	function exprType(strExpr_a)
	{
		return typeOfTokens(toPostfix(strExpr_a));
	}

	function typeOfTokens(arrTokens_a)
	{
		var arrArgTypes = [];
		var arrTokens = arrTokens_a;
		var arrStack = [];
		var arrMatch = null;
		var intI = 0;
		var objElement = null;
		var objConst = null;
		var strA = '';
		var strB = '';
		var strName = '';
		var strToken = '';

		for (intI = 0; intI < arrTokens.length; intI++)
		{
			strToken = arrTokens[intI];
			if (BINARY[strToken] !== undefined)
			{
				strB = arrStack.pop() || 'n';
				strA = arrStack.pop() || 'n';
				if (strToken === '&')
				{
					arrStack.push('s');
				}
				else if (strToken === '+')
				{
					arrStack.push(((strA === 's') || (strB === 's')) ? 's' : 'n');
				}
				else
				{
					arrStack.push('n');
				}
			}
			else if ((strToken === 'NEG') || (strToken === 'NOT'))
			{
				arrStack.pop();
				arrStack.push('n');
			}
			else if ((arrMatch = strToken.match(/^(.+)@(\d+)$/)))
			{
				arrArgTypes = arrStack.splice(arrStack.length - parseInt(arrMatch[2], 10), parseInt(arrMatch[2], 10));
				strName = arrMatch[1].toLowerCase();
				if ((BUILTINS[strName] !== undefined) && (BUILTINS[strName][2] === '?'))
				{
					arrStack.push((arrArgTypes.slice(1).indexOf('s') > -1) ? 's' : 'n');	// IIf / Choose: like their values
					continue;
				}
				objElement = resolve(rewriteFields(strName), false, false);
				if ((objElement !== null) && ((objElement.etype === 'array') || (objElement.etype === 'proc')))
				{
					arrStack.push((objElement.etype === 'proc') ? ((typeOfEl(objEl[objElement.full + '.' + objElement.id] || { datatype: objElement.datatype, full: '' }) === 'str') ? 's' : 'n') : ((typeOfEl(objElement) === 'str') ? 's' : 'n'));
				}
				else if (BUILTINS[strName] !== undefined)
				{
					arrStack.push(BUILTINS[strName][2]);
				}
				else
				{
					arrStack.push('n');
				}
			}
			else if (strToken.substr(0, 1) === '"')
			{
				arrStack.push('s');
			}
			else
			{
				objElement = /^[a-z_][\w.]*[$%&!#@]?$/i.test(strToken) ? resolve(strToken, false, false) : null;
				if (objElement === null)
				{
					arrStack.push((strToken.substr(strToken.length - 1) === '$') ? 's' : 'n');
				}
				else if (objElement.etype === 'const')
				{
					objConst = constValue(objElement);
					arrStack.push((objConst.k === 'str') ? 's' : 'n');
				}
				else if (objElement.etype === 'proc')
				{
					arrStack.push((typeOfEl(objEl[objElement.full + '.' + objElement.id] || { datatype: objElement.datatype, full: '' }) === 'str') ? 's' : 'n');
				}
				else
				{
					arrStack.push((typeOfEl(objElement) === 'str') ? 's' : 'n');
				}
			}
		}

		return (arrStack.length > 0) ? arrStack[arrStack.length - 1] : 'n';
	}

	// value as a literal or a var (flags become a temp)
	function compileValue(strExpr_a, intBase_a)
	{
		var objResult = compileExpr(strExpr_a, null, intBase_a);

		if (objResult.k === 'f')
		{
			emit('kw_ftov', [tmp(intBase_a)]);
			objResult = vr(tmp(intBase_a));
		}
		else if (objResult.k === 's')
		{
			error('string used where a number is needed');
			objResult = lit(0);
		}
		else if (objResult.k === 'd')
		{
			objResult = (objResult.lv !== undefined) ? lit(objResult.lv) : numVar(objResult, intBase_a);
		}

		return objResult;
	}

	function emitAssignLiteral(int_a, strDest_a)
	{
		if (int_a === 0)
		{
			emit('kw_ztov', [strDest_a]);
		}
		else
		{
			emit('kw_ltov', [int_a, strDest_a]);
		}
	}

	function compileAssign(strDest_a, strExpr_a, intBase_a)
	{
		return storeNum(compileExpr(strExpr_a, strDest_a, intBase_a), strDest_a, intBase_a || 0);
	}

	// put a number result into a Long variable
	function storeLong(objResult_a, strDest_a, intBase_a)
	{
		if (objResult_a.done)
		{
			return objResult_a;
		}
		switch (objResult_a.k)
		{
			case 'd':
				if (objResult_a.n !== strDest_a)
				{
					emit('kw_l_mov', [objResult_a.n, strDest_a]);
				}
				break;
			case 'l':
				emit('kw_l_mov', [llitLabel(constNum(objResult_a)), strDest_a]);
				break;
			case 'f':
				emit('kw_ftov', [tmp(intBase_a)]);
				emit('kw_l_itol', [tmp(intBase_a), strDest_a]);
				break;
			case 's':
				emit('kw_l_val', [objResult_a.n, strDest_a]);	// VB turns text into a number
				break;
			default:
				emit('kw_l_itol', [objResult_a.n, strDest_a]);
				break;
		}

		return objResult_a;
	}

	// put a result into a number variable (Integer or Long)
	function storeNum(objResult_a, strDest_a, intBase_a)
	{
		var objResult = objResult_a;

		if (isLongLabel(strDest_a))
		{
			return storeLong(objResult, strDest_a, intBase_a);
		}
		if (objResult.done)
		{
			return objResult;
		}
		if (objResult.k === 'd')
		{
			if (objResult.lv !== undefined)
			{
				emitAssignLiteral(s16(objResult.lv), strDest_a);
			}
			else
			{
				emit('kw_l_ltoi', [objResult.n, strDest_a]);
			}
			return objResult;
		}

		if (objResult.k === 'l')
		{
			emitAssignLiteral(objResult.v, strDest_a);
		}
		else if (objResult.k === 'f')
		{
			emit('kw_ftov', [strDest_a]);
		}
		else if (objResult.k === 's')
		{
			emit('kw_strval', [objResult.n, strDest_a]);	// VB turns text into a number
		}
		else if (objResult.n !== strDest_a)
		{
			emit('kw_vtov', [objResult, strDest_a]);
		}

		return objResult;
	}

	function compileStringAssign(strDest_a, strExpr_a)
	{
		var objResult = compileExpr(strExpr_a, strScalar(strDest_a) ? strDest_a : null, 0);

		if (objResult.done)
		{
			return;
		}
		if (isConstNum(objResult))
		{
			objResult = strOf(objResult, 0);
		}
		if (objResult.k !== 's')
		{
			// VB turns a number into text: straight in when the target is long enough,
			// else through a temp and a store that cuts
			if (strTarget(strDest_a))
			{
				emit((objResult.k === 'd') ? 'kw_l_cstr' : 'kw_strcstr', [strDest_a, (objResult.k === 'd') ? objResult.n : numAddr(objResult, 0)]);
				return;
			}
			objResult = strOf(objResult, 0);
		}
		storeStr(strDest_a, objResult.n);
	}

	// branch to strLabel_a when the condition is true (or false)
	function compileCond(strCond_a, strLabel_a, blnJumpIfTrue_a)
	{
		var objResult = compileExpr(strCond_a, null, 0);

		if (objResult.k === 'f')
		{
			emit(blnJumpIfTrue_a ? 'kw_goto_iftrue' : 'kw_goto_iffalse', [strLabel_a]);
		}
		else if (objResult.k === 'l')
		{
			if ((objResult.v !== 0) === blnJumpIfTrue_a)
			{
				emit('kw_goto', [strLabel_a]);
			}
		}
		else if (objResult.k === 's')
		{
			error('string used as a condition');
		}
		else if (objResult.k === 'd')
		{
			if (objResult.lv !== undefined)
			{
				if ((objResult.lv !== 0) === blnJumpIfTrue_a)
				{
					emit('kw_goto', [strLabel_a]);
				}
				return;
			}
			emit('kw_l_cpne', [objResult.n, llitLabel(0)]);
			emit(blnJumpIfTrue_a ? 'kw_goto_iftrue' : 'kw_goto_iffalse', [strLabel_a]);
		}
		else
		{
			emit(blnJumpIfTrue_a ? 'kw_goto_ifnzero' : 'kw_goto_ifzero', [objResult, strLabel_a]);
		}
	}

	// ------------------------------------------------------------
	// control blocks (each keeps the mode it started in)
	// ------------------------------------------------------------

	function ctlTop(strType_a)
	{
		if ((arrCtl.length > 0) && (arrCtl[arrCtl.length - 1].type === strType_a))
		{
			return arrCtl[arrCtl.length - 1];
		}

		return null;
	}

	function ctlFind(strType_a)
	{
		var intI = 0;

		for (intI = arrCtl.length - 1; intI >= 0; intI--)
		{
			if (arrCtl[intI].type === strType_a)
			{
				return arrCtl[intI];
			}
		}

		return null;
	}

	function ctlClose(strType_a, strWord_a)
	{
		var objCtl = ctlTop(strType_a);

		if (objCtl === null)
		{
			if (arrCtl.length > 0)
			{
				error(strWord_a + ' does not match ' + arrCtl[arrCtl.length - 1].type + ' at line ' + arrCtl[arrCtl.length - 1].line);
			}
			else
			{
				error(strWord_a + ' without ' + strType_a);
			}
		}
		else
		{
			arrCtl.pop();
		}

		return objCtl;
	}

	// a branch / loop body must end in the mode it started in: when it doesn't (Turbo On ...
	// Turbo Off in a program that started in turbo mode), the mode is switched back there,
	// with a warning, so the code after the block knows its mode
	function modeCheck(objCtl_a, strWhere_a)
	{
		if (objCtl_a && (objCtl_a.mode !== strMode))
		{
			if ((objCtl_a.mode === 't') && (strMode === 'n'))
			{
				emitRaw('kw_turbo_on', [], false);
			}
			else if ((objCtl_a.mode === 'n') && (strMode === 't'))
			{
				emitRaw('kw_turbo_off', [], false);
			}
			if (intPass === 2)
			{
				warning(strWhere_a + ' (line ' + objCtl_a.line + ') started in ' + ((objCtl_a.mode === 't') ? 'turbo' : 'normal') + ' mode and this part ends in ' + ((strMode === 't') ? 'turbo' : 'normal') + ' mode: switched back to ' + ((objCtl_a.mode === 't') ? 'turbo' : 'normal') + ' here (Option Turbo Off / Option Turbo sets the start mode)');
			}
			strMode = objCtl_a.mode;
		}
	}

	function ifBegin(strCond_a, blnSingle_a)
	{
		var intId = newId();
		var objCtl = { type: 'IF', line: intLine, single: blnSingle_a, id: intId, k: 1, next: 'if' + intId + '_1', end: 'if' + intId + '_e', usedend: false, haselse: false, mode: strMode };

		compileCond(strCond_a, objCtl.next, false);
		arrCtl.push(objCtl);
	}

	function ifElseIf(strCond_a)
	{
		var objCtl = ctlTop('IF');

		if ((objCtl === null) || objCtl.single || objCtl.haselse)
		{
			error('ELSEIF without IF');
			return;
		}
		modeCheck(objCtl, 'If');
		emit('kw_goto', [objCtl.end]);
		objCtl.usedend = true;
		emitLabel(objCtl.next);
		objCtl.k++;
		objCtl.next = 'if' + objCtl.id + '_' + objCtl.k;
		compileCond(strCond_a, objCtl.next, false);
	}

	function ifElse(blnSingle_a)
	{
		var objCtl = ctlTop('IF');

		if ((objCtl === null) || (objCtl.single !== blnSingle_a) || objCtl.haselse)
		{
			error('ELSE without IF');
			return;
		}
		modeCheck(objCtl, 'If');
		emit('kw_goto', [objCtl.end]);
		objCtl.usedend = true;
		emitLabel(objCtl.next);
		objCtl.next = '';
		objCtl.haselse = true;
	}

	function ifEnd(blnSingle_a)
	{
		var objCtl = ctlTop('IF');

		if ((objCtl === null) || (objCtl.single !== blnSingle_a))
		{
			if (blnSingle_a && (arrCtl.length > 0))
			{
				error(arrCtl[arrCtl.length - 1].type + ' not closed inside single line IF');
				while ((arrCtl.length > 0) && ((ctlTop('IF') === null) || !ctlTop('IF').single))
				{
					arrCtl.pop();
				}
				objCtl = ctlTop('IF');
				if (objCtl === null)
				{
					return;
				}
			}
			else
			{
				error('END IF without IF');
				return;
			}
		}
		modeCheck(objCtl, 'If');
		arrCtl.pop();
		if (objCtl.next.length > 0)
		{
			emitLabel(objCtl.next);
		}
		if (objCtl.usedend)
		{
			emitLabel(objCtl.end);
		}
	}

	// ------------------------------------------------------------
	// Select Case
	// ------------------------------------------------------------

	function selectBegin(strExpr_a)
	{
		var intId = newId();
		var objValue = compileExpr(strExpr_a, null, 0);
		var blnStr = (objValue.k === 's');
		var strType = blnStr ? 'str' : ((objValue.k === 'd') ? 'long' : 'int');
		var objCtl = { type: 'SELECT', line: intLine, id: intId, k: 0, next: '', end: 'sel' + intId + '_e', usedend: false, haselse: false, str: blnStr, mode: strMode, name: '__sel' + intId };
		var objSel = {
			etype: 'var', scope: (strProc.length > 0) ? 'local' : 'module',
			full: ((strProc.length > 0) ? strProc : strModule) + '.__sel' + intId,
			id: '__sel' + intId, module: strModule, proc: strProc,
			datatype: strType, typed: true, isstatic: true
		};
		var strLabel = '';

		objEl[objSel.full] = objSel;
		strLabel = varLabel(objSel);
		if (blnStr)
		{
			if (objValue.n !== strLabel)
			{
				emit('kw_strcpy', [strLabel, objValue.n]);
			}
		}
		else
		{
			storeNum(objValue, strLabel, 0);
		}
		arrCtl.push(objCtl);
	}

	function selectCase(arrItems_a)
	{
		var objCtl = ctlTop('SELECT');
		var arrMatch = null;
		var intI = 0;
		var intId = 0;
		var strBody = '';
		var strItem = '';
		var strSkip = '';

		if ((objCtl === null) || objCtl.haselse)
		{
			error('CASE without SELECT CASE');
			return;
		}
		if (objCtl.k > 0)
		{
			modeCheck(objCtl, 'Select Case');
			emit('kw_goto', [objCtl.end]);
			objCtl.usedend = true;
			emitLabel(objCtl.next);
		}
		objCtl.k++;
		objCtl.next = 'sel' + objCtl.id + '_' + objCtl.k;

		if (arrItems_a === null)
		{
			objCtl.haselse = true;
			objCtl.next = '';
			return;
		}

		strBody = 'sel' + objCtl.id + '_b' + objCtl.k;
		for (intI = 0; intI < arrItems_a.length; intI++)
		{
			strItem = trim(arrItems_a[intI]);
			intId = (intI === arrItems_a.length - 1) ? -1 : intI;
			if ((arrMatch = strItem.match(/^is\s*(<>|<=|>=|=|<|>)\s*(.+)$/i)))
			{
				caseTest(objCtl.name + ' ' + arrMatch[1] + ' (' + arrMatch[2] + ')', intId, strBody, objCtl.next);
			}
			else if ((arrMatch = strItem.match(/^(.+?)\s+to\s+(.+)$/i)))
			{
				strSkip = 'sel' + objCtl.id + '_s' + objCtl.k + '_' + intI;
				compileCond(objCtl.name + ' < (' + arrMatch[1] + ')', (intId < 0) ? objCtl.next : strSkip, true);
				caseTest(objCtl.name + ' <= (' + arrMatch[2] + ')', intId, strBody, objCtl.next);
				if (intId >= 0)
				{
					emitLabel(strSkip);
				}
			}
			else
			{
				caseTest(objCtl.name + ' = (' + strItem + ')', intId, strBody, objCtl.next);
			}
		}
		emitLabel(strBody);
	}

	// one test: last item jumps to the next case when false, others to the body when true
	function caseTest(strCond_a, intIndex_a, strBody_a, strNext_a)
	{
		if (intIndex_a < 0)
		{
			compileCond(strCond_a, strNext_a, false);
		}
		else
		{
			compileCond(strCond_a, strBody_a, true);
		}
	}

	function selectEnd()
	{
		var objCtl = ctlClose('SELECT', 'END SELECT');

		if (objCtl === null)
		{
			return;
		}
		modeCheck(objCtl, 'Select Case');
		if (objCtl.next.length > 0)
		{
			emitLabel(objCtl.next);
		}
		emitLabel(objCtl.end);
	}

	// ------------------------------------------------------------
	// PRINT / INPUT
	// ------------------------------------------------------------

	// top level & (or + with strings) of a postfix: the parts, in order
	function concatParts(arrTokens_a)
	{
		var arrLeft = null;
		var arrRight = null;
		var intI = 0;
		var intNeed = 1;
		var strLast = arrTokens_a[arrTokens_a.length - 1];
		var arrMatch = null;

		if ((arrTokens_a.length < 3) || ((strLast !== '&') && (strLast !== '+')))
		{
			return [arrTokens_a];
		}
		// find where the right operand starts
		for (intI = arrTokens_a.length - 2; intI >= 0; intI--)
		{
			if (BINARY[arrTokens_a[intI]] !== undefined)
			{
				intNeed += 1;
			}
			else if ((arrMatch = arrTokens_a[intI].match(/@(\d+)$/)))
			{
				intNeed += parseInt(arrMatch[1], 10) - 1;
			}
			else if ((arrTokens_a[intI] === 'NEG') || (arrTokens_a[intI] === 'NOT'))
			{
				intNeed += 0;
			}
			else
			{
				intNeed -= 1;
			}
			if (intNeed === 0)
			{
				break;
			}
		}
		if (intI <= 0)
		{
			return [arrTokens_a];
		}
		arrLeft = arrTokens_a.slice(0, intI);
		arrRight = arrTokens_a.slice(intI, arrTokens_a.length - 1);
		if ((strLast === '+') && (typeOfTokens(arrLeft) !== 's') && (typeOfTokens(arrRight) !== 's'))
		{
			return [arrTokens_a];	// a number sum
		}

		return concatParts(arrLeft).concat(concatParts(arrRight));
	}

	// ------------------------------------------------------------
	// the project's own StdIO class: console statements call its methods
	// (not inside StdIO itself, so it can use the built in ones)
	// ------------------------------------------------------------
	function consoleVia()
	{
		return (objOwnClass.stdio === true) && (strProc.substr(0, 6) !== 'stdio.');
	}

	function consoleCall(strMethod_a, arrOps_a, intSlot_a)
	{
		var objProc = objEl['stdio.' + strMethod_a.toLowerCase()];

		if ((objProc === undefined) || (objProc.etype !== 'proc'))
		{
			error('your StdIO class has no ' + strMethod_a + ' (the console statements use it)');
			return null;
		}
		return procCall(objProc, arrOps_a, true, intSlot_a, null);
	}

	// Print through StdIO: text and numbers -> PutStr, Tab(n) -> Tab, the end -> NewLine
	function compilePrintVia(strArgs_a)
	{
		var arrItems = splitTop(strArgs_a, ';,');
		var arrMatch = null;
		var blnNewline = true;
		var intI = 0;
		var objValue = null;
		var strItem = '';
		var strText = '';

		function flushText()
		{
			if (strText.length > 0)
			{
				consoleCall('PutStr', [sv(stringLabel(strText))], 0);
				strText = '';
			}
		}

		for (intI = 0; intI < arrItems.length; intI++)
		{
			strItem = trim(arrItems[intI].text);
			if ((arrMatch = strItem.match(/^tab\s*\((.*)\)$/i)))
			{
				flushText();
				consoleCall('Tab', [compileValue(arrMatch[1], 0)], 0);
			}
			else if (strItem.length > 0)
			{
				objValue = compileExpr(strItem, null, 0);
				if ((objValue.k === 's') && /^str\d+$/.test(objValue.n))
				{
					strText += arrStrings[parseInt(objValue.n.substr(3), 10)].text;
				}
				else if (isConstNum(objValue))
				{
					strText += String(constNum(objValue));
				}
				else
				{
					flushText();
					consoleCall('PutStr', [strOf(objValue, 0)], 1);
				}
			}
			if (arrItems[intI].sep === ',')
			{
				strText += ' ';
			}
			if ((intI === arrItems.length - 1) && (strItem.length === 0) && (intI > 0))
			{
				blnNewline = false;	// ended with ; or ,
			}
		}
		flushText();
		if (blnNewline)
		{
			consoleCall('NewLine', [], 0);
		}
	}

	// the end of the program: kw_stop; with Option PressAnyKeyOnEnd first the message (on a line
	// of its own) and a key
	function emitStop()
	{
		if (strPakEnd !== null)
		{
			emit('kw_printnl0', []);
			compilePrint(strPakEnd + ';');
			emit('kw_waitkey', []);
		}
		emit('kw_stop', []);
	}

	function compilePrint(strArgs_a)
	{
		if (consoleVia())
		{
			compilePrintVia(strArgs_a);
			return;
		}

		var arrItems = splitTop(strArgs_a, ';,');
		var arrMatch = null;
		var blnVB = false;
		var arrParts = [];
		var arrPending = [];
		var blnNewline = true;
		var intI = 0;
		var intJ = 0;
		var objValue = null;
		var strItem = '';

		function flush()
		{
			if (arrPending.length > 0)
			{
				emitZoscii(arrPending);
				arrPending = [];
			}
		}

		for (intI = 0; intI < arrItems.length; intI++)
		{
			strItem = trim(arrItems[intI].text);

			if ((arrMatch = strItem.match(/^tab\s*\((.*)\)$/i)))
			{
				flush();
				emit('kw_printtab', [numAddr(compileValue(arrMatch[1], 0), 0)]);
			}
			else if (strItem.length > 0)
			{
				arrParts = concatParts(toPostfix(strItem));
				for (intJ = 0; intJ < arrParts.length; intJ++)
				{
					if ((arrParts[intJ].length === 1) && (arrParts[intJ][0].substr(0, 1) === '"'))
					{
						arrPending = arrPending.concat(textToBytes(tokenText(arrParts[intJ][0])));
						continue;
					}
					objValue = compilePostfix(arrParts[intJ], null, 0, strItem);
					if (objValue.k === 'f')
					{
						emit('kw_ftov', [tmp(0)]);
						objValue = vr(tmp(0));
					}
					blnVB = blnVBPrint && (arrParts.length === 1);		// a number on its own, not part of &
					if (isConstNum(objValue))
					{
						arrPending = arrPending.concat(textToBytes((blnVB && (constNum(objValue) >= 0) ? ' ' : '') + String(constNum(objValue)) + (blnVB ? ' ' : '')));
					}
					else if (objValue.k === 'd')
					{
						flush();
						emit(blnVB ? 'kw_l_printvb' : 'kw_l_print', [objValue.n]);
					}
					else if (objValue.k === 's')
					{
						if (/^str\d+$/.test(objValue.n))
						{
							arrPending = arrPending.concat(textToBytes(arrStrings[parseInt(objValue.n.substr(3), 10)].text));
						}
						else
						{
							flush();
							emit('kw_printstrvar', [objValue.n]);
						}
					}
					else
					{
						flush();
						emit(blnVB ? 'kw_printintvb' : 'kw_printint', [objValue]);
					}
				}
			}

			if ((arrItems[intI].sep === ',') && blnVBPrint)
			{
				flush();
				emit('kw_printzone', []);
			}
			else if (arrItems[intI].sep === ',')
			{
				arrPending.push(32);
			}

			if ((intI === arrItems.length - 1) && (strItem.length === 0) && (intI > 0))
			{
				blnNewline = false;	// ended with ; or ,
			}
		}

		if (blnNewline)
		{
			if (arrPending.length > 0)
			{
				arrPending.push(13);
				arrPending.push(10);
			}
			else
			{
				emit('kw_printnl', []);
			}
		}
		flush();
	}

	// a variable that can be written: { label, str } or null
	function writeTarget(strName_a)
	{
		var objElement = resolve(strName_a, true, true);

		if ((objElement === null) || ((objElement.etype !== 'var') && (objElement.etype !== 'param') && (objElement.etype !== 'result')) || objElement.udt)
		{
			return null;
		}

		return { label: varLabel(objElement), str: (typeOfEl(objElement) === 'str'), lng: (typeOfEl(objElement) === 'long'), el: objElement };
	}

	function noteWrite(objElement_a)
	{
		if ((intPass === 1) && objElement_a && (objElement_a.etype === 'param'))
		{
			objWritten[objElement_a.full] = true;
		}
		if ((intPass === 1) && objElement_a && objElement_a.pfield)
		{
			objWritten[objElement_a.pfield] = true;		// a field of a Type parameter
		}
	}

	// the scalar fields of a Type, in order: [{ path: '.a.b', type }]
	function udtLeaves(strType_a, strPrefix_a, arrOut_a)
	{
		var arrResult = arrOut_a || [];
		var intI = 0;
		var objField = null;
		var objType = objEl[strType_a];

		for (intI = 0; intI < objType.fields.length; intI++)
		{
			objField = objType.fields[intI];
			if (isUdt(objField.type))
			{
				udtLeaves(objField.type, strPrefix_a + '.' + objField.name, arrResult);
			}
			else
			{
				arrResult.push({ path: strPrefix_a + '.' + objField.name, type: objField.type, dims: objField.dims });
			}
		}

		return arrResult;
	}

	function leafSize(strType_a)
	{
		return (strType_a === 'str') ? 41 : ((strType_a === 'long') ? 4 : 2);
	}

	// message for a whole array / Type used as a value
	function wholeMsg(objEl_a)
	{
		return (objEl_a.etype === 'array') ? ('array needs an index: ' + objEl_a.id) : (objEl_a.id + ' needs a .member');
	}

	function compileInput(strArgs_a)
	{
		var arrMatch = strArgs_a.match(/^\s*"((?:[^"]|"")*)"\s*([;,])\s*(.*)$/);
		var arrVars = [];
		var intI = 0;
		var objTarget = null;
		var objElement = null;
		var strName = '';
		var strPrompt = '? ';
		var strRest = strArgs_a;

		if (arrMatch)
		{
			strPrompt = arrMatch[1].replace(/""/g, '"') + ((arrMatch[2] === ';') ? '? ' : '');
			strRest = arrMatch[3];
		}

		arrVars = splitTop(strRest, ',');
		for (intI = 0; intI < arrVars.length; intI++)
		{
			strName = trim(arrVars[intI].text);
			if (!/^[a-z_][\w.]*[$%&!#@]?$/i.test(strName))
			{
				error('INPUT needs a variable: ' + strName);
				continue;
			}
			objElement = resolve(strName, true, true);
			if ((intPass === 1) && objElement && !objElement.typed)
			{
				objScanInput[objElement.full] = true;
			}
			noteWrite(objElement);
			objTarget = writeTarget(strName);
			if (objTarget === null)
			{
				error('INPUT needs a variable: ' + strName);
				continue;
			}
			if (consoleVia())
			{
				// the project's own StdIO: the prompt through PutStr, the line through GetLine
				if (strPrompt.length > 0)
				{
					consoleCall('PutStr', [sv(stringLabel(strPrompt))], 0);
					strPrompt = '';
				}
				if (objTarget.str)
				{
					consoleCall('GetLine', [{ k: 's', n: objTarget.label, el: objTarget.el }], 0);
				}
				else
				{
					consoleCall('GetLine', [sv(stmp(0))], 0);
					emit(objTarget.lng ? 'kw_l_val' : 'kw_strval', [stmp(0), objTarget.label]);
				}
			}
			else
			{
				if (strPrompt.length > 0)
				{
					emitZoscii(textToBytes(strPrompt));
					strPrompt = '';
				}
				emit(objTarget.str ? 'kw_inputstr' : (objTarget.lng ? 'kw_l_input' : 'kw_inputint'), [objTarget.label]);
			}
			if (fixedLen(objTarget.el) > 0)
			{
				emit('kw_strfix', [objTarget.label, fixedLen(objTarget.el)]);
			}
		}
	}

	// ------------------------------------------------------------
	// FOR / NEXT
	// ------------------------------------------------------------

	// FOR limit / step: literal stays literal, anything else gets its own var
	function forValue(strExpr_a, strLabel_a)
	{
		var objResult = compileExpr(strExpr_a, strLabel_a, 0);

		if (objResult.k === 'd')
		{
			objResult = (objResult.lv !== undefined) ? lit(objResult.lv) : numVar(objResult, 0);
		}
		if (objResult.k === 'l')
		{
			return objResult;
		}

		declare(strLabel_a, 'int', 0);
		if (objResult.k === 'f')
		{
			emit('kw_ftov', [strLabel_a]);
		}
		else if (objResult.k === 's')
		{
			error('string used in FOR');
		}
		else if (!objResult.done)
		{
			emit('kw_vtov', [objResult, strLabel_a]);
		}

		return vr(strLabel_a);
	}

	function compileFor(strVar_a, strStart_a, strLimit_a, strStep_a)
	{
		var intId = newId();
		var objCtl = { type: 'FOR', line: intLine, name: '', id: intId, top: 'for' + intId + '_t', end: 'for' + intId + '_e', varl: '', lim: null, step: null, mode: strMode };
		var objStart = null;
		var objTarget = null;
		var objValue = null;
		var objElement = resolve(strVar_a, true, true);

		if ((intPass === 1) && objElement && !objElement.typed)
		{
			objScanNumAssign[objElement.full] = true;
		}
		noteWrite(objElement);
		objTarget = writeTarget(strVar_a);
		if ((objTarget === null) || objTarget.str)
		{
			error('FOR needs a number variable');
			objTarget = { label: tmp(9), str: false };
		}
		objCtl.varl = objTarget.label;
		objCtl.name = objTarget.label;

		if (objTarget.lng)
		{
			compileLongFor(objCtl, strStart_a, strLimit_a, strStep_a);
			return;
		}

		objStart = compileAssign(objCtl.varl, strStart_a, 0);
		if (objStart.k !== 'l')
		{
			objStart = null;
		}

		// limit and step are worked out once, before the loop
		objCtl.lim = forValue(strLimit_a, 'for' + intId + '_l');
		objCtl.step = strStep_a ? forValue(strStep_a, 'for' + intId + '_s') : lit(1);

		if (objCtl.step.k === 'l')
		{
			// entry test, skipped when start and limit are both literal and in range
			if ((objStart !== null) && (objCtl.lim.k === 'l'))
			{
				if ((objCtl.step.v >= 0) ? (objStart.v > objCtl.lim.v) : (objStart.v < objCtl.lim.v))
				{
					emit('kw_goto', [objCtl.end]);
				}
			}
			else
			{
				emit(((objCtl.step.v >= 0) ? 'kw_forup' : 'kw_fordn') + objCtl.lim.k, [objCtl.varl, objCtl.lim, objCtl.end]);
			}
		}
		else
		{
			if (objCtl.lim.k === 'l')
			{
				objValue = objCtl.lim;
				objCtl.lim = vr(declare('for' + intId + '_l', 'int', 0));
				emitAssignLiteral(objValue.v, objCtl.lim.n);
			}
			emit('kw_forentry', [objCtl.varl, objCtl.step, objCtl.lim, objCtl.end]);
		}

		emitLabel(objCtl.top);
		arrCtl.push(objCtl);
	}

	// FOR with a Long counter: constant STEP, limit worked out once
	function compileLongFor(objCtl_a, strStart_a, strLimit_a, strStep_a)
	{
		var objStep = strStep_a ? evalConst(strStep_a) : lit(1);
		var objLimit = evalConst(strLimit_a);
		var strLimit = '';

		var strNeg = '';

		objCtl_a.lng = true;
		compileAssign(objCtl_a.varl, strStart_a, 0);
		if ((objLimit !== null) && isConstNum(objLimit))
		{
			strLimit = llitLabel(constNum(objLimit));
		}
		else
		{
			strLimit = declare('for' + objCtl_a.id + '_l', 'long', 0);
			compileAssign(strLimit, strLimit_a, 0);
		}
		objCtl_a.llim = strLimit;
		if ((objStep === null) || !isConstNum(objStep))
		{
			// step from a variable: worked out once, its sign picks the test
			objCtl_a.lstep = declare('for' + objCtl_a.id + '_s', 'long', 0);
			compileAssign(objCtl_a.lstep, strStep_a, 0);
			strNeg = 'for' + objCtl_a.id + '_n';
			emit('kw_l_cplt', [objCtl_a.lstep, llitLabel(0)]);
			emit('kw_goto_iftrue', [strNeg]);
			emit('kw_l_cpgt', [objCtl_a.varl, strLimit]);
			emit('kw_goto_iftrue', [objCtl_a.end]);
			emit('kw_goto', [objCtl_a.top]);
			emitLabel(strNeg);
			emit('kw_l_cplt', [objCtl_a.varl, strLimit]);
			emit('kw_goto_iftrue', [objCtl_a.end]);
			emitLabel(objCtl_a.top);
			arrCtl.push(objCtl_a);
			return;
		}
		objCtl_a.stepv = (objStep.k === 'l') ? objStep.v : objStep.lv;
		emit((objCtl_a.stepv >= 0) ? 'kw_l_cpgt' : 'kw_l_cplt', [objCtl_a.varl, strLimit]);
		emit('kw_goto_iftrue', [objCtl_a.end]);
		emitLabel(objCtl_a.top);
		arrCtl.push(objCtl_a);
	}

	// For Each x In arr (an array, 1 dimension): a hidden counter from LBound to
	// UBound, x = arr(counter) at the top of each pass. Next x closes it.
	function compileForEach(strVar_a, strArr_a)
	{
		var intId = newId();
		var objArray = resolve(strArr_a, false, false);
		var objCounter = null;
		var objCtl = null;
		var objTarget = null;
		var strCounter = '__fe' + intId;

		if ((objArray === null) || (objArray.etype !== 'array') || objArray.udt)
		{
			error('For Each needs an array (not an array of a Type): ' + strArr_a);
			return;
		}
		if (!isDescArray(objArray) && (dimsOf(objArray).length !== 1))
		{
			error('For Each: 1 dimension arrays only');
			return;
		}
		objCounter = {
			etype: 'var', scope: (strProc.length > 0) ? 'local' : 'module',
			full: ((strProc.length > 0) ? strProc : strModule) + '.' + strCounter,
			id: strCounter, module: strModule, proc: strProc,
			datatype: 'int', typed: true, isstatic: true
		};
		objEl[objCounter.full] = objCounter;
		compileFor(strCounter, 'lbound(' + strArr_a + ')', 'ubound(' + strArr_a + ')', null);
		objCtl = ctlTop('FOR');
		objTarget = writeTarget(strVar_a);
		if ((objCtl !== null) && (objTarget !== null))
		{
			objCtl.alias = objTarget.label;		// Next x
		}
		compileAssignRecord({ target: strVar_a, expr: strArr_a + '(' + strCounter + ')' });
	}

	function compileNext(arrVars_a)
	{
		var arrNames = (arrVars_a.length > 0) ? arrVars_a : [''];
		var intI = 0;
		var objCtl = null;
		var objTarget = null;
		var strName = '';

		for (intI = 0; intI < arrNames.length; intI++)
		{
			strName = trim(arrNames[intI]);
			objCtl = ctlTop('FOR');
			if ((objCtl !== null) && (strName.length > 0))
			{
				objTarget = writeTarget(strName);
				if ((objTarget === null) || ((objTarget.label !== objCtl.name) && (objTarget.label !== objCtl.alias)))
				{
					error('NEXT ' + strName + ' does not match FOR at line ' + objCtl.line);
					return;
				}
			}
			objCtl = ctlClose('FOR', 'NEXT');
			if (objCtl === null)
			{
				return;
			}
			modeCheck(objCtl, 'For');

			if (objCtl.lng && objCtl.lstep)
			{
				emit('kw_l_add', [objCtl.varl, objCtl.lstep, objCtl.varl]);
				emit('kw_l_cplt', [objCtl.lstep, llitLabel(0)]);
				emit('kw_goto_iftrue', ['for' + objCtl.id + '_m']);
				emit('kw_l_cple', [objCtl.varl, objCtl.llim]);
				emit('kw_goto_iftrue', [objCtl.top]);
				emit('kw_goto', [objCtl.end]);
				emitLabel('for' + objCtl.id + '_m');
				emit('kw_l_cpge', [objCtl.varl, objCtl.llim]);
				emit('kw_goto_iftrue', [objCtl.top]);
			}
			else if (objCtl.lng)
			{
				emit('kw_l_add', [objCtl.varl, llitLabel(objCtl.stepv), objCtl.varl]);
				emit((objCtl.stepv >= 0) ? 'kw_l_cple' : 'kw_l_cpge', [objCtl.varl, objCtl.llim]);
				emit('kw_goto_iftrue', [objCtl.top]);
			}
			else if (objCtl.step.k === 'l')
			{
				// one keyword per pass: step, compare, jump back
				if (objCtl.step.v === 1)
				{
					emit('kw_next1' + objCtl.lim.k, [objCtl.varl, objCtl.lim, objCtl.top]);
				}
				else
				{
					emit(((objCtl.step.v >= 0) ? 'kw_nextup' : 'kw_nextdn') + objCtl.lim.k, [objCtl.varl, objCtl.step, objCtl.lim, objCtl.top]);
				}
			}
			else
			{
				emit('kw_fornext', [objCtl.varl, objCtl.step, objCtl.lim, objCtl.top]);
			}
			emitLabel(objCtl.end);
		}
	}

	// ------------------------------------------------------------
	// other statements
	// ------------------------------------------------------------

	function compileTwoValues(arrArgs_a, strWord_a)
	{
		if (arrArgs_a.length !== 2)
		{
			error(strWord_a + ' needs two values');
			return null;
		}

		return [compileValue(arrArgs_a[0], 0), compileValue(arrArgs_a[1], 1)];
	}

	function compilePoke(arrArgs_a, blnWord_a)
	{
		var arrValues = compileTwoValues(arrArgs_a, blnWord_a ? 'DOKE' : 'POKE');
		var strSize = blnWord_a ? '' : '8';

		if (arrValues === null)
		{
			return;
		}
		// arrValues[0] = address, arrValues[1] = value
		emit('kw_' + ((arrValues[1].k === 'l') ? 'l' : 'v') + 'to' + ((arrValues[0].k === 'l') ? 'l' : 'v') + 'ptr' + strSize, [arrValues[1], arrValues[0]]);
	}

	function compileLocate(arrArgs_a)
	{
		var arrValues = compileTwoValues(arrArgs_a, 'LOCATE');

		if (arrValues === null)
		{
			return;
		}
		if ((arrValues[0].k === 'l') && (arrValues[1].k === 'l'))
		{
			emit('kw_locatell', [arrValues[0], arrValues[1]]);
		}
		else
		{
			emit('kw_locatevv', [numVar(arrValues[0], 0), numVar(arrValues[1], 1)]);
		}
	}

	// target = expr
	function compileAssignRecord(objRec_a)
	{
		var objTarget = null;
		var objIndex2 = null;
		var arrMatch = null;
		var arrIndex = [];
		var intI = 0;
		var objElement = null;
		var objIndex = null;
		var objValue = null;
		var objSrc = null;
		var objType = null;
		var strBase = '';
		var strName = '';
		var strKw = '';
		var strTarget = rewriteFields(objRec_a.target);

		// array element: name(index) = expr
		if ((arrMatch = strTarget.match(/^([a-z_][\w.]*[$%&!#@]?)\s*\((.*)\)$/i)))
		{
			// Mid$(s, start[, length]) = text: replace in place
			if (/^mid\$?$/i.test(arrMatch[1]) && (resolve(arrMatch[1], false, false) === null))
			{
				arrIndex = splitTop(arrMatch[2], ',');
				objTarget = (arrIndex.length >= 2) ? writeTarget(trim(arrIndex[0].text)) : null;
				if ((objTarget === null) || !objTarget.str || (arrIndex.length > 3))
				{
					error('Mid$ = needs a String variable, a start and maybe a length');
					return;
				}
				noteWrite(objTarget.el);
				objIndex = compileValue(arrIndex[1].text, 0);
				objValue = (arrIndex.length === 3) ? compileValue(arrIndex[2].text, 1) : lit(255);
				objIndex = keepSlot(numVar(objIndex, 0), 0);
				objValue = keepSlot(numVar(objValue, 1), 1);
				objSrc = strOf(compileExpr(objRec_a.expr, null, 2), 2);
				emit('kw_strmidset', [objTarget.label, numAddr(objIndex, 0), numAddr(objValue, 1), objSrc.n]);
				return;
			}
			objElement = resolve(arrMatch[1], false, true);
			if ((objElement === null) || (objElement.etype !== 'array'))
			{
				if ((objElement !== null) && (objElement.etype === 'proc') && ((objElement.kind === 'proplet') || (objElement.kind === 'propset')))
				{
					// Obj.Prop(i) = v: Property Let Prop(i, v)
					procCall(objElement, splitTop(arrMatch[2], ',').map(function(objPart_a) { return objPart_a.text; }).concat([objRec_a.expr]), false, 0, null);
					return;
				}
				error(arrMatch[1] + ' is not an array (Dim it first)');
				return;
			}
			arrIndex = splitTop(arrMatch[2], ',');
			for (intI = 0; intI < arrIndex.length; intI++)
			{
				arrIndex[intI] = compileValue(arrIndex[intI].text, intI);
			}
			if (isDescArray(objElement))
			{
				if ((arrIndex.length !== 1) && (arrIndex.length !== 2))
				{
					error(objElement.id + ': 1 or 2 indexes');
					return;
				}
				objIndex = keepSlot(arrIndex[0], 0);
				objIndex2 = (arrIndex.length === 2) ? keepSlot(arrIndex[1], 1) : null;
				objValue = compileExpr(objRec_a.expr, null, 2);
				if (typeOfEl(objElement) === 'str')
				{
					strName = strOf(objValue, 2).n;
				}
				else if (typeOfEl(objElement) === 'long')
				{
					strName = longAddr((objValue.k === 'f') ? numVar(objValue, 2) : objValue, 2);
				}
				else
				{
					if (objValue.k === 's')
					{
						emit('kw_strval', [objValue.n, tmp(2)]);
						objValue = vr(tmp(2));
					}
					strName = numAddr(objValue, 2);
				}
				strKw = (typeOfEl(objElement) === 'str') ? 'kw_psets' : 'kw_pset';		// a string: cut at the element's size
				if (objIndex2 !== null)
				{
					emit(strKw + '2', [descLabel(objElement), numAddr(objIndex, 0), numAddr(objIndex2, 1), strName]);
				}
				else
				{
					emit(strKw, [descLabel(objElement), numAddr(objIndex, 0), strName]);
				}
				return;
			}
			strBase = arrayLabel(objElement);
			objIndex = arrayIndex(objElement, arrIndex, 0);
			if (typeOfEl(objElement) === 'str')
			{
				if (objIndex.lit !== undefined)
				{
					compileStringAssign(offsetLabel(strBase, objIndex.lit * elementSize(objElement)), objRec_a.expr);
					return;
				}
				objIndex.v = keepSlot(numVar(objIndex.v, 0), 0);
				objValue = strOf(compileExpr(objRec_a.expr, null, 1), 1);
				emit('kw_sset', [offsetLabel(strBase, -objIndex.adjust * elementSize(objElement)), objIndex.v, objValue.n, elementSize(objElement)]);
				return;
			}
			if (isByteArray(objElement))
			{
				if (objIndex.lit === undefined)
				{
					objIndex.v = keepSlot(numVar(objIndex.v, 0), 0);
				}
				objValue = compileValue(objRec_a.expr, 1);
				if (objIndex.lit !== undefined)
				{
					emit((objValue.k === 'l') ? 'kw_ltolptr8' : 'kw_vtolptr8', [objValue, offsetLabel(strBase, objIndex.lit)]);
				}
				else
				{
					emit('kw_aset8', [offsetLabel(strBase, -objIndex.adjust), objIndex.v, numAddr(objValue, 1)]);
				}
				return;
			}
			if (typeOfEl(objElement) === 'long')
			{
				if (objIndex.lit !== undefined)
				{
					compileAssign(offsetLabel(strBase, objIndex.lit * 4), objRec_a.expr, 0);
					return;
				}
				objIndex.v = keepSlot(numVar(objIndex.v, 0), 0);
				objValue = compileExpr(objRec_a.expr, null, 1);
				if (objValue.k === 'f')
				{
					objValue = numVar(objValue, 1);
				}
				emit('kw_l_aset', [offsetLabel(strBase, -objIndex.adjust * 4), objIndex.v, longAddr(objValue, 1)]);
				return;
			}
			if (objIndex.lit !== undefined)
			{
				compileAssign(offsetLabel(strBase, objIndex.lit * 2), objRec_a.expr, 0);
				return;
			}
			objIndex.v = keepSlot(numVar(objIndex.v, 0), 0);
			objValue = compileValue(objRec_a.expr, 1);
			emit((objValue.k === 'l') ? 'kw_asetl' : 'kw_aset', [offsetLabel(strBase, -objIndex.adjust * 2), objIndex.v, objValue]);
			return;
		}

		objElement = resolve(strTarget, true, true);
		if (objElement === null)
		{
			error('cannot assign to ' + objRec_a.target);
			return;
		}

		switch (objElement.etype)
		{
			case 'const':
				error('cannot assign to the Const ' + objRec_a.target);
				return;
			case 'array':
				// a() = Split(text [, sep]): a dynamic String array
				if ((arrMatch = trim(objRec_a.expr).match(/^split\s*\((.*)\)$/i)) && isDynArray(objElement) && (typeOfEl(objElement) === 'str'))
				{
					compileSplit(objElement, splitTop(arrMatch[1], ','));
					return;
				}
				error('array needs an index: ' + objRec_a.target);
				return;
			case 'proc':
				if ((objElement.kind === 'proplet') || (objElement.kind === 'propset'))
				{
					procCall(objElement, [objRec_a.expr], false, 0, null);
					return;
				}
				error('cannot assign to ' + objRec_a.target);
				return;
			default:
				break;
		}

		// a whole Type: copy field by field
		if (objElement.udt)
		{
			objSrc = resolve(trim(objRec_a.expr), false, false);
			if ((objSrc === null) || !objSrc.udt || (objSrc.datatype !== objElement.datatype))
			{
				error('a ' + objElement.datatype + ' can only be set from another ' + objElement.datatype);
				return;
			}
			objType = objEl[objElement.datatype];
			for (intI = 0; intI < objType.fields.length; intI++)
			{
				compileAssignRecord({ target: objRec_a.target + '.' + objType.fields[intI].name, expr: objRec_a.expr + '.' + objType.fields[intI].name });
			}
			return;
		}

		if ((intPass === 1) && !objElement.typed)
		{
			if (exprType(objRec_a.expr) === 's')
			{
				objScanStrAssign[objElement.full] = true;
			}
			else
			{
				objScanNumAssign[objElement.full] = true;
			}
		}
		noteWrite(objElement);

		strName = varLabel(objElement);
		if (typeOfEl(objElement) === 'str')
		{
			compileStringAssign(strName, objRec_a.expr);
			if (fixedLen(objElement) > 0)
			{
				emit('kw_strfix', [strName, fixedLen(objElement)]);		// pad / cut to n
			}
		}
		else
		{
			compileAssign(strName, objRec_a.expr, 0);
		}
	}

	// a procedure call statement (or CALL address)
	function compileCallRecord(objRec_a)
	{
		var objElement = resolve(objRec_a.name, false, false);
		var objValue = null;
		var objValues = null;
		var strLabel = '';
		var strShow = '';
		var arrArgs = [];
		var intI = 0;

		if ((objElement !== null) && (objElement.etype === 'proc'))
		{
			if ((objElement.kind === 'proplet') || (objElement.kind === 'propset'))
			{
				error(objRec_a.name + ' is a property, use = to set it');
				return;
			}
			if (objElement.kind === 'function')
			{
				arrMatch = String(objElement.src || '').match(/\b(?:function)\s+([A-Za-z_]\w*)/i);
				warning('the result of ' + (arrMatch ? arrMatch[1] : objElement.id) + ' is not used (a status that is never checked?)');
			}
			procCall(objElement, objRec_a.args, false, 0, null);
			return;
		}
		if (objRec_a.explicit)
		{
			// CALL address: machine code run as a keyword
			objValue = compileValue(objRec_a.raw, 0);
			if (objValue.k === 'l')
			{
				arrOut.push({ t: 'bp', name: argText(objValue) });
			}
			else
			{
				emit('kw_callv', [objValue]);
			}
			return;
		}
		switch (objRec_a.name)
		{
			case 'lset':
			case 'rset':
				// LSet s = x / RSet s = x: x left / right in s's length, padded with spaces
				arrMatch = (objRec_a.args.length === 1) ? objRec_a.args[0].match(/^\s*([a-z_][\w.]*\$?)\s*=\s*(.+)$/i) : null;
				objTarget = (arrMatch !== null) ? writeTarget(arrMatch[1]) : null;
				if ((objTarget === null) || !objTarget.str)
				{
					error(objRec_a.name.toUpperCase() + ' needs: ' + objRec_a.name + ' stringvar = text');
					return;
				}
				noteWrite(objTarget.el);
				objValue = strOf(compileExpr(arrMatch[2], null, 0), 0);
				emit((objRec_a.name === 'lset') ? 'kw_strlset' : 'kw_strrset', [objTarget.label, objValue.n]);
				return;
			case 'doevents':
				// DoEvents: a safe point - normal mode lets interrupts in (turbo: nothing)
				if (kwMode() === 'n')
				{
					emit('kw_irq', []);
				}
				return;
			case 'interrupt':
				// Interrupt MySub / Interrupt Off - a Sub run after interrupts (normal mode)
				if ((objRec_a.args.length === 1) && (trim(objRec_a.args[0]) === 'off'))
				{
					emit('kw_hookoff', []);
					return;
				}
				objElement = (objRec_a.args.length === 1) ? resolve(trim(objRec_a.args[0]), false, false) : null;
				if ((objElement === null) || (objElement.etype !== 'proc') || (objElement.kind !== 'sub') || (procParams(objElement).length > 0))
				{
					error('Interrupt needs a Sub with no parameters (or Off)');
					return;
				}
				if (!objPlat.irq)
				{
					error('Interrupt needs a CPC platform or the Next: cpc, cpcmin, cpcfw or zxn (not ' + objOptions.platform + ')');
					return;
				}
				objHookProcs[objElement.full] = true;
				blnHookUsed = true;
				if (intPass === 1)
				{
					arrScanProcCalls.push({ from: strProc, to: objElement.full, mode: 'n', line: intLine, file: strFile, root: true });
				}
				emit('kw_hookon', [procLabel(objElement, 'n') + '_c']);
				return;
			case 'calladdr':
				// CallAddr ptr [, arg, ...] - call the procedure whose AddressOf is in ptr.
				// Arguments are passed by address; they must match its parameters
				if (objRec_a.args.length < 1)
				{
					error('CallAddr needs an address (from AddressOf)');
					return;
				}
				arrArgs = [];
				for (intI = 0; intI < objRec_a.args.length; intI++)
				{
					objValue = compileExpr(objRec_a.args[intI], null, intI);
					if (objValue.k === 's')
					{
						arrArgs.push(objValue.n);
					}
					else if (objValue.k === 'd')
					{
						arrArgs.push(objValue.n);
					}
					else
					{
						if ((intI > 0) && (objValue.k !== 'v'))
						{
							objValue = numVar(objValue, intI);
						}
						arrArgs.push(numAddr(objValue, intI));
					}
				}
				emit('kw_callp', arrArgs);
				return;
			case 'out':
				// Out port, value - a 16 bit port (B = high byte on the CPC)
				objValues = compileTwoValues(objRec_a.args, 'OUT');
				if (objValues !== null)
				{
					emit('kw_out', [numAddr(objValues[0], 0), numAddr(objValues[1], 1)]);
				}
				return;
			case 'error':
				// Error text - a diagnostic: print it with the place, then stop
				if (objRec_a.args.length !== 1)
				{
					error('Error needs one value (the message)');
					return;
				}
				emit('kw_printnl0', []);
				compilePrint('"Error: "; ' + objRec_a.args[0] + '; " (' + strFile + ' line ' + intLine + ')"');
				emitStop();
				blnLastTransfer = true;
				return;
			case 'debug.assert':
				// Debug.Assert condition - when false: print it with the place, then stop
				if (objRec_a.args.length !== 1)
				{
					error('Debug.Assert needs one condition');
					return;
				}
				strLabel = 'as' + newId() + '_ok';
				compileCond(objRec_a.args[0], strLabel, true);
				emit('kw_printnl0', []);
				// show the condition as written when the line is just this statement
				strShow = trim(objRec_a.args[0]);
				if (objRec_a.src && /^debug\.assert\s/i.test(objRec_a.src) && !/[:'"]/.test(objRec_a.src))
				{
					strShow = trim(objRec_a.src.substr(12));
				}
				compilePrint('"Assert failed: ' + strShow.replace(/"/g, '""') + ' (' + strFile + ' line ' + intLine + ')"');
				emitStop();
				emitLabel(strLabel);
				return;
			default:
				break;
		}
		error(libClassMissing(String(objRec_a.raw || '').split(/[\s(]/)[0]) || ('unknown statement or procedure: ' + objRec_a.raw));
	}

	// a name Class.member whose Class is a library class on other platforms but not this one: the
	// message for that ("Keys isn't on msxdos - it is on cpc, cpcfw ..."), else ''
	function libClassMissing(strName_a)
	{
		var intDot = String(strName_a).indexOf('.');
		var strClass = '';
		var arrOn = [];

		if ((intDot <= 0) || (typeof NTC_PLATFORM_CLASSES === 'undefined'))
		{
			return '';
		}
		strClass = String(strName_a).substr(0, intDot).toLowerCase();
		if (Object.keys(NTC_PLATFORM_CLASSES[objOptions.platform] || {}).some(function(strF_a) { return strF_a.toLowerCase() === strClass + '.cls'; }))
		{
			return '';
		}
		Object.keys(NTC_PLATFORM_CLASSES).forEach(function(strPl_a)
		{
			if (Object.keys(NTC_PLATFORM_CLASSES[strPl_a]).some(function(strF_a) { return strF_a.toLowerCase() === strClass + '.cls'; }))
			{
				arrOn.push(strPl_a);
			}
		});
		if (arrOn.length === 0)
		{
			return '';
		}
		strClass = Object.keys(NTC_PLATFORM_CLASSES[arrOn[0]]).filter(function(strF_a) { return strF_a.toLowerCase() === strClass + '.cls'; })[0].replace(/\.cls$/i, '');
		return strClass + ' (' + strName_a + ') is a library class this platform (' + objOptions.platform + ') hasn\'t - it is on ' + arrOn.join(', ');
	}

	// On x GoTo a, b, c / On x GoSub a, b, c (x = 1 picks a; out of range goes on)
	function compileOnGoto(objRec_a)
	{
		var intI = 0;
		var intId = newId();
		var objValue = compileValue(objRec_a.expr, 0);
		var strLabel = '';
		var strSkip = '';

		if (objValue.k === 'l')
		{
			if ((objValue.v >= 1) && (objValue.v <= objRec_a.targets.length))
			{
				strLabel = trim(objRec_a.targets[objValue.v - 1]);
				if (objRec_a.gosub)
				{
					compileGosub(targetLabel(strLabel, 'gosub'));
				}
				else
				{
					emit('kw_goto', [targetLabel(strLabel) + strCopy]);
				}
			}
			return;
		}
		objValue = keepSlot(numVar(objValue, 0), 0);
		if (/^tmp\d+$/.test(objValue.n))
		{
			emit('kw_vtov', [objValue, declare('on' + intId + '_v', 'int', 0)]);	// GoSub may change temps
			objValue = vr('on' + intId + '_v');
		}
		for (intI = 0; intI < objRec_a.targets.length; intI++)
		{
			strLabel = trim(objRec_a.targets[intI]);
			emitCompare('=', objValue, lit(intI + 1));
			if (objRec_a.gosub)
			{
				strSkip = 'on' + intId + '_' + intI;
				emit('kw_goto_iffalse', [strSkip]);
				compileGosub(targetLabel(strLabel, 'gosub'));
				emit('kw_goto', ['on' + intId + '_e']);
				emitLabel(strSkip);
			}
			else
			{
				emit('kw_goto_iftrue', [targetLabel(strLabel) + strCopy]);
			}
		}
		if (objRec_a.gosub)
		{
			emitLabel('on' + intId + '_e');
		}
	}

	// GOSUB / RETURN (per procedure, labels belong to their procedure)
	function subOwner(strProc_a, intLine_a)
	{
		var intI = 0;
		var strResult = '';

		for (intI = 0; intI < arrSubs.length; intI++)
		{
			if ((arrSubs[intI].proc === strProc_a) && (arrSubs[intI].line <= intLine_a))
			{
				strResult = arrSubs[intI].label;
			}
		}

		return strResult;
	}

	function compileGosub(strLabel_a)
	{
		var strName = strLabel_a + strCopy;

		if (objFastSub[strLabel_a] === true)
		{
			emitRaw(strName + '_gs', [], false);
			if (objFastUse[strName] === undefined)
			{
				objFastUse[strName] = true;
				arrFastUse.push(strName);
			}
		}
		else
		{
			emit('kw_gosub', [strName]);
			blnGosub = true;
		}
	}

	function compileReturn()
	{
		var strOwner = '';

		if (intPass === 1)
		{
			arrScanReturns.push({ line: intLine, proc: strProc });
		}
		strOwner = subOwner(strProc, intLine);
		if ((strOwner.length > 0) && (objFastSub[strOwner] === true))
		{
			emitRaw(strOwner + strCopy + '_rt', [], true);
		}
		else
		{
			emit('kw_return', []);
		}
	}

	// after pass 1: which GOSUB targets can be keywords
	function decideSubs()
	{
		var arrQueue = [];
		var intI = 0;
		var intJ = 0;
		var objBad = {};
		var objEdges = {};
		var objReturns = {};
		var objSeen = {};
		var strFrom = '';
		var strLabel = '';
		var strTo = '';

		arrSubs = [];
		objFastSub = {};

		for (intI = 0; intI < arrScanCalls.length; intI++)
		{
			strLabel = arrScanCalls[intI].label;
			if ((objLabels[strLabel] !== undefined) && (objSeen[strLabel] === undefined))
			{
				objSeen[strLabel] = true;
				arrSubs.push({ label: strLabel, line: objLabels[strLabel], proc: arrScanCalls[intI].proc });
			}
		}
		arrSubs.sort(function(objA_a, objB_a)
		{
			return objA_a.line - objB_a.line;
		});

		// code falling into a target: bad for it and for whatever falls in
		for (intI = 0; intI < arrSubs.length; intI++)
		{
			strLabel = arrSubs[intI].label;
			if (objScanFallIn[strLabel] !== false)
			{
				objBad[strLabel] = true;
				strFrom = subOwner(arrSubs[intI].proc, arrSubs[intI].line - 1);
				if (strFrom.length > 0)
				{
					objBad[strFrom] = true;
				}
			}
		}

		// needs a RETURN of its own
		for (intI = 0; intI < arrScanReturns.length; intI++)
		{
			strLabel = subOwner(arrScanReturns[intI].proc, arrScanReturns[intI].line);
			if (strLabel.length > 0)
			{
				objReturns[strLabel] = true;
			}
		}
		for (intI = 0; intI < arrSubs.length; intI++)
		{
			if (objReturns[arrSubs[intI].label] !== true)
			{
				objBad[arrSubs[intI].label] = true;
			}
		}

		// GOTO crossing into or out of a target's lines
		for (intI = 0; intI < arrScanJumps.length; intI++)
		{
			if (objLabels[arrScanJumps[intI].label] !== undefined)
			{
				strFrom = subOwner(arrScanJumps[intI].proc, arrScanJumps[intI].line);
				strTo = subOwner(arrScanJumps[intI].proc, objLabels[arrScanJumps[intI].label]);
				if (strFrom !== strTo)
				{
					if (strFrom.length > 0)
					{
						objBad[strFrom] = true;
					}
					if (strTo.length > 0)
					{
						objBad[strTo] = true;
					}
				}
			}
		}

		// call graph: a target that can be called again while it runs
		for (intI = 0; intI < arrScanCalls.length; intI++)
		{
			strFrom = arrScanCalls[intI].proc + '|' + subOwner(arrScanCalls[intI].proc, arrScanCalls[intI].line);
			if (objEdges[strFrom] === undefined)
			{
				objEdges[strFrom] = [];
			}
			objEdges[strFrom].push(arrScanCalls[intI].label);
		}
		for (intI = 0; intI < arrSubs.length; intI++)
		{
			strLabel = arrSubs[intI].label;
			objSeen = {};
			arrQueue = (objEdges[arrSubs[intI].proc + '|' + strLabel] !== undefined) ? objEdges[arrSubs[intI].proc + '|' + strLabel].slice(0) : [];
			while (arrQueue.length > 0)
			{
				strTo = arrQueue.pop();
				if (strTo === strLabel)
				{
					objBad[strLabel] = true;
					break;
				}
				if ((objSeen[strTo] === undefined) && (objEdges[arrSubs[intI].proc + '|' + strTo] !== undefined))
				{
					objSeen[strTo] = true;
					for (intJ = 0; intJ < objEdges[arrSubs[intI].proc + '|' + strTo].length; intJ++)
					{
						arrQueue.push(objEdges[arrSubs[intI].proc + '|' + strTo][intJ]);
					}
				}
			}
		}

		for (intI = 0; intI < arrSubs.length; intI++)
		{
			if (objBad[arrSubs[intI].label] !== true)
			{
				objFastSub[arrSubs[intI].label] = true;
			}
		}
	}

	// after pass 1: recursion check and the modes each procedure is needed in
	function decideProcs()
	{
		var arrQueue = [];
		var intI = 0;
		var objCall = null;
		var objEdges = {};
		var objItem = null;
		var objState = {};
		var strMode_ = '';

		for (intI = 0; intI < arrScanProcCalls.length; intI++)
		{
			objCall = arrScanProcCalls[intI];
			if (objEdges[objCall.from] === undefined)
			{
				objEdges[objCall.from] = [];
			}
			objEdges[objCall.from].push(objCall);
		}

		// recursion: depth first, a procedure seen again on the path
		function visit(strProc_a, arrPath_a)
		{
			var intJ = 0;
			var arrList = objEdges[strProc_a] || [];

			if (objState[strProc_a] === 2)
			{
				return;
			}
			objState[strProc_a] = 1;
			for (intJ = 0; intJ < arrList.length; intJ++)
			{
				if (objState[arrList[intJ].to] === 1)
				{
					arrErrors.push({ file: arrList[intJ].file, line: arrList[intJ].line, msg: 'recursion is not supported: ' + (objEl[arrList[intJ].to] ? objEl[arrList[intJ].to].id : arrList[intJ].to) + ' can call itself' });
				}
				else
				{
					visit(arrList[intJ].to, arrPath_a);
				}
			}
			objState[strProc_a] = 2;
		}
		visit('', []);
		for (intI = 0; intI < arrProcOrder.length; intI++)
		{
			visit(arrProcOrder[intI], []);
		}

		// modes: main runs in the start mode, a call passes its mode on
		objProcModes = {};
		arrQueue = [{ proc: '', mode: strStartMode }];
		while (arrQueue.length > 0)
		{
			objItem = arrQueue.shift();
			if (objEdges[objItem.proc] === undefined)
			{
				continue;
			}
			for (intI = 0; intI < objEdges[objItem.proc].length; intI++)
			{
				objCall = objEdges[objItem.proc][intI];
				strMode_ = (objCall.mode === 'E') ? objItem.mode : objCall.mode;
				if (objProcModes[objCall.to] === undefined)
				{
					objProcModes[objCall.to] = {};
				}
				if (objProcModes[objCall.to][strMode_] !== true)
				{
					objProcModes[objCall.to][strMode_] = true;
					arrQueue.push({ proc: objCall.to, mode: strMode_ });
				}
			}
		}
	}

	// {name} inside #asm: the label (or value) of a BASIC name
	function asmName(strName_a)
	{
		var objElement = null;
		var objConst = null;
		var strName = trim(strName_a).toLowerCase();

		if ((strName === 'result') && (strProc.length > 0) && objEl[strProc] && ((objEl[strProc].kind === 'function') || (objEl[strProc].kind === 'propget')))
		{
			return varLabel(objEl[strProc + '.' + objEl[strProc].id]);
		}
		objElement = resolve(strName, false, false);
		if ((objElement === null) && (baseLabel(strName).length > 0) && (objLabels[baseLabel(strName)] !== undefined))
		{
			return baseLabel(strName) + strCopy;		// a BASIC label / line number: ld sp, {label} / ret jumps there
		}
		if (objElement === null)
		{
			error('#asm: not found: {' + strName_a + '}');
			return '0';
		}
		switch (objElement.etype)
		{
			case 'const':
				objConst = constValue(objElement);
				if (objConst.k === 'str')
				{
					error('#asm: {' + strName_a + '} is a string Const');
					return '0';
				}
				return String(constNum(objConst));
			case 'array':
				return isDescArray(objElement) ? descLabel(objElement) : arrayLabel(objElement);
			case 'var':
			case 'param':
			case 'result':
				if (objElement.udt)
				{
					error('#asm: {' + strName_a + '} is a Type - use {' + strName_a + '.field}');
					return '0';
				}
				noteWrite(objElement);		// the block may write it (ByRef copy back)
				if (objElement.etype === 'param') { objAsmParam[objElement.full] = true; }		// (it keeps a variable: not by reference in place)
				if (objElement.pfield) { objAsmParam[objElement.pfield] = true; }
				return varLabel(objElement);
			default:
				error('#asm: {' + strName_a + '} is not a variable, array or Const');
				return '0';
		}
	}

	// #asm ... #endasm: an inline keyword. The thread gets one word; the code
	// goes with the stubs. Labels in the block are local to it. A block that
	// moves SP to a label or HL (ld sp, x) is a branch: its normal mode copy ends
	// with jp ntc_xn. ld sp, (var) - switching to the real stack and back - isn't.
	function compileAsm(objRec_a)
	{
		var blnNormal = (kwMode() === 'n');
		var strName = 'asm_' + (objRec_a.fileno || 0) + '_' + objRec_a.line + (blnNormal ? '_n' : '');

		asmBlock(objRec_a, strName, blnNormal, '#asm');
		emitRaw(strName, [], false);
	}

	// the code of a #asm block, kept once under strName_a
	function asmBlock(objRec_a, strName_a, blnNormal_a, strTitle_a)
	{
		var arrCode = [];
		var arrLines = objRec_a.lines;
		var arrMatch = null;
		var blnBranch = false;
		var blnNormal = blnNormal_a;
		var intCut = 0;
		var intI = 0;
		var objLocal = {};
		var strCode = '';
		var strComment = '';
		var strLine = '';
		var strName = strName_a;

		for (intI = 0; intI < arrLines.length; intI++)
		{
			strCode = arrLines[intI].substr(0, codePart(arrLines[intI]));
			if ((arrMatch = strCode.match(/^\s*([A-Za-z_]\w*):/)))
			{
				objLocal[arrMatch[1]] = true;
			}
			// ld sp, label / ld sp, hl moves the thread: a branch. ld sp, (var) is the
			// switch to the real stack and back (ld sp, (ntc_csp) ... ld sp, (saved)):
			// not a branch, so the block's own call / ret on the real stack stay as written
			if (/^\s*ld\s+sp\s*,\s*[^\s(]/i.test(strCode) || (blnM68k && /^\s*(lea\s+[^,]+|movea?\.l\s+[#(][^,]*),\s*(sp|a7)\s*$/i.test(strCode)) || (blnM65 && /^\s*(txs|tys)\b/i.test(strCode)))
			{
				blnBranch = true;
			}
		}

		// an inline #asm block runs with SP as the thread: a push (or a call, rst, ex (sp)) before it
		// switches SP writes over the thread words already run - the block works once and breaks
		// when that thread runs again. Warned, from the top to the first label (code after a label
		// is reached some other way) or the first ld sp. A pop is not warned: popping a word put in
		// the thread on purpose is how a block takes a parameter. Keyword procedures (their own
		// stack discipline) and the 68000 / 45GS02 aren't looked at
		if ((strTitle_a === '#asm') && !blnM68k && !blnM65 && (intPass === 2))
		{
			for (intI = 0; intI < arrLines.length; intI++)
			{
				strCode = arrLines[intI].substr(0, codePart(arrLines[intI]));
				if (/^\s*@?[A-Za-z_]\w*:/.test(strCode) || /^\s*ld\s+sp\s*,/i.test(strCode))
				{
					break;
				}
				if ((arrMatch = strCode.match(/^\s*(push|call|rst|ex\s*\(\s*sp\s*\))\b/i)))
				{
					strLine = 'W' + objRec_a.file + ':' + (objRec_a.line + 1 + intI) + ':asmsp';
					if (objErrorSeen[strLine] === undefined)
					{
						objErrorSeen[strLine] = true;
						arrWarnings.push({ file: objRec_a.file, line: objRec_a.line + 1 + intI, msg: '#asm: ' + arrMatch[1].replace(/\s+/g, ' ').toLowerCase() + ' while SP is the thread - it writes over the thread (the block works once, then breaks): switch to a stack first (ld sp, (ntc_csp) ... and back), or make it an asm keyword procedure' });
					}
					break;
				}
			}
		}

		arrCode.push(strName + ':\t\t; ' + strTitle_a + ', ' + objRec_a.file + ' line ' + objRec_a.line + (blnNormal ? ' (normal)' : ''));
		for (intI = 0; intI < arrLines.length; intI++)
		{
			strLine = arrLines[intI];
			intCut = codePart(strLine);
			strCode = strLine.substr(0, intCut);
			strComment = strLine.substr(intCut);
			strCode = strCode.replace(/\{([^{}]+)\}/g, function(strAll_a, strInner_a)
			{
				return asmName(strInner_a);
			});
			if (blnNormal && blnBranch)
			{
				if ((arrMatch = strCode.match(/^(\s+)ret\s*$/i)))
				{
					strCode = arrMatch[1] + 'jp ntc_xn';
				}
				else if ((arrMatch = strCode.match(/^(\s+)ret\s+(n?z|n?c|po|pe|p|m)\s*$/i)))
				{
					strCode = arrMatch[1] + 'jp ' + arrMatch[2] + ', ntc_xn';
				}
			}
			strCode = strCode.replace(/[A-Za-z_]\w*/g, function(strWord_a)
			{
				if (objLocal[strWord_a] === true)
				{
					return strName + '_' + strWord_a;
				}
				if (blnNormal && blnBranch && (strWord_a === 'ntc_next'))
				{
					return 'ntc_xn';
				}
				return strWord_a;
			});
			// a label at the start of a line gets the usual indent for the rest. @name: is sjasmplus's
			// global label: not the block's own (not prefixed), so another #asm block can name it - the
			// way to share code or a value between blocks (CyborgOS's SD card code reaches FileCall's)
			if (/^\S/.test(strCode) && !/^@?[A-Za-z_]\w*:/.test(strCode) && (trim(strCode).length > 0))
			{
				strCode = '\t\t\t' + trim(strCode);
			}
			// the BASIC line, so an assembler error points back to the source
			if (objOptions.sourcecomments && (trim(strCode).length > 0))
			{
				strComment = (strComment.length > 0) ? (strComment + ' [' + (objRec_a.line + 1 + intI) + ']') : ('\t\t; ' + objRec_a.file + ' ' + (objRec_a.line + 1 + intI));
			}
			arrCode.push(strCode + strComment);
		}
		arrCode.push('\t\t\t' + ((blnM68k || blnM65) ? 'rts' : ((blnNormal && blnBranch) ? 'jp ntc_xn' : 'ret')) + '\t\t\t; end of #asm');

		if (objAsmDone[strName] === undefined)
		{
			objAsmDone[strName] = true;
			arrAsmBlocks.push({ name: strName, lines: arrCode, orig: arrLines, file: objRec_a.file, line: objRec_a.line, module: objRec_a.module, proc: objRec_a.proc });
		}
	}

	// keyword label of an asm keyword procedure
	function asmKwLabel(objProc_a)
	{
		return 'fn_' + procBase(objProc_a).substr(2);
	}

	// A Sub or Function whose whole body is one #asm block that does not use
	// {param} or {result} becomes a keyword: dw fn_x, arg address, ...
	// [, result address]. The block pops them itself and ends with ret.
	// No stubs, no body thread, no saved return point.
	function findAsmKeywords()
	{
		var objHooked = {};
		var intI = 0;
		var intJ = 0;
		var arrRecs = null;
		var objProc = null;
		var objNames = null;
		var blnOk = false;
		var strCode = '';

		// AddressOf / Interrupt need the call stub: those stay procedures
		for (intI = 0; intI < arrRecords.length; intI++)
		{
			String(arrRecords[intI].src || '').replace(/\b(?:addressof|interrupt)\s+([a-z_][\w.]*)/gi, function(strAll_a, strName_a)
			{
				objHooked[strName_a.toLowerCase().split('.').pop()] = true;
				return strAll_a;
			});
		}
		for (intI = 0; intI < arrProcOrder.length; intI++)
		{
			arrRecs = objProcRecs[arrProcOrder[intI]];
			objProc = objEl[arrProcOrder[intI]];
			if (!objProc || ((objProc.kind !== 'sub') && (objProc.kind !== 'function')) || (arrRecs.length !== 3) || (arrRecs[1].k !== 'asm') || (objHooked[objProc.id.toLowerCase()] === true))
			{
				continue;
			}
			objNames = { result: true };
			procParams(objProc).forEach(function(objParam_a)
			{
				objNames[objParam_a.name.toLowerCase()] = true;
			});
			blnOk = true;
			for (intJ = 0; intJ < arrRecs[1].lines.length; intJ++)
			{
				strCode = arrRecs[1].lines[intJ].substr(0, codePart(arrRecs[1].lines[intJ]));
				if (/^\s*ld\s+sp\s*,\s*[^\s(]/i.test(strCode) || (blnM68k && /^\s*(lea\s+[^,]+|movea?\.l\s+[#(][^,]*),\s*(sp|a7)\s*$/i.test(strCode)) || (blnM65 && /^\s*(txs|tys)\b/i.test(strCode)))
				{
					blnOk = false;		// moves SP to a label / HL: a branch, stays a procedure
				}
				strCode.replace(/\{([^{}]+)\}/g, function(strAll_a, strInner_a)
				{
					if (objNames[trim(strInner_a).toLowerCase().split('.')[0]] === true)
					{
						blnOk = false;		// reads parameters by name: stays a procedure
					}
					return strAll_a;
				});
			}
			if (blnOk)
			{
				objProc.asmkw = true;
			}
		}
	}

	// storage of a dynamic array: the most any ReDim of it asks for
	function dynLabel(objEl_a)
	{
		var strLabel = descLabel(objEl_a) + '_data';

		declare(strLabel, 'dyn', objDynMax[objEl_a.full] || 1);

		return strLabel;
	}

	// ReDim [Preserve] a(lo To hi): constant bounds (there is no heap), 1 dimension.
	// The storage is as big as the biggest ReDim of the array; the descriptor gets
	// the bounds. Without Preserve the elements are cleared.
	function compileRedim(objRec_a)
	{
		var arrTo = null;
		var intI = 0;
		var intLo = 0;
		var intCount = 0;
		var objElement = null;
		var objHi = null;
		var objLo = null;
		var objVar = null;

		for (intI = 0; intI < objRec_a.vars.length; intI++)
		{
			objVar = objRec_a.vars[intI];
			objElement = resolve(objVar.name, false, true);
			if ((objElement === null) || (objElement.etype !== 'array'))
			{
				error('ReDim: ' + objVar.name + ' is not a dynamic array (Dim ' + objVar.name + '() first)');
				continue;
			}
			if (isParamArray(objElement))
			{
				error('ReDim: ' + objVar.name + ' is an array parameter');
				continue;
			}
			if (!isDynArray(objElement))
			{
				error('ReDim: ' + objVar.name + ' already has its size (Dim ' + objVar.name + '() for a dynamic array)');
				continue;
			}
			if (objElement.udt)
			{
				// a dynamic array of a Type: every field array gets the same ReDim
				udtLeaves(objElement.datatype, '').forEach(function(objLeaf_a)
				{
					compileRedim({ preserve: objRec_a.preserve, vars: [{ name: objVar.name + objLeaf_a.path, dims: objVar.dims }] });
				});
				continue;
			}
			if (objVar.dims.length !== 1)
			{
				error('ReDim: 1 dimension only');
				continue;
			}
			arrTo = objVar.dims[0].toLowerCase().split(/\s+to\s+/);
			objLo = (arrTo.length > 1) ? evalConst(arrTo[0]) : lit(objBase[objElement.module] || 0);
			objHi = evalConst(arrTo[arrTo.length - 1]);
			if ((objLo === null) || (objHi === null) || (objLo.k !== 'l') || (objHi.k !== 'l'))
			{
				error('ReDim: the bounds must be constants (there is no heap): ' + objVar.name);
				continue;
			}
			intLo = objLo.v;
			intCount = objHi.v - objLo.v + 1;
			if (intCount < 0)
			{
				error('ReDim: upper bound below lower bound: ' + objVar.name);
				continue;
			}
			if ((objDynMax[objElement.full] || 0) < intCount * elementSize(objElement))
			{
				objDynMax[objElement.full] = intCount * elementSize(objElement);
			}
			emit('kw_redim', [descLabel(objElement), dynLabel(objElement), intLo, elementSize(objElement), intCount, objRec_a.preserve ? 0 : 1]);
		}
	}

	// a() = Split(text [, sep]) - there is no heap: the array holds at most the
	// biggest of its ReDims and SPLIT_MOST elements; more parts are dropped
	function compileSplit(objElement_a, arrArgs_a)
	{
		var intMost = 16;
		var objSep = null;
		var objText = null;

		if ((arrArgs_a.length < 1) || (arrArgs_a.length > 2))
		{
			error('Split needs the text and maybe a separator');
			return;
		}
		if ((objDynMax[objElement_a.full] || 0) < intMost * elementSize(objElement_a))
		{
			objDynMax[objElement_a.full] = intMost * elementSize(objElement_a);
		}
		intMost = Math.floor(objDynMax[objElement_a.full] / elementSize(objElement_a));
		objText = strOf(compileExpr(arrArgs_a[0].text, null, 0), 0);
		objSep = (arrArgs_a.length > 1) ? strOf(compileExpr(arrArgs_a[1].text, null, 1), 1) : sv(stringLabel(' '));
		emit('kw_strsplit', [descLabel(objElement_a), dynLabel(objElement_a), intMost, objText.n, objSep.n, elementSize(objElement_a)]);
	}

	// Erase a: a dynamic array has no elements after it, a fixed one is cleared
	function compileErase(objRec_a)
	{
		var arrDims = null;
		var intBytes = 0;
		var intI = 0;
		var intJ = 0;
		var objElement = null;
		var strKey = '';

		for (intI = 0; intI < objRec_a.names.length; intI++)
		{
			objElement = resolve(objRec_a.names[intI], false, true);
			if ((objElement === null) || (objElement.etype !== 'array') || isParamArray(objElement))
			{
				error('Erase needs an array: ' + objRec_a.names[intI]);
				continue;
			}
			if (objElement.udt)
			{
				// an array of a Type: clear each field array
				for (strKey in objEl)
				{
					if (objEl.hasOwnProperty(strKey) && (strKey.indexOf(objElement.full + '.') === 0) && (objEl[strKey].etype === 'array') && !objEl[strKey].udt)
					{
						compileErase({ names: [objRec_a.names[intI] + strKey.substr(objElement.full.length)] });
					}
				}
				continue;
			}
			if (isDynArray(objElement))
			{
				emit('kw_redim', [descLabel(objElement), dynLabel(objElement), 0, elementSize(objElement), 0, 0]);
				continue;
			}
			arrDims = dimsOf(objElement);
			intBytes = elementSize(objElement);
			for (intJ = 0; intJ < arrDims.length; intJ++)
			{
				intBytes *= arrDims[intJ].n;
			}
			emit('kw_erase', [arrayLabel(objElement), intBytes]);
		}
	}

	function compileRecord(objRec_a)
	{
		var objCtl = null;
		var objValue = null;
		var objValues = null;
		var intId = 0;
		var intSave = 0;
		var strLabel = '';

		if (objRec_a.k === 'label')
		{
			declareLabel(baseLabel(objRec_a.name));
			return;
		}
		blnLastTransfer = false;

		switch (objRec_a.k)
		{
			case 'print':
				compilePrint(objRec_a.args);
				break;

			case 'input':
				compileInput(objRec_a.args);
				break;

			case 'assign':
				compileAssignRecord(objRec_a);
				break;

			case 'call':
				compileCallRecord(objRec_a);
				break;

			case 'callm':
				objValue = compileValue(objRec_a.expr, 0);
				if (objValue.k === 'l')
				{
					arrOut.push({ t: 'bp', name: argText(objValue) });
				}
				else
				{
					emit('kw_callv', [objValue]);
				}
				break;

			case 'if':
				ifBegin(objRec_a.cond, !!objRec_a.single);
				break;

			case 'elseif':
				ifElseIf(objRec_a.cond);
				break;

			case 'else':
				ifElse(!!objRec_a.single);
				break;

			case 'endif':
				ifEnd(!!objRec_a.single);
				break;

			case 'ifgoto':
				compileCond(objRec_a.cond, targetLabel(objRec_a.target) + strCopy, true);
				break;

			case 'select':
				selectBegin(objRec_a.expr);
				break;

			case 'case':
				selectCase(objRec_a.items);
				break;

			case 'caseelse':
				selectCase(null);
				break;

			case 'endselect':
				selectEnd();
				break;

			case 'while':
				intId = newId();
				objCtl = { type: 'WHILE', line: intLine, cond: objRec_a.cond, top: 'wh' + intId + '_t', test: 'wh' + intId + '_c', end: 'wh' + intId + '_e', mode: strMode };
				emit('kw_goto', [objCtl.test]);
				emitLabel(objCtl.top);
				arrCtl.push(objCtl);
				break;

			case 'wend':
				objCtl = ctlClose('WHILE', 'WEND');
				if (objCtl !== null)
				{
					modeCheck(objCtl, 'While');
					emitLabel(objCtl.test);
					intSave = intLine;
					intLine = objCtl.line;
					compileCond(objCtl.cond, objCtl.top, true);
					intLine = intSave;
					emitLabel(objCtl.end);
				}
				break;

			case 'do':
				intId = newId();
				objCtl = { type: 'DO', line: intLine, top: 'do' + intId + '_t', end: 'do' + intId + '_e', mode: strMode };
				emitLabel(objCtl.top);
				if (objRec_a.cond.length > 0)
				{
					compileCond(objRec_a.cond, objCtl.end, objRec_a.until);
				}
				arrCtl.push(objCtl);
				break;

			case 'loop':
				objCtl = ctlClose('DO', 'LOOP');
				if (objCtl !== null)
				{
					modeCheck(objCtl, 'Do');
					if (objRec_a.cond.length > 0)
					{
						compileCond(objRec_a.cond, objCtl.top, !objRec_a.until);
					}
					else
					{
						emit('kw_goto', [objCtl.top]);
					}
					emitLabel(objCtl.end);
				}
				break;

			case 'for':
				compileFor(objRec_a.v, objRec_a.start, objRec_a.limit, objRec_a.step);
				break;

			case 'next':
				compileNext(objRec_a.vars);
				break;

			case 'foreach':
				compileForEach(objRec_a.v, objRec_a.arr);
				break;

			case 'exit':
				if ((objRec_a.what === 'sub') || (objRec_a.what === 'function') || (objRec_a.what === 'property'))
				{
					if (strProc.length === 0)
					{
						error('Exit ' + objRec_a.what + ' outside a procedure');
						break;
					}
					if (strMode !== strProcEntry)
					{
						error('a procedure must end in the turbo mode it started in');
					}
					emitReturn(objEl[strProc]);
					blnLastTransfer = true;
					break;
				}
				objCtl = ctlFind(objRec_a.what.toUpperCase());
				if (objCtl === null)
				{
					error('EXIT ' + objRec_a.what.toUpperCase() + ' outside ' + objRec_a.what.toUpperCase());
				}
				else
				{
					emit('kw_goto', [objCtl.end]);
				}
				break;

			case 'goto':
				emit('kw_goto', [targetLabel(objRec_a.target) + strCopy]);
				blnLastTransfer = true;
				break;

			case 'ongoto':
				compileOnGoto(objRec_a);
				break;

			case 'gosub':
				compileGosub(targetLabel(objRec_a.target, 'gosub'));
				break;

			case 'return':
				compileReturn();
				blnLastTransfer = true;
				break;

			case 'end':
				emitStop();
				blnLastTransfer = true;
				break;

			case 'turbo':
				if (blnM68k || blnM65)
				{
					break;		// the 68000: interrupts are always on and never touch the thread - one mode
				}
				if (blnNoTurbo)
				{
					if (intPass === 2)
					{
						warning((objRec_a.on ? 'Turbo On' : 'Turbo Off') + ' does nothing with Option NoTurbo (normal mode only)');
					}
					break;
				}
				if (objRec_a.on && (strMode !== 't'))
				{
					if (strMode === 'n')
					{
						emitRaw('kw_turbo_on', [], false);
					}
					else
					{
						arrOut.push({ t: 'turbo', on: true });	// pass 1: entry mode unknown
					}
					strMode = 't';
				}
				else if (!objRec_a.on && (strMode !== 'n'))
				{
					if (strMode === 't')
					{
						emitRaw('kw_turbo_off', [], false);
					}
					strMode = 'n';
				}
				break;

			case 'cls':
				if (consoleVia())
				{
					consoleCall('Cls', [], 0);
					break;
				}
				emit('kw_cls', []);
				break;

			case 'frame':
				emit('kw_frame', []);
				break;

			case 'locate':
				if (consoleVia())
				{
					objValues = compileTwoValues(objRec_a.args, 'LOCATE');
					if (objValues !== null)
					{
						consoleCall('Locate', objValues, 0);
					}
					break;
				}
				compileLocate(objRec_a.args);
				break;

			case 'mode':
				if (consoleVia())
				{
					consoleCall('Mode', [compileValue(objRec_a.expr, 0)], 0);
					break;
				}
				objValue = compileValue(objRec_a.expr, 0);
				// <--- NEW (20261211-1)  Mode 3 (the literal) on cpc / cpcfw: the fast text mode - its own
				// keyword, so only a program with Mode 3 in it carries that code (a variable holding 3
				// gives mode 2, as before)
				if ((objValue.k === 'l') && (objValue.v === 3) && ((objOptions.platform === 'cpc') || (objOptions.platform === 'cpcfw')))
				{
					emit('kw_mode3', []);
					blnMode3 = true;
					break;
				}
				emit((objValue.k === 'l') ? 'kw_model' : 'kw_modev', [objValue]);
				break;

			case 'poke':
				compilePoke(objRec_a.args, objRec_a.word);
				break;

			case 'randomize':
				objValue = (objRec_a.expr.length > 0) ? compileValue(objRec_a.expr, 0) : null;
				if (objValue === null)
				{
					emit('kw_ticks', [tmp(0)]);
					objValue = vr(tmp(0));
				}
				emit((objValue.k === 'l') ? 'kw_seedl' : 'kw_seedv', [objValue]);
				break;

			case 'break':
				strLabel = 'bp_' + ((objRec_a.name.length > 0) ? objRec_a.name : ('line' + intLine)) + ((kwMode() === 'n') ? '_n' : '');
				if (objBreakpoints[strLabel] === undefined)
				{
					objBreakpoints[strLabel] = kwMode();
					arrBreakpoints.push(strLabel);
				}
				arrOut.push({ t: 'bp', name: strLabel });
				break;

			case 'asm':
				compileAsm(objRec_a);
				break;

			case 'redim':
				compileRedim(objRec_a);
				break;

			case 'erase':
				compileErase(objRec_a);
				break;

			case 'dim':
				checkDim(objRec_a);
				break;

			case 'const':
			case 'option':
			case 'type':
			case 'typeend':
				break;

			default:
				error('statement not supported here: ' + objRec_a.k);
				break;
		}
	}

	// declared types that are not there yet, dynamic arrays
	function checkDim(objRec_a)
	{
		var intI = 0;
		var objVar = null;
		var objElement = null;

		for (intI = 0; intI < objRec_a.vars.length; intI++)
		{
			objVar = objRec_a.vars[intI];
			if (['single', 'double', 'cur', 'object'].indexOf(objVar.type) > -1)
			{
				error(objVar.name + ': type ' + objVar.type + ' is not supported yet (Integer, Long, Byte, Boolean, String)');
			}
			else if ((objVar.type !== '') && (['int', 'long', 'byte', 'bool', 'str', 'variant'].indexOf(objVar.type) < 0) && !isUdt(objVar.type) && !isClass(objVar.type) && (objEl['#enum.' + objVar.type] === undefined))
			{
				error(objVar.name + ': unknown type ' + objVar.type);
			}
			if ((objVar.dims !== null) && (objVar.dims.length === 0) && (objEl[objVar.full] !== undefined))
			{
				if (!objEl[objVar.full].udt)
				{
					descLabel(objEl[objVar.full]);		// dynamic array: its descriptor (ReDim fills it)
				}
			}
			objElement = objEl[objVar.full];
			if ((objElement !== undefined) && (objElement.etype === 'array') && (objVar.dims !== null) && (objVar.dims.length > 0))
			{
				arrayLabel(objElement);
			}
		}
	}

	function setContext(objRec_a)
	{
		intLine = objRec_a.line;
		strFile = objRec_a.file;
		strModule = objRec_a.module;
		blnInClass = !!objRec_a.inclass;
	}

	function compileRecords(arrRecs_a)
	{
		var intI = 0;
		var objRec = null;

		for (intI = 0; intI < arrRecs_a.length; intI++)
		{
			objRec = arrRecs_a[intI];
			setContext(objRec);
			if (objOptions.sourcecomments && (intPass === 2) && (objRec.src !== undefined) && (objRec.src.length > 0) && ((objRec.line !== intLastComment) || (objRec.file !== strLastCommentFile)))
			{
				intLastComment = objRec.line;
				strLastCommentFile = objRec.file;
				emitComment(((arrFiles.length > 1) ? (objRec.file + ' ') : '') + objRec.line + ': ' + objRec.src);
			}
			compileRecord(objRec);
		}
	}

	function closeBlocks()
	{
		while (arrCtl.length > 0)
		{
			intLine = arrCtl[arrCtl.length - 1].line;
			error(arrCtl[arrCtl.length - 1].type + ' is not closed');
			arrCtl.pop();
		}
	}

	// one procedure in one mode
	function compileProc(strFull_a, strMode_a)
	{
		var arrRecs = objProcRecs[strFull_a] || [];
		var objProc = objEl[strFull_a];
		var objModes = objProcModes[strFull_a] || {};

		if ((objProc === undefined) || (arrRecs.length === 0))
		{
			return;
		}
		strProc = strFull_a;
		strMode = strMode_a;
		strProcEntry = strMode_a;
		var blnSafeProc = (intPass === 2) && objSafe[objProc.module];		// its code goes in a safe area (holeLayout places the ; @safe ... ; @endsafe block there)

		if (blnSafeProc) { emitComment('@safe'); }
		if (objProc.asmkw)
		{
			// a keyword: the same code serves both modes
			strCopy = '';
			setContext(arrRecs[1]);
			if (intPass === 2)
			{
				asmBlock(arrRecs[1], asmKwLabel(objProc), false, objProc.kind + ' ' + objProc.id + ' (asm keyword)');
			}
			if (blnSafeProc) { emitComment('@endsafe'); }
			strProc = '';
			return;
		}
		strCopy = ((intPass === 2) && (strMode_a === 'n') && objModes.t && objModes.n) ? '_n' : '';
		setContext(arrRecs[0]);
		arrCtl = [];
		if (intPass === 2)
		{
			emitComment('');
			emitComment(objProc.kind + ' ' + objProc.id + ((strMode_a === 'n') ? ' (normal mode)' : ' (turbo mode)'));
			procStubs(objProc, strMode_a);
			if (isOverlayProc(objProc))
			{
				arrOut.push({ t: 'ovl', name: objProc.module });	// its thread goes into the overlay
			}
		}
		emitLabel(procLabel(objProc, (strMode_a === 'E') ? 't' : strMode_a));
		if ((intPass === 2) && (objPkBody[procLabel(objProc, (strMode_a === 'E') ? 't' : strMode_a)] !== undefined))
		{
			// a class in a page: ntc_pkin's two words (the parameters' block in the page, its length)
			arrOut.push({ t: 'stub', name: objPkBody[procLabel(objProc, (strMode_a === 'E') ? 't' : strMode_a)], args: [String(objPkBlocks[objPkBody[procLabel(objProc, (strMode_a === 'E') ? 't' : strMode_a)]].total)], term: false, mode: kwMode() });
		}
		if (rsBody(objRsPlaced[procBase(objProc) + '_rs']) === procLabel(objProc, (strMode_a === 'E') ? 't' : strMode_a))
		{
			arrOut[arrOut.length - 1].rs = procBase(objProc) + '_rs';		// Option CompactCalls: the position word in front of the body
			if (typeof objRsPlaced[procBase(objProc) + '_rs'] === 'object')
			{
				arrOut[arrOut.length - 1].blk = objRsPlaced[procBase(objProc) + '_rs'];		// ... and its block (ntc_pcallb: the arguments in, the locals cleared)
			}
		}
		blnLastTransfer = false;
		compileRecords(arrRecs.slice(1, arrRecs.length - 1));
		setContext(arrRecs[arrRecs.length - 1]);
		closeBlocks();
		if (strMode !== strMode_a)
		{
			error(objProc.id + ' must end in the turbo mode it started in');
		}
		emitReturn(objProc);
		if ((intPass === 2) && isOverlayProc(objProc))
		{
			arrOut.push({ t: 'ovlend' });
		}
		if (blnSafeProc) { emitComment('@endsafe'); }
		strProc = '';
		strCopy = '';
	}

	// the pages' contents: for each page its classes' threads (copies of a class that is in
	// more than one page get every label they define renamed, label__page), calls between
	// classes of the same page through local entries (no page switch), GOTO / GOSUB stubs
	// for the renamed copies, the paged variables; the copy tables (main memory) and the
	// DISPLAY lines of the layout (sjasmplus prints them when assembling)
	function composePages()
	{
		var objOut = { pages: {}, vars: {}, display: {}, tables: [], layout: [] };
		var strIndent = '\t\t\t';

		function homeOf(strModule_a)
		{
			return objClassKind[strModule_a].home;
		}
		function sfxOf(strModule_a, strPage_a)
		{
			return (homeOf(strModule_a) === strPage_a) ? '' : '__' + strPage_a;
		}
		function codeEnd(str_a)
		{
			var intI = str_a.indexOf(';');

			return (intI < 0) ? str_a.length : intI;
		}

		arrPageOrder.forEach(function(strId_a)
		{
			var objPage = objPages[strId_a];
			var arrLines = [];
			var arrVars = [];
			var arrDisplay = [];
			var arrEntries = [];
			var objEntries = {};
			var arrStubs = [];
			var intVars = 0;
			var intEst = 0;
			var arrSizes = [];

			arrLines.push(strIndent + 'dw NTC_STAMP\t\t; the build stamp: the loader checks it against the program\'s');
			intEst += 2;
			objPage.classes.forEach(function(strModule_a, intClass_a)
			{
				var strSfx = sfxOf(strModule_a, strId_a);
				var arrDefs = [];
				var objStubUsed = {};
				var objRe = null;
				var strTag = 'ovl_' + strId_a + '__' + intClass_a;
				var intBytes = 0;

				(objOvlAsm[strModule_a] || []).forEach(function(str_a)
				{
					var arrMatch = str_a.match(/^([A-Za-z_]\w*):/);

					if (arrMatch)
					{
						arrDefs.push(arrMatch[1]);
					}
				});
				(objOvlVars[strModule_a] || []).forEach(function(objItem_a)
				{
					arrDefs.push(objItem_a.label);
				});
				if ((strSfx.length > 0) && (arrDefs.length > 0))
				{
					objRe = new RegExp('\\b(' + arrDefs.join('|') + ')(_go|_gs|_rt)?\\b', 'g');
					// #asm blocks are in main memory, shared by the copies: one that names a label
					// of the class's threads would reach the home copy from every page
					arrAsmBlocks.forEach(function(objBlock_a)
					{
						var objFound = null;

						if ((objBlock_a.module !== strModule_a) || asmInBank(objBlock_a))
						{
							return;
						}
						objBlock_a.lines.forEach(function(str_a)
						{
							var arrWords = str_a.substr(0, codeEnd(str_a)).match(/[A-Za-z_]\w*/g) || [];

							arrWords.forEach(function(strWord_a)
							{
								if ((objFound === null) && (arrDefs.indexOf(strWord_a) > -1))
								{
									objFound = strWord_a;
								}
							});
						});
						if ((objFound !== null) && (intClass_a >= 0) && !objBlock_a.copyerr)
						{
							objBlock_a.copyerr = true;
							arrErrors.push({ file: objBlock_a.file, line: objBlock_a.line, msg: 'an #asm block in ' + strModule_a + ' names ' + objFound + ' (its threads): ' + strModule_a + ' is in more than one page, and the block (in main memory) would reach the home copy from every page' });
						}
					});
				}
				arrLines.push(strTag + '_s:\t\t; ' + strModule_a + ((strSfx.length > 0) ? ' (a copy: its labels end ' + strSfx + ')' : ''));
				(objOvlAsm[strModule_a] || []).forEach(function(str_a)
				{
					var intEnd = codeEnd(str_a);
					var strCode = str_a.substr(0, intEnd);
					var strRest = str_a.substr(intEnd);
					var arrMatch = strCode.match(/^(\s*dw\s+)([A-Za-z_]\w*)(.*)$/);
					var strWord = '';
					var objCallee = null;
					var strEntry = '';

					// a call to a class in this page: its local entry
					if (arrMatch && (arrMatch[2].length > 2) && (arrMatch[2].substr(arrMatch[2].length - 2) === '_c'))
					{
						strWord = arrMatch[2].substr(0, arrMatch[2].length - 2);
						objCallee = objStubClass[strWord];
						if (objCallee && (objPage.classes.indexOf(objCallee.module) > -1) && objLocalCalled[objCallee.proc])
						{
							strEntry = strWord + '_cl' + sfxOf(objCallee.module, strId_a);
							if (objEntries[strEntry] === undefined)
							{
								objEntries[strEntry] = true;
								arrEntries.push({ label: strEntry, body: strWord + sfxOf(objCallee.module, strId_a), stub: strWord + '_c', copied: objClassKind[objCallee.module].pages.length > 1 });
							}
							strCode = arrMatch[1] + strEntry + arrMatch[3];
						}
					}
					if (objRe !== null)
					{
						strCode = strCode.replace(objRe, function(strAll_a, strName_a, strKind_a)
						{
							if (strKind_a)
							{
								objStubUsed[strName_a + '|' + strKind_a] = { name: strName_a, kind: strKind_a };
							}
							return strName_a + strSfx + (strKind_a || '');
						});
					}
					arrMatch = strCode.match(/^\s*dw\s+(.*)$/);
					if (arrMatch)
					{
						intBytes += 2 * arrMatch[1].split(',').length;
					}
					arrLines.push(strCode + strRest);
				});
				// GOTO / GOSUB stubs for a copy's renamed labels (the program's point to the home copy)
				Object.keys(objStubUsed).forEach(function(strKey_a)
				{
					var objUse = objStubUsed[strKey_a];
					var strMode_ = objLabelMode[objUse.name] || 't';

					if (objUse.kind === '_go')
					{
						arrStubs.push(objUse.name + strSfx + '_go:' + strIndent + 'ld sp, ' + objUse.name + strSfx);
						arrStubs.push(strIndent + exitCode(strMode_));
					}
					else if (objUse.kind === '_gs')
					{
						arrStubs.push(objUse.name + strSfx + '_gs:' + strIndent + 'ld (' + objUse.name + '_rs), sp');
						arrStubs.push(strIndent + 'ld sp, ' + objUse.name + strSfx);
						arrStubs.push(strIndent + exitCode(strMode_));
					}
					else
					{
						arrStubs.push(objUse.name + strSfx + '_rt:' + strIndent + 'ld sp, (' + objUse.name + '_rs)');
						arrStubs.push(strIndent + exitCode(strMode_));
					}
					intBytes += 5;
				});
				arrLines.push(strTag + '_e:');
				arrSizes.push({ module: strModule_a, tag: strTag, copy: strSfx.length > 0, bytes: intBytes });
				intEst += intBytes;
			});
			var arrPageBankStubs = [];
			objPage.classes.forEach(function(strModule_b)
			{
				if (objBankStubs[strModule_b])
				{
					arrPageBankStubs.push('; ' + strModule_b + ': stubs for subs called only from this page');
					arrPageBankStubs = arrPageBankStubs.concat(objBankStubs[strModule_b]);
				}
			});
			if ((arrEntries.length > 0) || (arrStubs.length > 0) || (arrPageBankStubs.length > 0))
			{
				arrLines.push('; calls from this page into it (no page switch), GOTO / GOSUB of copies');
				arrLines.push('ovl_' + strId_a + '__x_s:');
			}
			arrEntries.forEach(function(objEntry_a)
			{
				if (objEntry_a.copied)
				{
					arrLines.push(objEntry_a.label + ':' + strIndent + 'ld hl, ' + objEntry_a.body + '\t; this page\'s copy');
					arrLines.push(strIndent + 'ld (ntc_ovl_body), hl');
					arrLines.push(strIndent + 'ld a, 1');
					intEst += 6;
				}
				else
				{
					arrLines.push(objEntry_a.label + ':' + strIndent + 'ld a, 1');
				}
				arrLines.push(strIndent + 'ld (ntc_ovl_lc), a');
				arrLines.push(strIndent + 'jp ' + objEntry_a.stub);
				intEst += 8;
			});
			arrLines = arrLines.concat(arrStubs);
			arrLines = arrLines.concat(arrPageBankStubs);
			if ((arrEntries.length > 0) || (arrStubs.length > 0) || (arrPageBankStubs.length > 0))
			{
				arrLines.push('ovl_' + strId_a + '__x_e:');
			}
			arrLines.push(strIndent + 'dw 0\t\t\t; (never empty)');
			// Paged Strings: in the file (their capacity byte goes before them), each copy its own
			objPage.classes.forEach(function(strModule_a)
			{
				var strSfx = sfxOf(strModule_a, strId_a);

				(objOvlVars[strModule_a] || []).forEach(function(objItem_a)
				{
					if ((objItem_a.kind === 'str') || (objItem_a.kind === 'strfix'))
					{
						arrLines.push(strIndent + 'db ' + objItem_a.size + '\t\t\t; capacity');
						if (objItem_a.kind === 'str')
						{
							arrLines.push(objItem_a.label + strSfx + ':' + strIndent + 'ds ' + (objItem_a.size + 1));
						}
						else
						{
							arrLines.push(objItem_a.label + strSfx + ':' + strIndent + 'ds ' + objItem_a.size + ', 32');
							arrLines.push(strIndent + 'db 0');
						}
						intEst += objItem_a.size + 2;
					}
				});
			});
			objPage.classes.forEach(function(strModule_a)
			{
				var strSfx = sfxOf(strModule_a, strId_a);

				(objOvlVars[strModule_a] || []).forEach(function(objItem_a)
				{
					var intSize = (objItem_a.kind === 'long') ? 4 : (((objItem_a.kind === 'str') || (objItem_a.kind === 'strfix')) ? 0 : (bssSize(objItem_a) || 2));

					if (intSize > 0)
					{
						arrVars.push(objItem_a.label + strSfx + '\t\tequ ovl_' + strId_a + '_end + ' + intVars + '\t\t; ' + intSize + ' bytes (' + strModule_a + ')');
						intVars += intSize;
					}
				});
			});
			arrVars.push('ovl_' + strId_a + '_vsize\tequ ' + intVars + '\t\t; its page variables; its local memory is the rest, to #8000');
			// the layout, as the assembler counts it
			arrDisplay.push(strIndent + 'DISPLAY "page ' + objPage.name + ' (' + objPage.file + '):"');
			arrSizes.forEach(function(objSize_a)
			{
				arrDisplay.push(strIndent + 'DISPLAY "  ' + objSize_a.module + (objSize_a.copy ? ' (copy)' : (objClassKind[objSize_a.module].pages.length > 1 ? ' (home)' : '')) + ' ", /D, ' + objSize_a.tag + '_e - ' + objSize_a.tag + '_s');
			});
			if ((arrEntries.length > 0) || (arrStubs.length > 0))
			{
				arrDisplay.push(strIndent + 'DISPLAY "  (local entries, stubs) ", /D, ovl_' + strId_a + '__x_e - ovl_' + strId_a + '__x_s');
			}
			arrDisplay.push(strIndent + 'DISPLAY "  page variables ", /D, ovl_' + strId_a + '_vsize, ", free ", /D, #8000 - (ovl_' + strId_a + '_end + ovl_' + strId_a + '_vsize)');
			objOut.pages[strId_a] = arrLines;
			objOut.vars[strId_a] = arrVars;
			objOut.display[strId_a] = arrDisplay;
			if (intEst + intVars + 2 > 16384)
			{
				arrErrors.push({ file: objPage.srcfile, line: objPage.line, msg: 'page ' + objPage.name + ' (' + objPage.classes.join(', ') + ') is more than 16K: about ' + (intEst + intVars + 2) + ' bytes' });
			}
			objOut.layout.push({ page: objPage.name, file: objPage.file, classes: arrSizes.map(function(objSize_a) { return { module: objSize_a.module, copy: objSize_a.copy, home: !objSize_a.copy && (objClassKind[objSize_a.module].pages.length > 1), bytes: objSize_a.bytes }; }), vars: intVars, bytes: intEst + intVars + 2 });
		});
		// the copy tables: a procedure of a class in more than one page
		Object.keys(objStubClass).forEach(function(strBody_a)
		{
			var objStub = objStubClass[strBody_a];
			var arrIn = objClassKind[objStub.module].pages;
			var arrRows = [];

			if (arrIn.length < 2)
			{
				return;
			}
			// with Private Paged variables each copy keeps its own: calls from outside use the home copy
			arrRows = ((objOvlVars[objStub.module] || []).length > 0) ? [arrIn[0]] : arrIn;
			objOut.tables.push(strBody_a + '_ct:\tdb ' + arrRows.length + ((arrRows.length < arrIn.length) ? '\t\t; paged variables: the home copy only' : ''));
			arrRows.forEach(function(strPage_a)
			{
				objOut.tables.push(strIndent + 'dw ' + objPages[strPage_a].blk + ', ' + strBody_a + sfxOf(objStub.module, strPage_a));
			});
		});
		return objOut;
	}

	// a (threaded) procedure of an overlay class. Asm keyword bodies are not threaded
	// procedures and get no call stub, so they are excluded here and placed in the
	// class's bank separately (asmInBank); the compiler-added lifecycle members stay in main
	function isOverlayProc(objProc_a)
	{
		return !objProc_a.asmkw && (objClassKind[objProc_a.module] !== undefined) && (objClassKind[objProc_a.module].kind === 'overlay');
	}

	// the compiler-added overlay lifecycle keywords (Load / Unload / Loaded / Page /
	// Local*): these must stay in main memory - they run while the class is NOT loaded
	var objOvlLifecycle = { load: 1, unload: 1, loaded: 1, page: 1, localstart: 1, localsize: 1, localalloc: 1, localfree: 1 };

	// an #asm block (an inline block or an asm keyword body) that belongs inside its
	// overlay class's bank rather than in main memory. A class is self-contained: its
	// own #asm stays within its bounds, called by its own code with a bare dw (same
	// bank). Only the compiler-added lifecycle members stay in main
	function asmInBank(objBlock_a)
	{
		var objProc_a = null;

		if (!objBlock_a.module || (objClassKind[objBlock_a.module] === undefined) || (objClassKind[objBlock_a.module].kind !== 'overlay'))
		{
			return false;
		}
		objProc_a = objEl[objBlock_a.proc];
		if (objProc_a && objProc_a.asmkw && objOvlLifecycle[String(objProc_a.id).toLowerCase()])
		{
			return false;		// a lifecycle member: runs while the class is out, stays in main
		}
		return true;
	}

	// a procedure nobody calls: compiled for its errors, the code is dropped
	function compileUnused(strFull_a)
	{
		var intOut = arrOut.length;
		var intStubs = arrProcStubs.length;
		var objSavePk = {};
		var objSavePkBody = {};
		var objSavePkModes = { n: objPkModes.n, t: objPkModes.t };
		var intSavePkMax = intPkMax;
		var intDecl = arrDecl.length;
		var intFast = arrFastUse.length;
		var intBreak = arrBreakpoints.length;
		var intAsm = arrAsmBlocks.length;
		var blnSaveGosub = blnGosub;
		var intI = 0;
		var objSaveDone = {};
		var objSaveStubClass = {};
		var objSaveRs = {};
		var objSaveBlocks = {};
		var strKey = '';

		for (strKey in objRsPlaced) { if (objRsPlaced.hasOwnProperty(strKey)) { objSaveRs[strKey] = true; } }
		for (strKey in objParamBlocks) { if (objParamBlocks.hasOwnProperty(strKey)) { objSaveBlocks[strKey] = true; } }
		for (strKey in objPkBlocks) { if (objPkBlocks.hasOwnProperty(strKey)) { objSavePk[strKey] = true; } }
		for (strKey in objPkBody) { if (objPkBody.hasOwnProperty(strKey)) { objSavePkBody[strKey] = true; } }
		for (strKey in objProcStubDone)
		{
			if (objProcStubDone.hasOwnProperty(strKey))
			{
				objSaveDone[strKey] = true;
			}
		}
		for (strKey in objStubClass)
		{
			if (objStubClass.hasOwnProperty(strKey))
			{
				objSaveStubClass[strKey] = true;
			}
		}
		objProcModes[strFull_a] = { t: true };
		compileProc(strFull_a, 't');
		delete objProcModes[strFull_a];
		arrOut.length = intOut;
		// the throwaway compile may have registered stub-class entries (objStubClass); drop the ones
		// it added, or the copy tables would name a body that was never emitted (Label not found)
		for (strKey in objStubClass)
		{
			if (objStubClass.hasOwnProperty(strKey) && !objSaveStubClass[strKey])
			{
				delete objStubClass[strKey];
			}
		}
		arrProcStubs.length = intStubs;
		for (strKey in objPkBlocks)
		{
			if (objPkBlocks.hasOwnProperty(strKey) && !objSavePk[strKey])
			{
				objPkBlocks[strKey].labels.forEach(function(str_a) { delete objPkOf[str_a]; delete objPagedLabel[str_a]; });
				delete objPkBlocks[strKey];
			}
		}
		for (strKey in objPkBody)
		{
			if (objPkBody.hasOwnProperty(strKey) && !objSavePkBody[strKey]) { delete objPkBody[strKey]; }
		}
		objPkModes = objSavePkModes;
		intPkMax = intSavePkMax;
		// (and the compact stubs' notes: the rs in front of a body never emitted, a parameter block)
		for (strKey in objRsPlaced)
		{
			if (objRsPlaced.hasOwnProperty(strKey) && !objSaveRs[strKey]) { delete objRetCompact[rsBody(objRsPlaced[strKey])]; delete objRsPlaced[strKey]; }
		}
		for (strKey in objParamBlocks)
		{
			if (objParamBlocks.hasOwnProperty(strKey) && !objSaveBlocks[strKey])
			{
				objParamBlocks[strKey].forEach(function(str_a) { delete objParamBlockOf[str_a]; });
				delete objParamBlocks[strKey];
			}
		}
		for (intI = intDecl; intI < arrDecl.length; intI++)
		{
			delete objDecl[arrDecl[intI].label];
		}
		arrDecl.length = intDecl;
		objProcStubDone = objSaveDone;
		for (intI = intFast; intI < arrFastUse.length; intI++)
		{
			delete objFastUse[arrFastUse[intI]];
		}
		arrFastUse.length = intFast;
		for (intI = intBreak; intI < arrBreakpoints.length; intI++)
		{
			delete objBreakpoints[arrBreakpoints[intI]];
		}
		arrBreakpoints.length = intBreak;
		for (intI = intAsm; intI < arrAsmBlocks.length; intI++)
		{
			delete objAsmDone[arrAsmBlocks[intI].name];
		}
		arrAsmBlocks.length = intAsm;
		blnGosub = blnSaveGosub;
	}

	function resetPass(intPass_a)
	{
		intPass = intPass_a;
		arrOut = [];
		arrDecl = [];
		objDecl = {};
		arrStrings = [];
		objStrings = {};
		objLits = {};
		arrLits = [];
		arrCtl = [];
		arrBreakpoints = [];
		objBreakpoints = {};
		arrLabelRefs = [];
		intLabelId = 0;
		intMaxTemp = -1;
		intMaxSTemp = -1;
		intMaxLTemp = -1;
		blnGosub = false;
		objGlyphs = {};
		blnLastTransfer = false;
		objGotoStubs = {};
		arrGotoStubs = [];
		objLabelMode = {};
		arrGotoRefs = [];
		arrProcStubs = [];
		objProcStubDone = {};
		objRefLabel = {};
		objRefSlotUsed = {};
		objRefSites = {};
		objBodyProc = {};
		objCompactModes = {};
		objRetCompact = {};
		objRsPlaced = {};
		objParamBlocks = {};
		objParamBlockOf = {};
		objPkBlocks = {};
		objPkOf = {};
		objPkBody = {};
		objPkModes = {};
		intPkMax = 0;
		arrAsmBlocks = [];
		objAsmDone = {};
		objFastUse = {};
		arrFastUse = [];
		objConstCache = {};
	}

	function compilePass(intPass_a)
	{
		var intI = 0;
		var strMode_ = '';

		resetPass(intPass_a);

		// module level declarations
		if (intPass === 2)
		{
			strProc = '';
			for (intI = 0; intI < arrRecords.length; intI++)
			{
				if ((arrRecords[intI].k === 'dim') && (arrRecords[intI].proc === ''))
				{
					setContext(arrRecords[intI]);
					checkDim(arrRecords[intI]);
				}
			}
		}

		// main program
		strProc = '';
		strCopy = '';
		strMode = strStartMode;
		if (intPass === 1)
		{
			arrIslots.forEach(function(objSlot_a)
			{
				var objTick = objEl[objSlot_a.module + '.tick'];

				if ((objTick === undefined) || (objTick.etype !== 'proc') || (objTick.kind !== 'sub') || (procParams(objTick).length > 0))
				{
					if (!objSlot_a.bad)
					{
						arrErrors.push({ file: objSlot_a.file, line: objSlot_a.line, msg: 'Option Class Interrupt: the class needs a Sub Tick() with no parameters' });
					}
					objSlot_a.bad = true;
					return;
				}
				objSlot_a.tick = objTick;
				blnHookUsed = true;
				arrScanProcCalls.push({ from: '', to: objTick.full, mode: 'n', line: objSlot_a.line, file: objSlot_a.file, root: true });
			});
		}
		compileRecords(arrMainRecs);
		closeBlocks();
		emitStop();

		// procedures
		for (intI = 0; intI < arrProcOrder.length; intI++)
		{
			if (intPass === 1)
			{
				compileProc(arrProcOrder[intI], 'E');
			}
			else if (objProcModes[arrProcOrder[intI]] === undefined)
			{
				compileUnused(arrProcOrder[intI]);
			}
			else
			{
				for (strMode_ in objProcModes[arrProcOrder[intI]])
				{
					if (objProcModes[arrProcOrder[intI]].hasOwnProperty(strMode_))
					{
						compileProc(arrProcOrder[intI], strMode_);
					}
				}
			}
		}
	}

	// ------------------------------------------------------------
	// peephole
	// ------------------------------------------------------------

	function peephole()
	{
		var arrNew = [];
		var blnChanged = true;
		var intGuard = 0;
		var intI = 0;
		var intJ = 0;
		var intArg = 0;
		var objItem = null;
		var objNext = null;
		var objTargets = {};
		var strTarget = '';

		// jump threading: a branch to a label that is just a goto, goes straight there
		for (intI = 0; intI < arrOut.length; intI++)
		{
			if (arrOut[intI].t === 'label')
			{
				intJ = intI + 1;
				while ((intJ < arrOut.length) && ((arrOut[intJ].t === 'label') || (arrOut[intJ].t === 'comment')))
				{
					intJ++;
				}
				if ((intJ < arrOut.length) && (arrOut[intJ].t === 'kw') && (arrOut[intJ].kw === 'kw_goto'))
				{
					objTargets[arrOut[intI].name] = arrOut[intJ].args[0];
				}
			}
		}

		for (intI = 0; intI < arrOut.length; intI++)
		{
			objItem = arrOut[intI];
			if ((objItem.t === 'kw') && (BRANCH_LABEL_ARG[objItem.kw] !== undefined))
			{
				intArg = BRANCH_LABEL_ARG[objItem.kw];
				strTarget = objItem.args[intArg];
				intGuard = 0;
				while ((objTargets[strTarget] !== undefined) && (objTargets[strTarget] !== strTarget) && (intGuard < 50) && (objLabelMode[objTargets[strTarget]] === objLabelMode[strTarget]))
				{
					strTarget = objTargets[strTarget];
					intGuard++;
				}
				objItem.args[intArg] = strTarget;
			}
		}

		// goto to the very next label
		while (blnChanged)
		{
			blnChanged = false;
			arrNew = [];
			for (intI = 0; intI < arrOut.length; intI++)
			{
				objItem = arrOut[intI];
				if ((objItem.t === 'kw') && (objItem.kw === 'kw_goto'))
				{
					intJ = intI + 1;
					while ((intJ < arrOut.length) && ((arrOut[intJ].t === 'label') || (arrOut[intJ].t === 'comment')))
					{
						objNext = arrOut[intJ];
						if ((objNext.t === 'label') && (objNext.name === objItem.args[0]))
						{
							break;
						}
						intJ++;
					}
					if ((intJ < arrOut.length) && (arrOut[intJ].t === 'label') && (arrOut[intJ].name === objItem.args[0]))
					{
						blnChanged = true;
						continue;
					}
				}
				arrNew.push(objItem);
			}
			arrOut = arrNew;
		}

		// code after an unconditional goto up to the next label can never run
		arrNew = [];
		blnChanged = false;
		for (intI = 0; intI < arrOut.length; intI++)
		{
			objItem = arrOut[intI];
			if (objItem.t === 'label')
			{
				blnChanged = false;
			}
			if (!blnChanged || (objItem.t === 'comment') || (objItem.t === 'ovl') || (objItem.t === 'ovlend'))
			{
				arrNew.push(objItem);
			}
			if (((objItem.t === 'kw') && ((objItem.kw === 'kw_goto') || (objItem.kw === 'kw_stop') || (objItem.kw === 'kw_return'))) || ((objItem.t === 'stub') && objItem.term))
			{
				blnChanged = true;
			}
		}
		arrOut = arrNew;
	}

	// ------------------------------------------------------------
	// library linking (two modes)
	// Normal mode lets interrupts in at safe points: every branch
	// (a section that loads SP, or jumps into one) gets a normal mode
	// copy with ret -> jp ntc_xn, ntc_next -> ntc_xn and its labels
	// renamed _n. Everything else is the same code in both modes.
	// ------------------------------------------------------------

	function parseSections(strText_a, objInto_a, arrOrder_a)
	{
		var arrLines = strText_a.replace(/\r/g, '').split('\n');
		var arrMatch = null;
		var arrParts = [];
		var intI = 0;
		var intJ = 0;
		var objCurrent = null;
		var blnSkip = false;

		for (intI = 0; intI < arrLines.length; intI++)
		{
			if ((arrMatch = arrLines[intI].match(/^;##\s+(\S+)(.*)$/)))
			{
				arrParts = trim(arrMatch[2]).length > 0 ? trim(arrMatch[2]).split(/\s+/) : [];
				objCurrent = { name: arrMatch[1], deps: [], shared: false, lines: [], labels: [], header: arrLines[intI] };
				blnSkip = false;
				for (intJ = 0; intJ < arrParts.length; intJ++)
				{
					if (arrParts[intJ] === '@shared')
					{
						objCurrent.shared = true;
					}
					else if (arrParts[intJ] === '@data')
					{
						objCurrent.shared = true;		// variables: one copy for both modes
						objCurrent.auto = true;			// linked when a linked section names one of its labels
					}
					else if (arrParts[intJ] === '@unit')
					{
						objCurrent.auto = true;			// a small routine: linked when a linked section names it
					}
					else if (arrParts[intJ] === '@const')
					{
						objCurrent.isconst = true;		// read only (tables): a cartridge ROM keeps it in the ROM (romLayout)
					}
					else if (arrParts[intJ] === '@romram')
					{
						objCurrent.romram = true;		// in the keyword library ROM this runs from RAM (ntcRomAsm)
					}
					else if (arrParts[intJ] === '@far')
					{
						objCurrent.far = true;			// real stack code: a keyword ROM set may put it in another ROM (ntcRomAsm)
					}
					else if (arrParts[intJ] === '@ramonly')
					{
						objCurrent.ramonly = true;		// not in the keyword library ROM: a Library: ROM program has its own copy
					}
					else if (arrParts[intJ].substr(0, 4) === '@if:')
					{
						// only when that #Const is set (NTC_MEM_SMALL ...): else the section isn't there
						blnSkip = (objDefinesIn[arrParts[intJ].substr(4).toLowerCase()] === undefined);
						objCurrent.header = objCurrent.header.replace(/\s+@if:\S+/, '');
					}
					else
					{
						objCurrent.deps.push(arrParts[intJ]);
					}
				}
				if (blnSkip)
				{
					continue;		// its lines go to objCurrent, which is not kept
				}
				if (objInto_a[objCurrent.name] === undefined)
				{
					arrOrder_a.push(objCurrent.name);
				}
				objInto_a[objCurrent.name] = objCurrent;
			}
			else if (objCurrent !== null)
			{
				objCurrent.lines.push(arrLines[intI]);
				if ((arrMatch = arrLines[intI].match(/^([A-Za-z_]\w*):/)) || (arrMatch = arrLines[intI].match(/^([A-Za-z_]\w*)\s+equ\b/i)))
				{
					objCurrent.labels.push(arrMatch[1]);
				}
			}
		}
	}

	// code part of an asm line (before the ; comment, outside quotes)
	function codePart(strLine_a)
	{
		var blnInString = false;
		var intI = 0;
		var strChar = '';

		for (intI = 0; intI < strLine_a.length; intI++)
		{
			strChar = strLine_a.substr(intI, 1);
			if ((strChar === '"') || (strChar === "'"))
			{
				if (!blnInString)
				{
					blnInString = strChar;
				}
				else if (blnInString === strChar)
				{
					blnInString = false;
				}
			}
			else if ((strChar === ';') && !blnInString)
			{
				return intI;
			}
		}

		return strLine_a.length;
	}

	function markModeSections(objSections_a, arrOrder_a)
	{
		var blnChanged = true;
		var intI = 0;
		var intJ = 0;
		var objLabel = {};
		var objSection = null;
		var strCode = '';
		var arrWords = null;
		var intK = 0;

		for (intI = 0; intI < arrOrder_a.length; intI++)
		{
			objSection = objSections_a[arrOrder_a[intI]];
			objSection.mode = false;
			if (objSection.shared)
			{
				continue;
			}
			// a section that moves SP (a branch) is a safe point in normal mode
			for (intJ = 0; intJ < objSection.lines.length; intJ++)
			{
				strCode = objSection.lines[intJ].substr(0, codePart(objSection.lines[intJ]));
				if (/^\s+ld\s+sp\s*,/i.test(strCode))
				{
					objSection.mode = true;
					break;
				}
			}
		}

		while (blnChanged)
		{
			blnChanged = false;
			objLabel = {};
			for (intI = 0; intI < arrOrder_a.length; intI++)
			{
				objSection = objSections_a[arrOrder_a[intI]];
				if (objSection.mode)
				{
					for (intJ = 0; intJ < objSection.labels.length; intJ++)
					{
						objLabel[objSection.labels[intJ]] = true;
					}
				}
			}
			for (intI = 0; intI < arrOrder_a.length; intI++)
			{
				objSection = objSections_a[arrOrder_a[intI]];
				if (objSection.mode || objSection.shared)
				{
					continue;
				}
				for (intJ = 0; intJ < objSection.lines.length && !objSection.mode; intJ++)
				{
					strCode = objSection.lines[intJ].substr(0, codePart(objSection.lines[intJ]));
					if (/^\s+(jp|jr|ld)\b/i.test(strCode))
					{
						arrWords = strCode.match(/[A-Za-z_]\w*/g) || [];
						for (intK = 1; intK < arrWords.length; intK++)
						{
							if (objLabel[arrWords[intK]] === true)
							{
								objSection.mode = true;
								blnChanged = true;
								break;
							}
						}
					}
				}
			}
		}

		objLabel = {};
		for (intI = 0; intI < arrOrder_a.length; intI++)
		{
			objSection = objSections_a[arrOrder_a[intI]];
			if (objSection.mode)
			{
				for (intJ = 0; intJ < objSection.labels.length; intJ++)
				{
					objLabel[objSection.labels[intJ]] = true;
				}
			}
		}

		return objLabel;
	}

	// normal mode copy of a section
	function normalCopy(objSection_a, objModeLabels_a)
	{
		var arrResult = [];
		var arrMatch = null;
		var intCut = 0;
		var intI = 0;
		var strCode = '';
		var strComment = '';
		var strLine = '';

		for (intI = 0; intI < objSection_a.lines.length; intI++)
		{
			strLine = objSection_a.lines[intI];
			intCut = codePart(strLine);
			strCode = strLine.substr(0, intCut);
			strComment = strLine.substr(intCut);
			if ((arrMatch = strCode.match(/^(\s+)ret\s*$/i)))
			{
				strCode = arrMatch[1] + 'jp ntc_xn';
			}
			else if ((arrMatch = strCode.match(/^(\s+)ret\s+(n?z|n?c|po|pe|p|m)\s*$/i)))
			{
				strCode = arrMatch[1] + 'jp ' + arrMatch[2] + ', ntc_xn';
			}
			strCode = strCode.replace(/[A-Za-z_]\w*/g, function(strWord_a)
			{
				if (strWord_a === 'ntc_next')
				{
					return 'ntc_xn';
				}
				if (objModeLabels_a[strWord_a] === true)
				{
					return strWord_a + '_n';
				}
				return strWord_a;
			});
			arrResult.push(strCode + strComment);
		}

		return arrResult;
	}

	var objLibSections = {};
	var arrLibOrder = [];
	var objLibModeLabels = {};
	var blnLibLoaded = false;
	var objLibLabelSection = {};
	var objLibAutoLabel = {};		// a @data / @unit section's label -> the section

	// ZX Spectrum Next (zxn): the start stub and the NEX file, after the program. NextZXOS loads
	// the NEX's banks - 8, 9, 10 (the program, pages 16-21) and 5 (the stub at #7E00, its page
	// 11) - and runs the stub with banks 5, 2, 0 in #4000-#FFFF and the ROM in #0000-#3FFF. The
	// stub: the NMI buttons off (NextReg 6 bits 3, 4: Multiface M1, DivMMC DRIVE), DivMMC's
	// automatic paging off (NextReg 10 bit 4 - it pages DivMMC's ROM in at #0000, #0038 ...)
	// (its memory is already out - the port untouched: NextZXOS's state is in it), 28MHz, IM 1; the slots: pages 16-21 at #0000-#BFFF and
	// bank 5 (pages 10, 11: the screen) at #C000-#FFFF - slot 3 (#6000-#7FFF, where the stub
	// runs) last, from its copy at #FE00 (page 11 in slot 7 too). Then ntc_start. NextRegs
	// through ports #243B / #253B: no Z80N opcodes
	function zxnBoot(arrAsm_a, strIndent_a, arrPageBanks_a)
	{
		var arrBanks = [5, 0, 1, 2].concat(arrPageBanks_a || []);		// (20261116-7: the program in the Next's banks 0, 1, 2 - it was 8, 9, 10)
		var arrNexOrder = [5, 2, 0, 1, 3, 4];
		var intB = 0;
		var blnBig = false;
		var strName = String(objOptions.name || objOptions.amsdos || 'NTC').toUpperCase().replace(/[^A-Z0-9]/g, '').substr(0, 8) || 'NTC';
		var arrL = [
			'',
			'; ============================================================',
			'; ZX Spectrum Next: the start stub (bank 5, page 11 at #7E00) and the NEX file',
			'; ============================================================',
			'IF NTC_PLATRSV == 0\t\t; (with the platform\'s #BA00-#FFFF Reserved in the map, the build goes round it)',
			'ASSERT ntc_free <= #BA00, "the program and its arrays must end below #BA00 (the FileSystem class\'s DOS area is #BA00-#BDFF, the stack #BE00-#BFFF, the screen #C000-#FFFF)"',
			'ENDIF',
			'MMU 3, 11\t\t\t; page 11 (bank 5\'s second half) at #6000 to assemble the stub',
			'org #7E00',
			'zxn_boot:',
			'di',
			'ld bc, #243B\t\t; NextReg select (#253B: its value)',
			'ld a, 6\t\t\t; Peripheral 2: the NMI buttons off (bit 3 Multiface M1, bit 4 DivMMC DRIVE)',
			'out (c), a',
			'inc b',
			'in a, (c)',
			'and %11100111',
			'out (c), a',
			'dec b',
			'; DivMMC: its automatic paging and its entry points stay exactly as NextZXOS left them',
			'; (NextRegs #B8-#BB untouched). Until 20261110-2 the stub cut them to "rst 8 with ROM 3"',
			'; (#B8 = 2, #B9 = 0, #BB = 0): every emulator ran that; four games crashed on a real Next',
			'; at their first esxDOS call, and #BB = 0 also cleared bit 6, the 0x1FF8-0x1FFF exit the DOS',
			'; leaves its memory by - the emulators do not model those registers (ZEsarUX ignores them),',
			'; so nothing here can prove it; the DOS\'s own setting is the one every working NEX runs',
			'; with. NextZXOS\'s setting traps rst 8',
			'; (and #0038, #3Dxx, the tape entries) only with ROM 3 paged, which a program never has',
			'; except round an esxDOS call (the FileSystem class, CyborgOS\'s SD drive: ROM 3 in',
			'; slots 0-1, rst 8, ROM 3 off), so nothing pages DivMMC in by accident',
			'; (no out (#E3): DivMMC\'s memory is already out when a NEX starts - .nexload leaves it so -',
			'; and writing the port selects its RAM bank 0 and drops MAPRAM, which loses NextZXOS\'s esxDOS',
			'; state: its file handles are in DivMMC RAM. With it untouched, RST 8 calls work from the program',
			'; (automap on, the ROM in slots 0-1 for the call: CyborgOS\'s SD drive does that)',
			'ld a, #8E\t\t; the 128K paging: normal mode, ROM 0 (no change to slots 6-7: bit 3 = 0). NextZXOS\'s',
			'out (c), a\t\t; DivMMC entry points (rst 8, #0038, #3Dxx, the tape addresses) trap only with ROM 3',
			'inc b\t\t\t; selected: with ROM 0 none can, whatever a slot holds; an esxDOS call selects ROM 3',
			'xor a\t\t\t; round its rst 8 and puts ROM 0 back (the FileSystem class, CyborgOS\'s SD drive)',
			'out (c), a',
			'dec b',
			'ld a, 7\t\t\t; CPU speed: 28MHz',
			'out (c), a',
			'inc b',
			'ld a, 3',
			'out (c), a',
			'dec b',
			'ld hl, zxn_mmu\t\t; the slots but 3',
			'ld e, 7',
			'zxn_bmmu:',
			'ld a, (hl)',
			'inc hl',
			'out (c), a',
			'inc b',
			'ld a, (hl)',
			'inc hl',
			'out (c), a',
			'dec b',
			'dec e',
			'jr nz, zxn_bmmu',
			'jp zxn_boot2 + #8000\t; on in the copy at #E000-#FFFF (page 11 in slot 7)',
			'zxn_boot2:',
			'ld a, #53\t\t\t; slot 3: page 3',
			'out (c), a',
			'inc b',
			'ld a, 3',
			'out (c), a',
			'ld hl, #C9FB\t\t; #0038: ei, ret until ntc_plat_irqon puts its jump there',
			'ld (#0038), hl',
			'im 1',
			'jp ntc_start',
			'zxn_mmu:\tdb #50, 0, #51, 1, #52, 2, #54, 4, #55, 5, #56, 10, #57, 11',
			'SAVENEX OPEN "' + strName + '.NEX", zxn_boot, #BFFE',
			'SAVENEX CORE 3, 0, 0',
			'SAVENEX CFG 0',
			'SAVENEX BANK 5, 8, 9, 10',
			'SAVENEX CLOSE'
		];

		// Option SaveNex: each page named gets the next 16K of its file (assembled at #0000-#3FFF)
		if (arrSaveNex.length > 0)
		{
			var arrSn = [''];
			arrSaveNex.forEach(function(objS_a)
			{
				arrSn.push('; Option SaveNex: "' + objS_a.file + '" in page' + ((objS_a.pages.length > 1) ? 's ' : ' ') + objS_a.pages.join(', '));
				objS_a.pages.forEach(function(intPg_a, intAt_a)
				{
					var intBk = zxnPageBank(intPg_a);

					if (intBk > 111)
					{
						arrErrors.push({ file: objS_a.src, line: objS_a.line, msg: 'Option SaveNex "' + objS_a.file + '": page ' + intPg_a + ' is Next bank ' + intBk + ', past the Next\'s 2MB (Next banks up to 111)' });
						return;
					}
					if ((arrPageBanks_a || []).indexOf(intBk) >= 0)
					{
						arrErrors.push({ file: objS_a.src, line: objS_a.line, msg: 'Option SaveNex "' + objS_a.file + '": page ' + intPg_a + ' is also an Option Page ... Loaded page' });
						return;
					}
					arrSn.push('MMU 0 1, ' + (intBk * 2));
					arrSn.push('org #0000');
					arrSn.push('INCBIN "' + objS_a.file + '", ' + (intAt_a * 16384) + ', 16384');
					arrBanks.push(intBk);
					blnBig = blnBig || (intBk > 47);
				});
			});
			arrL.splice.apply(arrL, [arrL.indexOf('MMU 3, 11\t\t\t; page 11 (bank 5\'s second half) at #6000 to assemble the stub'), 0].concat(arrSn));
		}
		(arrPageBanks_a || []).forEach(function(int_a)
		{
			blnBig = blnBig || (int_a > 47);
		});
		for (intB = 6; intB < 112; intB++) { arrNexOrder.push(intB); }
		arrBanks.sort(function(a_a, b_a) { return arrNexOrder.indexOf(a_a) - arrNexOrder.indexOf(b_a); });
		arrL = arrL.map(function(str_a)
		{
			if (str_a === 'SAVENEX BANK 5, 8, 9, 10') { return 'SAVENEX BANK ' + arrBanks.join(', '); }
			// the loader's stack: #BFFE is the Next's bank 2's top - with a page of the program's in
			// bank 2 (page 2) its pushes would write over the page's last bytes: below the stub then
			// (bank 5's #7Dxx: #FDxx as the program runs - kept clear, the platform's ;@reserved)
			// (20261116-7: bank 2 is the program's own #8000-#BFFF now and #BFFE is in its stack area: the loader's stack stays there)
			if (str_a === 'SAVENEX CFG 0') { return blnBig ? 'SAVENEX CFG 0, 0, 0, 1\t\t; banks past 47: a 2MB Next' : str_a; }
			return str_a;
		});
		arrL.forEach(function(str_a)
		{
			arrAsm_a.push(((str_a === '') || /^[;A-Za-z_]\w*:|^;/.test(str_a) || /^zxn_\w+:/.test(str_a)) ? str_a : (strIndent_a + str_a));
		});
	}

	// the platform file's ;@key value lines: what the compiler needs to know
	// about the target (org, text form, screen set up, interrupt handler ...)
	function platformText()
	{
		var strPlatform = objOptions.platformtext;

		if ((strPlatform === null) && (typeof NTC_PLATFORMS !== 'undefined'))
		{
			strPlatform = NTC_PLATFORMS[objOptions.platform];
		}
		return strPlatform;
	}

	// platIs: the platform is this one, or built on it (;@base: cpccard and cpc9990 are cpc)
	function platIs(strName_a)
	{
		return (objOptions.platform === strName_a) || (String(objPlat.base || '') === strName_a);
	}

	// cpmLike: the platform is CP/M underneath (cpm, or cyborgos - a slot is CP/M 2.2 - and what
	// is built on cyborgos: cyborgoshh, the Headless Horseman)
	function cpmLike()
	{
		return (objOptions.platform === 'cpm') || platIs('cyborgos');
	}

	function readPlatform()
	{
		var arrMatch = null;
		var strPlatform = platformText();

		objPlat = { name: objOptions.platform, org: '#4000', text: 'glyph', scrinit: 1, irq: 0, stack: '', cols: 40, rows: 25 };
		if ((strPlatform === null) || (strPlatform === undefined))
		{
			return;
		}
		String(strPlatform).split(/\r?\n/).forEach(function(strLine_a)
		{
			if ((arrMatch = strLine_a.match(/^;@(\w+)\s+(.*?)\s*$/)))
			{
				objPlat[arrMatch[1].toLowerCase()] = /^\d+$/.test(arrMatch[2]) ? parseInt(arrMatch[2], 10) : arrMatch[2];
			}
		});
	}

	// Option Terminal VT52 | ANSI | None (read before parsing: the platform classes
	// depend on it through #If NTC_TERM_POS)
	// Option Reserve start, size [, start, size] ...: memory the program must not reach
	// into (a screen, a load buffer, firmware RAM). Checked when assembling (ASSERT)
	function readReserve(objRec_a)
	{
		var arrParts = String(objRec_a.value).split(',').map(trim);
		var intI = 0;
		var intStart = 0;
		var intSize = 0;

		if ((arrParts.length < 2) || ((arrParts.length % 2) !== 0))
		{
			arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Reserve needs pairs: start, size [, start, size] ...' });
			return;
		}
		for (intI = 0; intI < arrParts.length; intI += 2)
		{
			intStart = parseNumber(arrParts[intI]);
			intSize = parseNumber(arrParts[intI + 1]);
			if (isNaN(intStart) || isNaN(intSize) || (intStart < 0) || (intStart > 65535) || (intSize < 1) || (intStart + intSize > 65536))
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Reserve: bad range ' + arrParts[intI] + ', ' + arrParts[intI + 1] + ' (numbers: start 0-&HFFFF, size 1 or more, not past &HFFFF)' });
				continue;
			}
			if ((platIs('cpc') || (objOptions.platform === 'cpcmin')) && (intStart < 0xC100) && (intStart + intSize > 0xC000))
			{
				arrWarnings.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Reserve covers #C000: the cpc platform puts its font copy code at #C000 for a moment when the screen is first used - load into that area only after the first Print / Cls / Mode' });
			}
			arrReserve.push({ start: intStart, size: intSize, file: objRec_a.file, line: objRec_a.line });
		}
	}

	// applyPlatformReserved - the platform's own fixed areas (;@reserved start,size start,size ...
	// in its asm: cpcmin's firmware RAM #A600-#BFFF, the cpc screen at #C000, zxn's DOS area and
	// stack #BA00-#BFFF) are default Reserved ranges: the build goes round them like the program's
	// own. A program's Option Memory Available range opens the part of one it covers (frees the
	// screen, say). Option HighCode frees #C000-#FFFF itself (its screen moves to #4000)
	function applyPlatformReserved()
	{
		var arrPairs = String(objPlat.reserved || '').replace(/;.*$/, '').split(/\s+/).filter(function(str_a) { return str_a.length > 0; });

		// the Next (20261116-6): #C000-#FFFF is main memory like the rest (the Next's bank 5, in view
		// all the time) - the program fills it but for what is really there:
		//   the FileSystem class: all of it (the DOS switches its own bank in there during a file call)
		//   the Graphics class:   #C000-#DFFF (the Layer 2 page being drawn on is switched in there)
		//   text:                 #E000-#F3FF (the text and its font) - added when the program has text
		//   FileSystem or Loader: #BA00-#BDFF too (their DOS area, under the stack) - 20261118-1: a program with
		//                         neither has it for itself
		//   always:               #BE00-#BFFF (the stack) and #FD00-#FFFF (the start-up stub and the loader's stack): the platform's ;@reserved
		if (objOptions.platform === 'zxn')
		{
			if (blnZxnDos) { arrPairs.push('#BA00,#0400'); }	// the FileSystem / Loader classes' DOS area (trampoline, stack, name, buffers): only with one of them
			if (blnZxnFs) { arrPairs.push('#C000,#3D00'); }
			else if (blnZxnGfx) { arrPairs.push('#C000,#2000'); }
		}

		arrPairs.forEach(function(strPair_a)
		{
			var arrP = strPair_a.split(',');
			var intS = parseNumber(arrP[0] || '');
			var intZ = parseNumber(arrP[1] || '');
			var arrKeep = [];

			if (isNaN(intS) || isNaN(intZ) || (intZ <= 0))
			{
				arrErrors.push({ file: '', line: 0, msg: 'platform ' + objOptions.platform + ': bad ;@reserved pair ' + strPair_a + ' (start,size)' });
				return;
			}
			arrKeep.push({ s: intS, e: intS + intZ });
			// take the program's Available ranges (and HighCode's #C000) out of it
			arrAvailable.map(function(objA_a) { return { s: objA_a.start, e: objA_a.start + objA_a.size }; })
				.concat(blnHighCode ? [{ s: 0xC000, e: 0x10000 }] : []).forEach(function(objA_a)
			{
				var arrNext = [];

				arrKeep.forEach(function(objK_a)
				{
					if ((objA_a.e <= objK_a.s) || (objA_a.s >= objK_a.e)) { arrNext.push(objK_a); return; }
					if (objA_a.s > objK_a.s) { arrNext.push({ s: objK_a.s, e: objA_a.s }); }
					if (objA_a.e < objK_a.e) { arrNext.push({ s: objA_a.e, e: objK_a.e }); }
				});
				arrKeep = arrNext;
			});
			arrKeep.forEach(function(objK_a)
			{
				arrReserve.push({ start: objK_a.s, size: objK_a.e - objK_a.s, file: 'platform ' + objOptions.platform, line: 0, skip: false, plat: true });
			});
		});
	}

	// decidePinned - the procedures that must stay out of the Paged ranges (never under a page):
	// a main-RAM procedure called from a page is called bare (dw p_x_c - no stub switches page 0
	// back in), so it must be mapped while the page is in; so must one that runs at any time (an
	// interrupt Tick, a hook, an AddressOf target), and whatever those call in main RAM
	function decidePinned()
	{
		var objCalls = {};
		var arrTodo = [];
		var strFull = '';

		objPinned = {};
		if (arrPaged.length === 0)
		{
			return;
		}
		var objSeen = {};

		function pin(strTo_a)
		{
			var objTo = objEl[strTo_a];

			if (objSeen[strTo_a])
			{
				return;
			}
			if (strTo_a === '')
			{
				// the main thread (it is below the window anyway: first after the pinned parts):
				// what it calls while it keeps a page in the window is pinned through it
				objSeen[strTo_a] = true;
				arrTodo.push(strTo_a);
				return;
			}
			if (!objTo || objClassPages[objTo.module])
			{
				return;
			}
			objSeen[strTo_a] = true;
			objPinned[procBase(objTo)] = true;				// the body label (and its normal mode copy)
			objPinned[procBase(objTo) + '_n'] = true;
			arrTodo.push(strTo_a);
		}
		arrScanProcCalls.forEach(function(objCall_a)
		{
			var objFrom = objEl[objCall_a.from];

			if (!objCalls[objCall_a.from]) { objCalls[objCall_a.from] = []; }
			objCalls[objCall_a.from].push(objCall_a.to);
			if (objCall_a.root || (objFrom && objClassPages[objFrom.module]))
			{
				pin(objCall_a.to);
			}
			// a procedure that puts a page in the window and goes on (Memory.SelectPage / Address:
			// the two that leave it there) keeps running its own thread words with that page in:
			// it must be mapped itself
			if ((objCall_a.to === 'memory.selectpage') || (objCall_a.to === 'memory.address'))
			{
				pin(objCall_a.from);
			}
		});
		while (arrTodo.length > 0)
		{
			strFull = arrTodo.pop();
			(objCalls[strFull] || []).forEach(pin);
		}
	}

	// Option RomEnable All | n [, n] ...: the CPC firmware platform starts these ROMs (RUN"
	// of a binary resets the firmware and drops them - AMSDOS too)
	function readRomEnable(objRec_a)
	{
		var arrParts = String(objRec_a.value).split(',').map(trim);
		var intI = 0;
		var intRom = 0;

		if ((objOptions.platform !== 'cpcfw') && (objOptions.platform !== 'cpcmin'))
		{
			arrWarnings.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option RomEnable is for the CPC firmware platforms (cpcfw, cpcmin) - no effect on ' + objOptions.platform + ((objOptions.platform === 'cpc') ? ' (it uses no ROMs: cpcmin keeps the firmware for discs and ROMs)' : '') });
			return;
		}
		if ((arrParts.length === 1) && (arrParts[0] === 'all'))
		{
			arrRomEnable = ['all'];
			return;
		}
		arrRomEnable = [];
		for (intI = 0; intI < arrParts.length; intI++)
		{
			intRom = parseNumber(arrParts[intI]);
			if (isNaN(intRom) || (intRom < 0) || (intRom > 255))
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option RomEnable: All, or ROM numbers 0-255 (AMSDOS is 7): ' + arrParts[intI] });
				continue;
			}
			arrRomEnable.push(intRom);
		}
	}

	// bytes an array (or descriptor) takes after the program; 0 = it stays in the program
	function bssSize(objItem_a)
	{
		switch (objItem_a.kind)
		{
			case 'arr': return objItem_a.size * 2;
			case 'sarr': return objItem_a.size * (objItem_a.stride || 41);
			case 'desc': return 12;
			case 'dyn': return objItem_a.size;
			case 'barr': return objItem_a.size;
			case 'larr': return objItem_a.size * 4;
		}
		return 0;
	}

	// Option Memory Small | CPCExpansion [maxpages] - findMemory took the values; this checks them
	// Option Memory Heap Main | Pages (20261116-3): where Alloc / Free get their memory - main memory, or
	// RAM pages. They are the old Option Memory Small / CPCExpansion, which are now only allowed with
	// Option Deprecated (CPCExpansion maxpages has no new spelling: it is deprecated with them).
	function readMemory(objRec_a)
	{
		var arrMatch = String(objRec_a.value).match(/^(small|cpcexpansion|heap\s+main|heap\s+pages)\b[ \t,]*(.*)$/i);
		var blnCpc = platIs('cpc') || (objOptions.platform === 'cpcmin') || (objOptions.platform === 'cpcfw') || (objOptions.platform === 'zxn') || (objOptions.platform === 'zxndotl') || (objOptions.platform === 'msxdos') || (objOptions.platform === 'cyborgos') || (objOptions.platform === 'ep128') || (objOptions.platform === 'zeal') || (objOptions.platform === 'zealos');		// (20261125-1: ep128 - the Enterprise's segments; 20261208-1: zeal - the Zeal's MMU pages)
		var intMax = 0;
		var strWord = '';

		if (!arrMatch)
		{
			arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Memory Heap Main | Pages: ' + objRec_a.value });
			return;
		}
		strWord = arrMatch[1].toLowerCase().replace(/\s+/g, ' ');
		if (((strWord === 'small') || (strWord === 'cpcexpansion')) && !blnDeprecated)
		{
			arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: (strWord === 'small') ? 'Option Memory Small is now Option Memory Heap Main (or add Option Deprecated to allow the old word)' : 'Option Memory CPCExpansion is deprecated: Option Memory Heap Pages (the maxpages form only with Option Deprecated)' });
			return;
		}
		if (((strWord === 'cpcexpansion') || (strWord === 'heap pages')) && !blnCpc)
		{
			arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: ((strWord === 'heap pages') ? 'Option Memory Heap Pages' : 'Option Memory CPCExpansion') + ' is for the CPC platforms (cpc, cpcmin, cpcfw), not ' + objOptions.platform });
		}
		if (trim(arrMatch[2]).length > 0)
		{
			intMax = parseNumber(trim(arrMatch[2]));
			if (((strWord !== 'cpcexpansion') && (strWord !== 'heap pages')) || isNaN(intMax) || (intMax < 1) || (intMax > 257))
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Memory Heap Pages [most]: the most pages the Memory class keeps tables for, 1 - 257: ' + objRec_a.value });
			}
		}
	}

	function hex4(int_a)
	{
		return '#' + ('0000' + int_a.toString(16).toUpperCase()).slice(-4);
	}

	function findTerminal(arrFiles_a)
	{
		var strResult = 'none';

		arrFiles_a.forEach(function(objFile_a)
		{
			var arrMatch = String(objFile_a.text).match(/^[ \t]*option[ \t]+terminal[ \t]+(none|vt52|ansi|adm-?3a|televideo)\b/im);

			if (arrMatch)
			{
				strResult = arrMatch[1].toLowerCase().replace('-', '');
			}
		});
		return strResult;
	}

	// Option Terminal given at all (None counts): a platform with a default terminal keeps out
	function findTerminalGiven(arrFiles_a)
	{
		return arrFiles_a.some(function(objFile_a) { return /^[ \t]*option[ \t]+terminal[ \t]+(none|vt52|ansi|adm-?3a|televideo)\b/im.test(String(objFile_a.text)); });
	}

	// Option Org address: where the program is built to run (read before the platform's org is
	// taken: Bare Metal, a ROM, a program for a fixed address)
	function findOrg(arrFiles_a)
	{
		var strResult = null;

		arrFiles_a.forEach(function(objFile_a)
		{
			var arrMatch = String(objFile_a.text).match(/^[ \t]*option[ \t]+org[ \t]+(\S+)/im);

			if (arrMatch)
			{
				strResult = arrMatch[1];
			}
		});
		return strResult;
	}

	// Option Memory: the Memory class's scheme (decided before parsing: it sets
	// NTC_MEM_SMALL / NTC_MEM_CPCEXPANSION). Default: the CPC expansion RAM on the
	// CPC platforms, Small (main RAM only) elsewhere
	function findMemory(arrFiles_a, blnActive_a)
	{
		var objResult = { scheme: (platIs('cpc') || (objOptions.platform === 'cpcmin') || (objOptions.platform === 'cpcfw') || (objOptions.platform === 'zxndotl') || (objOptions.platform === 'zeal') || (objOptions.platform === 'zealos')) ? 'cpcexpansion' : 'small', max: 257 };		// (zxndotl: 64K banks of 8 pages from NextZXOS's allocator; 20261208-2: zeal, zealos - the Zeal's RAM pages)

		// zxn with Option Page: its pages are RAM pages (the Next's banks), so CPCExpansion
		if ((objOptions.platform === 'zxn') && arrFiles_a.some(function(objFile_a) { return /^[ \t]*option[ \t]+(page\b|savenex\b|class[ \t]+default[ \t]*=[ \t]*page\b|memory[ \t]+reserve[ \t]+pages\b)/im.test(String(objFile_a.text)); }))
		{
			objResult.scheme = 'cpcexpansion';
		}

		arrFiles_a.forEach(function(objFile_a)
		{
			var arrMatch = null;

			if (blnActive_a)
			{
				// (the defines are known: an Option Memory in a #If that is off doesn't count)
				activeLines(objFile_a.text).some(function(objLine_a)
				{
					arrMatch = String(objLine_a.text).match(/^[ \t]*option[ \t]+memory[ \t]+(small|cpcexpansion|heap[ \t]+main|heap[ \t]+pages)\b[ \t,]*(&h[0-9a-f]+|#[0-9a-f]+|\d+)?/i);
					return arrMatch !== null;
				});
			}
			else
			{
				arrMatch = String(objFile_a.text).match(/^[ \t]*option[ \t]+memory[ \t]+(small|cpcexpansion|heap[ \t]+main|heap[ \t]+pages)\b[ \t,]*(&h[0-9a-f]+|#[0-9a-f]+|\d+)?/im);
			}
			if (arrMatch)
			{
				objResult.scheme = arrMatch[1].toLowerCase().replace(/\s+/g, ' ');
				objResult.scheme = (objResult.scheme === 'heap main') ? 'small' : ((objResult.scheme === 'heap pages') ? 'cpcexpansion' : objResult.scheme);		// (Option Memory Heap Main | Pages, 20261116-3)
				if (arrMatch[2])
				{
					objResult.max = parseNumber(arrMatch[2]);
				}
			}
		});
		return objResult;
	}

	// the source lines a pre-pass may look at: #If / #ElseIf / #Else / #End If and #Const
	// followed (with the compile's predefined names), comments and strings kept as they are
	function activeLines(strText_a)
	{
		var arrOut = [];
		var arrSkip = [];
		var objDefs = {};
		var strKey = '';

		for (strKey in objDefinesIn)
		{
			if (objDefinesIn.hasOwnProperty(strKey))
			{
				objDefs[strKey] = objDefinesIn[strKey];
			}
		}
		function value(strExpr_a)
		{
			var arrStack = [];
			var arrTokens = [];
			var intA = 0;
			var intB = 0;

			try
			{
				arrTokens = IFtoPF(strExpr_a.replace(/\bthen\b/gi, ''), []).split(' ');
			}
			catch (e)
			{
				return 0;
			}
			arrTokens.forEach(function(strToken_a)
			{
				var strUpper = strToken_a.toUpperCase();

				if (strToken_a.length === 0)
				{
					return;
				}
				if (strUpper === 'NOT')
				{
					arrStack.push(~(arrStack.pop() || 0));
				}
				else if ((strUpper === 'AND') || (strUpper === 'OR') || (strUpper === 'XOR') || (strUpper === '=') || (strUpper === '<>'))
				{
					intB = arrStack.pop() || 0;
					intA = arrStack.pop() || 0;
					arrStack.push((strUpper === 'AND') ? (intA & intB) : ((strUpper === 'OR') ? (intA | intB) : ((strUpper === 'XOR') ? (intA ^ intB) : ((strUpper === '=') ? ((intA === intB) ? -1 : 0) : ((intA !== intB) ? -1 : 0)))));
				}
				else if (/^\d+$/.test(strToken_a))
				{
					arrStack.push(parseInt(strToken_a, 10));
				}
				else
				{
					arrStack.push((strUpper === 'TRUE') ? -1 : ((objDefs[strToken_a.toLowerCase()] !== undefined) ? objDefs[strToken_a.toLowerCase()] : 0));
				}
			});
			return (arrStack.length > 0) ? arrStack[arrStack.length - 1] : 0;
		}
		function skipping()
		{
			return arrSkip.some(function(objTop_a) { return objTop_a.skip; });
		}
		String(strText_a).split(/\r?\n/).forEach(function(strLine_a, intLine_a)
		{
			var strL = strLine_a.replace(/^\s+|\s+$/g, '').toLowerCase().replace(/\s+/g, ' ');
			var arrMatch = null;
			var objTop = null;

			if ((arrMatch = strL.match(/^#(?:const|define) ([a-z_]\w*) ?=? ?(.*)$/)))
			{
				if (!skipping())
				{
					objDefs[arrMatch[1]] = value(arrMatch[2] || '1');
				}
			}
			else if ((arrMatch = strL.match(/^#if (.+?)( then)?$/)))
			{
				objTop = { skip: skipping(), done: skipping() };
				if (!objTop.skip)
				{
					objTop.skip = (value(arrMatch[1]) === 0);
					objTop.done = !objTop.skip;
				}
				arrSkip.push(objTop);
			}
			else if ((arrMatch = strL.match(/^#elseif (.+?)( then)?$/)) && (arrSkip.length > 0))
			{
				objTop = arrSkip.pop();
				if (objTop.done || skipping())
				{
					objTop.skip = true;
				}
				else
				{
					objTop.skip = (value(arrMatch[1]) === 0);
					objTop.done = !objTop.skip;
				}
				arrSkip.push(objTop);
			}
			else if ((strL === '#else') && (arrSkip.length > 0))
			{
				objTop = arrSkip.pop();
				objTop.skip = objTop.done || skipping();
				objTop.done = true;
				arrSkip.push(objTop);
			}
			else if (((strL === '#end if') || (strL === '#endif')) && (arrSkip.length > 0))
			{
				arrSkip.pop();
			}
			else if (!skipping())
			{
				arrOut.push({ text: strLine_a, line: intLine_a + 1 });
			}
		});
		return arrOut;
	}

	// a file's module name (Attribute VB_Name, else the file name), lower case
	function fileModule(objFile_a)
	{
		var arrName = String(objFile_a.text).match(/Attribute\s+VB_Name\s*=\s*"([^"]+)"/i);

		return (arrName ? arrName[1] : String(objFile_a.name).replace(/^.*[\/\\]/, '').replace(/\.\w+$/, '')).toLowerCase();
	}

	// the program's name (up to 8 letters and digits): the name option (the GUI: the project's
	// name; genbuild: the program's), else the AMSDOS name, else the main file's name
	function programName(arrFiles_a)
	{
		var strName = String(objOptions.name || objOptions.amsdos || '');
		var objMain = null;

		if (strName.length === 0)
		{
			objMain = (arrFiles_a || []).filter(function(objFile_a) { return /\.bas$/i.test(String(objFile_a.name)); })[0] || (arrFiles_a || [])[0];
			strName = objMain ? String(objMain.name).replace(/^.*[\/\\]/, '').replace(/\.\w+$/, '') : '';
		}
		strName = strName.toUpperCase().replace(/[^A-Z0-9]/g, '').substr(0, 8);
		return (strName.length > 0) ? strName : 'PROGRAM';
	}

	// Option Page "NAME" = Class, Class ... (any file; the main file by custom), Option Class
	// Overlay ["NAME"] (in a class: that class joins page NAME, by default its own name) and
	// Option Home Class = "NAME" (which copy calls from outside its pages use): the pages,
	// read before parsing because the classes get members that name their page's block
	function scanPages(arrFiles_a)
	{
		var objModules = {};
		var objHome = {};
		var arrHomes = [];
		var strClassDefault = 'main';		// Option Class Default = Main | Page

		// a page: Name (a name for the source and the lists; its file is numbered, PROGRAM.001
		// ...) or "FILE.EXT" (that file; "NAME" in quotes with no extension is a name, as before)
		function pageId(str_a)
		{
			return String(str_a).toLowerCase().replace(/[^a-z0-9_.]/g, '').replace(/\./g, '_');
		}
		function addPage(strName_a, strFile_a, intLine_a, blnQuoted_a)
		{
			var strName = String(strName_a).replace(/^\s+|\s+$/g, '');
			var blnFile = blnQuoted_a && (strName.indexOf('.') > -1);
			var arrParts = strName.toUpperCase().split('.');
			var strFile = blnFile ? (arrParts[0].replace(/[^A-Z0-9]/g, '').substr(0, 8) + '.' + arrParts.slice(1).join('').replace(/[^A-Z0-9]/g, '').substr(0, 3)) : '';
			var strId = '';

			if (blnFile && (strFile.replace(/\..*$/, '').length === 0))
			{
				arrErrors.push({ file: strFile_a, line: intLine_a, msg: 'Option Page: no file name in "' + strName + '"' });
				return null;
			}
			if (!blnFile)
			{
				strName = strName.replace(/[^A-Za-z0-9_]/g, '');
				if (strName.length === 0)
				{
					arrErrors.push({ file: strFile_a, line: intLine_a, msg: 'Option Page: no name' });
					return null;
				}
			}
			strId = pageId(blnFile ? strFile : strName);
			if (objPages[strId] === undefined)
			{
				objPages[strId] = { name: blnFile ? strFile : strName, file: strFile, id: strId, blk: 'ovl_blk_' + strId, classes: [], srcfile: strFile_a, line: intLine_a };
				arrPageOrder.push(strId);
			}
			return objPages[strId];
		}
		function addClass(objPage_a, strModule_a, strFile_a, intLine_a, blnSugar_a)
		{
			if (objPage_a.classes.indexOf(strModule_a) > -1)
			{
				if (!blnSugar_a)
				{
					arrErrors.push({ file: strFile_a, line: intLine_a, msg: 'Option Page "' + objPage_a.name + '": ' + strModule_a + ' is in it twice' });
				}
				return;
			}
			objPage_a.classes.push(strModule_a);
			objClassPages[strModule_a] = (objClassPages[strModule_a] || []).concat([objPage_a.id]);
		}

		arrFiles_a.forEach(function(objFile_a)
		{
			objModules[fileModule(objFile_a)] = objFile_a;
		});
		// Option Page lines first (all files, in order), then Option Class Overlay
		arrFiles_a.forEach(function(objFile_a)
		{
			activeLines(objFile_a.text).forEach(function(objLine_a)
			{
				var strCode = objLine_a.text.replace(/'.*$/, '');
				var arrWin = strCode.match(/^\s*option\s+page\s+(&h[0-9a-f]+|#[0-9a-f]+|\d+)\s*,\s*(&h[0-9a-f]+|#[0-9a-f]+|\d+)\s*,\s*(&h[0-9a-f]+|#[0-9a-f]+|\d+)\s*$/i);

				if (!arrWin && /^\s*option\s+page\s+(?:&h[0-9a-f]+|#[0-9a-f]+|\d)/i.test(strCode))
				{
					// a numeric first token (not a class name): it is the Option Page <startbank>,
					// <addr>, <size> form but malformed - report that, not the name-form message
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page <startbank>, <addr>, <size>: three numbers (e.g. Option Page 0, &H4000, &H4000)' });
					return;
				}

				if (arrWin)
				{
					if (!blnDeprecated)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page <startbank>, <addr>, <size> is deprecated - use Option Memory Paged <addr>, <size> (or add Option Deprecated to allow it)' });
						return;
					}
					// Option Page <startbank>, <addr>, <size>: like Option Reserve, it reserves the
					// window (addr..addr+size) and builds the program round it - the program, its
					// arrays, the page call/return stubs, the library and the variables all stay out
					// of the window - PLUS it marks the region as a page and sets the banking offset.
					// startbank is the 0-based 16K bank paging runs from, counting the window's own
					// 16K (setting #7FC0 / CPC gate #C0) as bank 0: 0 includes that bank as page 0
					// (the 16K usable as a swap page, not a dead hole); >=1 keeps lower banks fixed
					// (1 = the CPC double-buffer). The reserve/build-round happens for every startbank.
					var intWinBank = parseNumber(arrWin[1]);
					var intWinStart = parseNumber(arrWin[2]);
					var intWinSize = parseNumber(arrWin[3]);

					if (isNaN(intWinBank) || isNaN(intWinStart) || isNaN(intWinSize) || (intWinSize <= 0))
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page <startbank>, <addr>, <size>: three numbers (e.g. Option Page 0, &H4000, &H4000)' });
						return;
					}
					if (objPageWindow !== null)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page <startbank>, <addr>, <size> is given twice (the first: ' + objPageWindow.file + ' line ' + objPageWindow.line + ')' });
						return;
					}
					objPageWindow = { startbank: intWinBank, start: intWinStart, size: intWinSize, file: objFile_a.name, line: objLine_a.line };
					// always reserve the window and build the program round it (same as Option
					// Reserve): the stubs, library and variables are kept out of #4000-#7FFF. The
					// startbank chooses the banking offset on top of that (0 makes the window page 0).
					arrReserve.push({ start: intWinStart, size: intWinSize, file: 'Option Page ' + intWinBank, line: objLine_a.line });
					return;
				}

				var arrMatch = strCode.match(/^\s*option\s+page\s+(?:"([^"]*)"|([a-z_]\w*))(\s+loaded\s+(?:&h[0-9a-f]+|#[0-9a-f]+|\d+))?\s*=\s*(.*?)\s*$/i);
				var objPage = null;
				var intLoaded = 0;

				if (arrMatch)
				{
					// Option Page Name Loaded n = ...: the page is built (its addresses resolved) but not
					// loaded by the program - something else put it in RAM page n (zxn: the NEX file's
					// bank for page n, filled when the NEX loads); its block starts out holding n
					if (arrMatch[3] !== undefined)
					{
						intLoaded = parseNumber(arrMatch[3].replace(/^\s*loaded\s+/i, ''));
						if (isNaN(intLoaded) || (intLoaded < 2) || (intLoaded > 256))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page Name Loaded n = ...: n is a RAM page, 2 - 256' });
							intLoaded = 0;
						}
					}
					arrMatch = [arrMatch[0], arrMatch[1], arrMatch[2], arrMatch[4]];
					objPage = addPage((arrMatch[1] !== undefined) ? arrMatch[1] : arrMatch[2], objFile_a.name, objLine_a.line, arrMatch[1] !== undefined);
					if (objPage === null)
					{
						return;
					}
					if (objPage.declared)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page "' + objPage.name + '" is declared twice (the first: ' + objPage.srcfile + ' line ' + objPage.line + ')' });
						return;
					}
					objPage.declared = true;
					objPage.loaded = intLoaded;
					objPage.srcfile = objFile_a.name;
					objPage.line = objLine_a.line;
					arrMatch[3].split(',').forEach(function(strClass_a)
					{
						var strModule = strClass_a.replace(/^\s+|\s+$/g, '').toLowerCase();

						if (strModule.length === 0)
						{
							return;
						}
						if ((objModules[strModule] === undefined) || !/\.cls$/i.test(String(objModules[strModule].name)))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page "' + objPage.name + '": no class ' + strClass_a.replace(/^\s+|\s+$/g, '') + ' in the project' });
							return;
						}
						addClass(objPage, strModule, objFile_a.name, objLine_a.line, false);
					});
				}
				else if (/^\s*option\s+page\b/i.test(strCode))
				{
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Page Name [Loaded n] = Class, Class ... (or Option Page "FILE.EXT" = ... for a file name of your own)' });
				}
				else if (/^\s*option\s+home\b/i.test(strCode))
				{
					// gone (20261116-3): a copied class's home is the first page that lists it
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Home is gone: a copied class\'s home is the first page that lists it (list that page first). Option Class Default = Main | Page says where a class goes when no Option Page names it' });
				}
				else if ((arrMatch = strCode.match(/^\s*option\s+class\s+default\s*=\s*(main|page)\s*$/i)))
				{
					strClassDefault = arrMatch[1].toLowerCase();		// where a class goes when no Option Page names it
				}
				else if (/^\s*option\s+class\s+default\b/i.test(strCode))
				{
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Class Default = Main | Page (where a class goes when no Option Page names it)' });
				}
				else if ((arrMatch = strCode.match(/^\s*option\s+safe\s+areas\s*=\s*(.*?)\s*$/i)))
				{
					// Option Safe Areas = start,size,start,size,...: the always-mapped memory where
					// safe classes go. Deprecated - use Option Memory Safe start, size, ... instead.
					if (!blnDeprecated)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Safe Areas = ... is deprecated - use Option Memory Safe start, size, ... (or add Option Deprecated to allow it)' });
						return;
					}
					var arrNums = arrMatch[1].split(',').map(function(str_a) { return trim(str_a); }).filter(function(str_a) { return str_a.length > 0; });
					var intP = 0;

					if ((arrNums.length === 0) || (arrNums.length % 2 !== 0))
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Safe Areas = start, size, start, size, ... (address and size pairs, e.g. Option Safe Areas = &H1000, &H3000)' });
						return;
					}
					for (intP = 0; intP < arrNums.length; intP += 2)
					{
						var intSStart = parseNumber(arrNums[intP]);
						var intSSize = parseNumber(arrNums[intP + 1]);

						if (isNaN(intSStart) || isNaN(intSSize) || (intSSize <= 0) || (intSStart < 0) || (intSStart + intSSize > 0x10000))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Safe Areas: each pair is an address 0-&HFFFF and a size, within memory - ' + arrNums[intP] + ', ' + arrNums[intP + 1] });
							return;
						}
						arrSafeAreas.push({ start: intSStart, size: intSSize, file: objFile_a.name, line: objLine_a.line });
					}
				}
				else if ((arrMatch = strCode.match(/^\s*option\s+(?:class\s+)?safe\s+(?:"([^"]*)"|([a-z_]\w*))\s*=\s*(.*?)\s*$/i)))
				{
					// Option Class Safe "NAME" = Class, Class ... (20261116-1; Option Safe "NAME" = ... is the
					// old spelling, only with Option Deprecated)
					if (!/^\s*option\s+class\s/i.test(strCode) && !blnDeprecated)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Safe "NAME" = ... is now Option Class Safe "NAME" = Class, Class ... (or add Option Deprecated to allow the old spelling)' });
						return;
					}
					// Option Safe "NAME" = Class, Class ...: those classes' code MUST go in a safe
					// area (the banking / slot-access code). Same shape as Option Page "NAME" = ...
					// (NAME is just a label for messages; the classes are what matters).
					var strSafeName = (arrMatch[1] !== undefined) ? arrMatch[1] : arrMatch[2];

					if (/^areas$/i.test(strSafeName))
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Class Safe "Areas" = ...: Areas is the reserved word for Option Safe Areas = start, size, ... - use another group name' });
						return;
					}
					arrMatch[3].split(',').forEach(function(strClass_a)
					{
						var strModule = strClass_a.replace(/^\s+|\s+$/g, '').toLowerCase();

						if (strModule.length === 0)
						{
							return;
						}
						if ((objModules[strModule] === undefined) || !/\.cls$/i.test(String(objModules[strModule].name)))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Class Safe "' + strSafeName + '": no class ' + strClass_a.replace(/^\s+|\s+$/g, '') + ' in the project' });
							return;
						}
						if (!objSafe[strModule])
						{
							objSafe[strModule] = true;
							arrSafeOrder.push(strModule);
						}
					});
				}
				else if (/^\s*option\s+(?:class\s+)?safe\b/i.test(strCode))
				{
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Class Safe "NAME" = Class, Class ... (classes that must go in the safe memory: Option Memory Safe start, size, ...)' });
				}
				else if ((arrMatch = strCode.match(/^\s*option\s+memory\s+reserve\s+pages\b\s*(.*?)\s*$/i)))
				{
					// Option Memory Reserve Pages n[, n | n To m] ... (20261116-6): pages the program keeps for a
					// reason of its own - never handed out by the Memory class, never filled by Option
					// SaveNex or Option Page ... Loaded n. Any platform with pages.
					if (trim(arrMatch[1]).length === 0)
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Reserve Pages n[, n | n To m] ...: name the pages' });
					}
					arrMatch[1].split(',').forEach(function(strItem_a)
					{
						var arrR = trim(strItem_a).match(/^(\S+)(?:\s+to\s+(\S+))?$/i);
						var intA = arrR ? parseNumber(arrR[1]) : NaN;
						var intB = (arrR && arrR[2]) ? parseNumber(arrR[2]) : intA;
						var intP2 = 0;

						if (trim(strItem_a).length === 0) { return; }
						if (isNaN(intA) || isNaN(intB) || (intA < 0) || (intB > 256) || (intB < intA))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Reserve Pages n[, n | n To m] ...: a page is 0 - 256: ' + trim(strItem_a) });
							return;
						}
						for (intP2 = intA; intP2 <= intB; intP2++) { if (arrReservePages.indexOf(intP2) < 0) { arrReservePages.push(intP2); } }
					});
				}
				else if ((arrMatch = strCode.match(/^\s*option\s+memory\s+(available|reserved|paged|safe)(?:\s+(zerofill|skip))?\s+(.*?)\s*$/i)))
				{
					// Option Memory <kind> start, size, start, size, ...: the memory map (docs/memory-map.md).
					// One kind per line, as many lines as you like. The build fills from the org upward
					// and goes round Reserved only:
					//   Reserved - a gap the build goes round: in the file, zeros. (ZeroFill | Skip are gone,
					//     20261116-1: skip is never set now; its packing code in holeLayout is dead and goes
					//     with the layout rework.)
					//   Paged addr, size [, startbank] - where pages swap in. Code may sit under it (it is
					//     page 0); data, the stack, the stubs and the library never do. startbank (default
					//     1) is the bank paging runs from, counting the window's own 16K as bank 0.
					//   Safe - always-mapped memory: the safe classes' procedures go there first (all the
					//     ranges, first fit), ordinary code fills what they leave.
					//   Available - documentation (everything not Reserved is available); it also opens a
					//     platform's default Reserved range it covers (the cpc screen at #C000).
					// (The scheme form - Option Memory Small | CPCExpansion n - is a different word, read
					// by findMemory, so it does not reach here.)
					var strKind = arrMatch[1].toLowerCase();
					var strFill = String(arrMatch[2] || '').toLowerCase();
					var arrNums = arrMatch[3].split(',').map(function(str_a) { return trim(str_a); }).filter(function(str_a) { return str_a.length > 0; });
					var intP = 0;
					var blnPagedBank = (strKind === 'paged');
					var strPagedBank = '';

					// Option Memory Paged startbank, addr, size (20261116-3): the start bank first and
					// always there - the old Option Page startbank, addr, size, moved here unchanged
					if (strKind === 'paged')
					{
						if (arrNums.length !== 3)
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Paged startbank, addr, size (the page paging starts from, then the window - e.g. Option Memory Paged 1, &H4000, &H4000)' });
							return;
						}
						strPagedBank = arrNums[0];
						arrNums = [arrNums[1], arrNums[2]];
					}

					if (strFill !== '')
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory ' + arrMatch[1] + ' start, size, ...: there is no ' + arrMatch[2] + ' (a Reserved range is a gap of zeros in the file; ZeroFill and Skip are gone)' });
						return;
					}
					if ((strFill !== '') && (strKind !== 'reserved'))
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory ' + arrMatch[1] + ': ZeroFill / Skip is for Reserved only (Option Memory Reserved ' + arrMatch[2] + ' start, size)' });
						return;
					}
					if ((arrNums.length === 0) || ((arrNums.length % 2 !== 0) && !blnPagedBank))
					{
						arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory ' + arrMatch[1] + ' start, size, start, size, ... (address and size pairs, e.g. Option Memory ' + arrMatch[1] + ' &H1000, &H3000)' + ((strKind === 'paged') ? ' - or Option Memory Paged addr, size, startbank' : '') });
						return;
					}
					for (intP = 0; intP + 1 < arrNums.length; intP += 2)
					{
						var intMS = parseNumber(arrNums[intP]);
						var intMZ = parseNumber(arrNums[intP + 1]);

						if (isNaN(intMS) || isNaN(intMZ) || (intMZ <= 0) || (intMS < 0) || (intMS + intMZ > 0x10000))
						{
							arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory ' + arrMatch[1] + ': each pair is an address 0-&HFFFF and a size, within memory - ' + arrNums[intP] + ', ' + arrNums[intP + 1] });
							return;
						}
						if (strKind === 'safe')
						{
							arrSafeAreas.push({ start: intMS, size: intMZ, file: objFile_a.name, line: objLine_a.line });
						}
						else if (strKind === 'reserved')
						{
							arrReserve.push({ start: intMS, size: intMZ, file: objFile_a.name, line: objLine_a.line, skip: (strFill === 'skip') });
						}
						else if (strKind === 'paged')
						{
							var intBank = 1;

							if (blnPagedBank)
							{
								intBank = parseNumber(strPagedBank);
								if (isNaN(intBank) || (intBank < 0) || (intBank > 255))
								{
									arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Paged startbank, addr, size: startbank is the page paging runs from, 0-255 (0 = the window\'s own 16K is page 0; 1 = it stays fixed, the CPC double buffer; on the Next 11 or more = the Next bank the pages start at) - ' + arrNums[2] });
									return;
								}
							}
							if ((String(objOptions.platform).toLowerCase() === 'zxn') && (intBank >= 2))
							{
								arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Paged startbank, addr, size: on the Next the start bank is 0 or 1 - there is nothing to move: NTC page n is the Next\'s 16K bank n (20261116-6) - ' + strPagedBank });
								return;
							}
							arrPaged.push({ start: intMS, size: intMZ, file: objFile_a.name, line: objLine_a.line });
							if (objPageWindow === null)
							{
								objPageWindow = { startbank: intBank, start: intMS, size: intMZ, file: objFile_a.name, line: objLine_a.line };
							}
						}
						else
						{
							arrAvailable.push({ start: intMS, size: intMZ, file: objFile_a.name, line: objLine_a.line });
						}
					}
				}
				else if (/^\s*option\s+memory\s+(?!small\b|cpcexpansion\b|heap\b)/i.test(strCode))
				{
					arrErrors.push({ file: objFile_a.name, line: objLine_a.line, msg: 'Option Memory Available | Reserved | Paged | Safe  start, size, start, size, ...  (Paged addr, size [, startbank]; or Option Memory Heap Main | Pages for the heap scheme)' });
				}
			});
		});
		arrFiles_a.forEach(function(objFile_a)
		{
			var strModule = fileModule(objFile_a);

			if (!/\.cls$/i.test(String(objFile_a.name)))
			{
				return;
			}
			activeLines(objFile_a.text).forEach(function(objLine_a)
			{
				var arrMatch = objLine_a.text.replace(/'.*$/, '').match(/^\s*option\s+class\s+overlay\s*(?:"([^"]*)"|([a-z_]\w*))?\s*$/i);
				var objPage = null;

				if (arrMatch)
				{
					objPage = addPage((arrMatch[1] !== undefined) ? arrMatch[1] : (arrMatch[2] || strModule), objFile_a.name, objLine_a.line, arrMatch[1] !== undefined);
					if (objPage !== null)
					{
						addClass(objPage, strModule, objFile_a.name, objLine_a.line, true);
					}
				}
			});
		});
		// Option Class Default = Page (20261116-3): a class of the project that no Option Page names,
		// that is not safe and not an interrupt class, gets a page of its own, named after it (on
		// the Next: Loaded in the lowest page not taken). Main (or no line): it stays in main memory.
		if (strClassDefault === 'page')
		{
			arrFiles_a.forEach(function(objFile_a)
			{
				var strModule = fileModule(objFile_a);
				var objAuto = null;
				var intN = 2;

				if (!/\.cls$/i.test(String(objFile_a.name)) || objFile_a.platform || (objClassPages[strModule] !== undefined) || objSafe[strModule]
					|| /^[ \t]*option[ \t]+class[ \t]+interrupt\b/im.test(String(objFile_a.text)))
				{
					return;
				}
				objAuto = addPage(strModule, objFile_a.name, 0, false);
				if (objAuto === null)
				{
					return;
				}
				objAuto.declared = true;
				if (String(objOptions.platform).toLowerCase() === 'zxn')
				{
					while (arrPageOrder.some(function(strId_a) { return objPages[strId_a].loaded === intN; }) || (arrReservePages.indexOf(intN) >= 0) || (intN <= 2) || (intN === 5) || (intN === 7) || ((intN >= 12) && (intN <= 21)))
					{
						intN++;		// (a free page: not the program's own, the DOS's or Layer 2's - whether or not this program uses those)
					}
					objAuto.loaded = intN;
				}
				addClass(objAuto, strModule, objFile_a.name, 0, true);
			});
		}
		arrPageOrder.forEach(function(strId_a)
		{
			if (objPages[strId_a].classes.length === 0)
			{
				arrErrors.push({ file: objPages[strId_a].srcfile, line: objPages[strId_a].line, msg: 'Option Page "' + objPages[strId_a].name + '": no classes in it' });
			}
		});
		arrHomes.forEach(function(objHome_a)
		{
			var arrIn = objClassPages[objHome_a.module];

			if (arrIn === undefined)
			{
				arrErrors.push({ file: objHome_a.file, line: objHome_a.line, msg: 'Option Home: ' + objHome_a.module + ' is in no Option Page' });
			}
			else if (arrIn.indexOf(objHome_a.page) < 0)
			{
				arrErrors.push({ file: objHome_a.file, line: objHome_a.line, msg: 'Option Home: ' + objHome_a.module + ' is not in page ' + objHome_a.page.toUpperCase().replace(/_/g, '.') });
			}
			else
			{
				objClassPages[objHome_a.module] = [objHome_a.page].concat(arrIn.filter(function(str_a) { return str_a !== objHome_a.page; }));
			}
		});
		// the files: a page named NAME.EXT is that file; the others are numbered in order,
		// PROGRAM.001 to PROGRAM.999 (PROGRAM: the program's name), so two programs on one
		// disc never write the same page file
		(function()
		{
			var intNum = 0;
			var strProg = programName(arrFiles_a);
			var objTaken = {};

			arrPageOrder.forEach(function(strId_a)
			{
				var objPage = objPages[strId_a];

				if (objPage.file.length === 0)
				{
					intNum++;
					objPage.file = strProg + '.' + ('00' + intNum).substr(-3);
				}
				if (objTaken[objPage.file] !== undefined)
				{
					arrErrors.push({ file: objPage.srcfile, line: objPage.line, msg: 'Option Page "' + objPage.name + '": its file ' + objPage.file + ' is also page ' + objTaken[objPage.file] + '\'s' });
				}
				objTaken[objPage.file] = objPage.name;
			});
			if (intNum > 999)
			{
				arrErrors.push({ file: objPages[arrPageOrder[0]].srcfile, line: objPages[arrPageOrder[0]].line, msg: 'more than 999 numbered pages' });
			}
		})();
		if ((arrPageOrder.length > 0) && (objOptions.platform === 'zxn'))
		{
			// the Next (first cut): no files yet - every page is Loaded n, in the NEX file's
			// bank for RAM page n (Option Memory CPCExpansion's numbering: zxnPageBank - Next bank 20 + n)
			arrPageOrder.forEach(function(strId_a)
			{
				var objPage = objPages[strId_a];

				if (!objPage.loaded)
				{
					arrErrors.push({ file: objPage.srcfile, line: objPage.line, msg: 'Option Page "' + objPage.name + '": on zxn a page is Option Page Name Loaded n = ... (in the NEX file, RAM page n: the Next has no page files yet)' });
				}
				else if (zxnPageBank(objPage.loaded) > 111)
				{
					arrErrors.push({ file: objPage.srcfile, line: objPage.line, msg: 'Option Page "' + objPage.name + '": page ' + objPage.loaded + ' is Next bank ' + zxnPageBank(objPage.loaded) + ', past the Next\'s 2MB (a page is the Next\'s 16K bank of the same number: up to 111; up to 47 on a 1MB Next)' });
				}
				arrPageOrder.forEach(function(strOther_a)
				{
					if ((strOther_a < strId_a) && (objPages[strOther_a].loaded === objPage.loaded) && objPage.loaded)
					{
						arrErrors.push({ file: objPage.srcfile, line: objPage.line, msg: 'Option Page "' + objPage.name + '": page ' + objPage.loaded + ' is also "' + objPages[strOther_a].name + '"\'s' });
					}
				});
			});
			if (objMemory.scheme !== 'cpcexpansion')
			{
				arrErrors.push({ file: objPages[arrPageOrder[0]].srcfile, line: objPages[arrPageOrder[0]].line, msg: 'Option Page on zxn needs Option Memory CPCExpansion (the RAM pages the pages are switched in from)' });
			}
		}
		else if ((arrPageOrder.length > 0) && arrPageOrder.some(function(strId_a) { return objPages[strId_a].loaded; }))
		{
			// Option Page "FILE.EXT" Loaded n where pages are files (the CPC with banked RAM, and the
			// other platforms with the same scheme): the file goes into RAM page n, its own - never a
			// free page, and never handed out (ntc_pgfix, ntc_pgloaded)
			if (objMemory.scheme !== 'cpcexpansion')
			{
				arrErrors.push({ file: objPages[arrPageOrder[0]].srcfile, line: objPages[arrPageOrder[0]].line, msg: 'Option Page ... Loaded n needs banked pages (Option Memory Heap Pages): with Option Memory Heap Main a page is loaded into the window in place' });
			}
			arrPageOrder.forEach(function(strId_a)
			{
				arrPageOrder.forEach(function(strOther_a)
				{
					if ((strOther_a < strId_a) && objPages[strId_a].loaded && (objPages[strOther_a].loaded === objPages[strId_a].loaded))
					{
						arrErrors.push({ file: objPages[strId_a].srcfile, line: objPages[strId_a].line, msg: 'Option Page "' + objPages[strId_a].name + '": page ' + objPages[strId_a].loaded + ' is also "' + objPages[strOther_a].name + '"\'s' });
					}
				});
			});
		}
		if ((arrPageOrder.length > 0) && !overlayPlatform() && (objOptions.platform !== 'zxn'))
		{
			arrErrors.push({ file: objPages[arrPageOrder[0]].srcfile, line: objPages[arrPageOrder[0]].line, msg: 'Option Page / Option Class Overlay needs a platform that can load files: cpcfw, cpcmin, cpm or zealos (not ' + objOptions.platform + ')' });
			objPages = {};
			arrPageOrder = [];
			objClassPages = {};
			return;
		}
		// the classes: overlay kind, their buffers
		arrPageOrder.forEach(function(strId_a)
		{
			objPages[strId_a].classes.forEach(function(strModule_a)
			{
				var objHomePage = null;

				if (objClassKind[strModule_a] !== undefined)
				{
					return;
				}
				objHomePage = objPages[objClassPages[strModule_a][0]];
				objClassKind[strModule_a] = { kind: 'overlay', pages: objClassPages[strModule_a], home: objHomePage.id, file: objHomePage.file, blk: objHomePage.blk, id: objHomePage.id };
				arrOvlOrder.push(strModule_a);
				objOvlAsm[strModule_a] = [];
				objOvlVars[strModule_a] = [];
			});
		});
		// Option Safe: a safe class must stay resident in a safe area, so it cannot also be a page
		// (an overlay). And safe classes need somewhere to go - Option Safe Areas must be given.
		arrSafeOrder.forEach(function(strModule_a)
		{
			if (objClassKind[strModule_a] && (objClassKind[strModule_a].kind === 'overlay'))
			{
				arrErrors.push({ file: objClassKind[strModule_a].file, line: objClassKind[strModule_a].line || 0, msg: 'Option Class Safe "' + strModule_a + '": a safe class must stay in safe memory, so it cannot also be in an Option Page / Option Class Overlay.' });
			}
		});
		if ((arrSafeOrder.length > 0) && (arrSafeAreas.length === 0))
		{
			arrErrors.push({ file: objModules[arrSafeOrder[0]] ? objModules[arrSafeOrder[0]].name : '', line: 0, msg: 'Option Class Safe "' + arrSafeOrder[0] + '": safe classes need safe memory - give it with Option Memory Safe start, size, ...' });
		}
	}

	// Option Class Overlay: the class gets Load / Unload / Loaded / Page members (asm
	// keywords, so they stay in main memory: they work when the class isn't loaded)
	function addOverlayMembers(arrFiles_a)
	{
		return arrFiles_a.map(function(objFile_a)
		{
			var strText = String(objFile_a.text);
			var strModule = fileModule(objFile_a);
			var strBlk = '';

			if (!/\.cls$/i.test(String(objFile_a.name)) || (objClassKind[strModule] === undefined) || (objClassKind[strModule].kind !== 'overlay'))
			{
				return objFile_a;		// not a class in a page
			}
			strBlk = objClassKind[strModule].blk;		// its (home) page's block
			strText += '\n' + [
				'\' ---- overlay class members (added by the compiler)',
				'Public Function Load() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld (ovl_kres), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tjp ntc_ovl_kload', '#endasm', 'End Function',
				'Public Function Unload() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld (ovl_kres), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tjp ntc_ovl_kunload', '#endasm', 'End Function',
				'Public Function Loaded() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld (ovl_kres), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tjp ntc_ovl_kloaded', '#endasm', 'End Function',
				'Public Function Page() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld (ovl_kres), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tjp ntc_ovl_kpage', '#endasm', 'End Function',
				'Public Function LocalStart() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld de, ' + strBlk.replace('ovl_blk_', 'ovl_') + '_end + ' + strBlk.replace('ovl_blk_', 'ovl_') + '_vsize', '\t\t\tld (hl), e', '\t\t\tinc hl', '\t\t\tld (hl), d', '#endasm', 'End Function',
				'Public Function LocalSize() As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld de, (#8000 - (' + strBlk.replace('ovl_blk_', 'ovl_') + '_end + ' + strBlk.replace('ovl_blk_', 'ovl_') + '_vsize)) & #FFFE', '\t\t\tld (hl), e', '\t\t\tinc hl', '\t\t\tld (hl), d', '#endasm', 'End Function',
				'Public Function LocalAlloc(ByVal size As Integer) As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld e, (hl)', '\t\t\tinc hl', '\t\t\tld d, (hl)', '\t\t\tld (mem_a1), de', '\t\t\tpop hl', '\t\t\tld (mem_res), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tld (ovl_lblk), hl', '\t\t\tld hl, ntc_ovl_lalloc', '\t\t\tjp mem_go', '#endasm', 'End Function',
				'Public Function LocalFree(ByVal addr As Integer) As Integer', '#asm', '\t\t\tpop hl', '\t\t\tld e, (hl)', '\t\t\tinc hl', '\t\t\tld d, (hl)', '\t\t\tld (mem_a1), de', '\t\t\tpop hl', '\t\t\tld (mem_res), hl', '\t\t\tld hl, ' + strBlk, '\t\t\tld (ovl_lblk), hl', '\t\t\tld hl, ntc_ovl_lfree', '\t\t\tjp mem_go', '#endasm', 'End Function'
			].join('\n') + '\n';
			return { name: objFile_a.name, text: strText, platform: objFile_a.platform, lines: objFile_a.lines, orig: objFile_a.orig };
		});
	}

	// overlay classes need files: AMSDOS (cpcfw, cpcmin: in RAM pages with Option Memory
	// CPCExpansion, else one overlay area at #4000) or CP/M (the overlay area)
	// a page's file as its plain bytes (no AMSDOS header): CP/M, Zeal 8-bit OS
	function plainPageFiles()
	{
		return cpmLike() || (objOptions.platform === 'zealos');
	}

	function overlayPlatform()
	{
		return (objOptions.platform === 'cpcfw') || (objOptions.platform === 'cpcmin') || cpmLike() || (objOptions.platform === 'zealos');		// (20261208-2: zealos - Zeal 8-bit OS's files)
	}

	// Option Class Overlay ["FILE"] | Interrupt rate | Interrupt Frame - checked here
	function readClassOption(objRec_a)
	{
		var strValue = String(objRec_a.value).replace(/'.*$/, '');
		var arrMatch = null;
		var strFile = '';
		var intRate = 0;

		if (/^\s*(safe|default)\b/i.test(strValue))
		{
			return;		// Option Class Safe "NAME" = Class, ... / Option Class Default = Main | Page: read by the pre-pass (scanPages), any file
		}
		if (!objRec_a.inclass)
		{
			arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class goes in a class (.cls) file' });
			return;
		}
		if ((arrMatch = strValue.match(/^\s*resident\s*$/i)))
		{
			if (!blnDeprecated)
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Resident is deprecated (a class is resident without it: leave the line out), or add Option Deprecated to allow it' });
			}
			return;
		}
		if ((arrMatch = strValue.match(/^\s*overlay\s*(?:"([^"]*)"|[a-z_]\w*)?\s*$/i)))
		{
			// read by the pre-pass (scanPages: the class joins its page); only the platform here
			if (!overlayPlatform())
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Overlay needs a platform that can load files: cpcfw, cpcmin, cpm or zealos (not ' + objOptions.platform + ')' });
			}
			return;
		}
		if ((arrMatch = strValue.match(/^\s*interrupt\s+(frame|\d+|share\s+\d+)\s*$/i)))
		{
			if (!objPlat.irq)
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt needs a CPC platform or the Next: cpc, cpcmin, cpcfw or zxn (not ' + objOptions.platform + ')' });
				return;
			}
			if ((objClassKind[objRec_a.module] !== undefined) && (objMemory.scheme === 'small'))
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt: ' + objRec_a.module + ' is in a page, and with one overlay area (Option Memory Small, cpm) its Tick would load it from disc - keep it in main RAM' });
				return;
			}
			if ((objClassKind[objRec_a.module] !== undefined) && objClassKind[objRec_a.module].isl)
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt: given twice' });
				return;
			}
			var intShare = 0;		// Share n: a shared class, weight n (turns in the interrupts no fixed class uses)
			if (/^share/i.test(arrMatch[1]))
			{
				intShare = parseInt(arrMatch[1].replace(/^share\s+/i, ''), 10);
				intRate = -1;
				if ((intShare < 1) || (intShare > 100))
				{
					arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt Share: a weight of 1 - 100' });
					return;
				}
			}
			else
			{
				intRate = (arrMatch[1].toLowerCase() === 'frame') ? 0 : parseInt(arrMatch[1], 10);
			}
			if ((intShare === 0) && (arrMatch[1].toLowerCase() !== 'frame') && ((intRate < 1) || (intRate > irqRate())))
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt: a rate of 1 - ' + irqRate() + ' times a second, Frame, or Share n' });
				return;
			}
			if (arrIslots.length >= 16)
			{
				arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Interrupt: 16 interrupt classes at most' });
				return;
			}
			if (objClassKind[objRec_a.module] !== undefined)
			{
				// a class in a page with a Tick (a driver): the Tick's call switches its page in
				objClassKind[objRec_a.module].isl = { rate: intRate, slot: arrIslots.length };
			}
			else
			{
				objClassKind[objRec_a.module] = { kind: 'interrupt', rate: intRate, slot: arrIslots.length, isl: { rate: intRate, slot: arrIslots.length } };
			}
			arrIslots.push({ module: objRec_a.module, rate: intRate, share: intShare, file: objRec_a.file, line: objRec_a.line });
			return;
		}
		arrErrors.push({ file: objRec_a.file, line: objRec_a.line, msg: 'Option Class Overlay ["FILE"] | Interrupt rate | Interrupt Frame | Interrupt Share n (in a class), Option Class Safe "NAME" = Class, ... or Option Class Default = Main | Page: ' + strValue });
	}

	// the platform's own classes (StdIO, System ...) join the project when the
	// program names them and the project has no class of that name itself
	function addPlatformClasses(arrFiles_a)
	{
		var arrResult = arrFiles_a.slice(0);
		var objClasses = (typeof NTC_PLATFORM_CLASSES !== 'undefined') ? (NTC_PLATFORM_CLASSES[objOptions.platform] || {}) : {};
		var objOwn = {};
		var strAll = '';
		var strKey = '';
		var strName = '';

		arrFiles_a.forEach(function(objFile_a)
		{
			var arrMatch = String(objFile_a.text).match(/Attribute\s+VB_Name\s*=\s*"([^"]+)"/i);

			strName = (arrMatch ? arrMatch[1] : String(objFile_a.name).replace(/^.*[\/\\]/, '').replace(/\.\w+$/, '')).toLowerCase();
			objOwn[strName] = true;
			strAll += '\n' + String(objFile_a.text).replace(/"[^"\n]*"/g, '""').replace(/'.*$/gm, '');
		});
		var objIn = {};
		var blnMore = true;

		while (blnMore)						// (again with each class that joined: Fixed names Float)
		{
			blnMore = false;
			for (strKey in objClasses)
			{
				if (objClasses.hasOwnProperty(strKey) && (objIn[strKey] === undefined))
				{
					strName = strKey.replace(/\.\w+$/, '').toLowerCase();
					if ((objOwn[strName] === undefined) && new RegExp('(\\b' + strName + '\\s*\\.)|(\\bAs\\s+(New\\s+)?' + strName + '\\b)', 'i').test(strAll))	// (used as a class - Name.x or As Name - not a word: a variable called fixed)
					{
						arrResult.push({ name: strKey, text: objClasses[strKey], platform: true });
						objIn[strKey] = true;
						strAll += '\n' + String(objClasses[strKey]).replace(/"[^"\n]*"/g, '""').replace(/'.*$/gm, '');
						blnMore = true;
					}
					else if (objOwn[strName] !== undefined)
					{
						objOwnClass[strName] = true;		// the project's own: it replaces the platform's
						objIn[strKey] = true;
					}
				}
			}
		}
		return arrResult;
	}

	function loadLibrary()
	{
		var strLib = objOptions.libtext;
		var strPlatform = objOptions.platformtext;

		if ((strLib === null) && (typeof NTC_LIB_ASM !== 'undefined'))
		{
			strLib = NTC_LIB_ASM;
		}
		if (blnM68k)
		{
			// the 68000's own keyword library (asm/ntc_lib_68k.asm)
			strLib = objOptions.libtext68k || ((typeof NTC_LIB_ASM_68K !== 'undefined') ? NTC_LIB_ASM_68K : null);
		}
		if (blnX86)
		{
			// the 80386's own keyword library (asm/ntc_lib_x86.asm, nasm)
			strLib = objOptions.libtextx86 || ((typeof NTC_LIB_ASM_X86 !== 'undefined') ? NTC_LIB_ASM_X86 : null);
		}
		if (blnArm)
		{
			// the ARM's own keyword library (asm/ntc_lib_arm.asm, GNU assembler)
			strLib = objOptions.libtextarm || ((typeof NTC_LIB_ASM_ARM !== 'undefined') ? NTC_LIB_ASM_ARM : null);
		}
		if (blnM65)
		{
			// the 45GS02's own keyword library (asm/ntc_lib_m65.asm)
			strLib = objOptions.libtextm65 || ((typeof NTC_LIB_ASM_M65 !== 'undefined') ? NTC_LIB_ASM_M65 : null);
		}
		strPlatform = platformText();
		if ((strLib === null) || (strLib === undefined))
		{
			arrErrors.push({ file: '', line: 0, msg: 'keyword library not loaded (ntc_lib.js)' });
			return '';
		}
		if ((strPlatform === null) || (strPlatform === undefined))
		{
			arrErrors.push({ file: '', line: 0, msg: 'unknown platform: ' + objOptions.platform });
			strPlatform = '';
		}

		parseSections(strLib, objLibSections, arrLibOrder);
		parseSections(strPlatform, objLibSections, arrLibOrder);
		objLibModeLabels = markModeSections(objLibSections, arrLibOrder);
		// label -> its section, so #asm naming any library label links that section
		objLibLabelSection = {};
		arrLibOrder.forEach(function(strName_a)
		{
			if (strName_a === 'ntc_plat_romhead')
			{
				return;		// the start code is always there (romHead): #asm naming its labels (a dot command's dot_os) links nothing
			}
			objLibSections[strName_a].labels.forEach(function(strLabel_a)
			{
				if (objLibLabelSection[strLabel_a] === undefined)
				{
					objLibLabelSection[strLabel_a] = strName_a;
				}
			});
		});
		// @data / @unit sections: linked by name - each section's words that are one of their
		// labels (defined once) - so no header has to list them (linkLibrary)
		objLibAutoLabel = {};
		var objCount = {};
		arrLibOrder.forEach(function(strName_a)
		{
			var objSeen = {};		// (a label twice in one section - IF / ELSE - counts once)
			objLibSections[strName_a].labels.forEach(function(strLabel_a)
			{
				if (!objSeen[strLabel_a]) { objSeen[strLabel_a] = true; objCount[strLabel_a] = (objCount[strLabel_a] || 0) + 1; }
			});
		});
		arrLibOrder.forEach(function(strName_a)
		{
			if (objLibSections[strName_a].auto)
			{
				objLibSections[strName_a].labels.forEach(function(strLabel_a)
				{
					if (objCount[strLabel_a] === 1)
					{
						objLibAutoLabel[strLabel_a] = strName_a;
					}
				});
			}
		});
		blnLibLoaded = true;
		return '';
	}

	// the @data / @unit sections a section's code names (cached on the section)
	function autoUses(objSection_a)
	{
		if (objSection_a.autouses === undefined)
		{
			var objU = {};
			objSection_a.lines.forEach(function(strLine_a)
			{
				var strCode = strLine_a.substr(0, codePart(strLine_a)).replace(/"[^"]*"/g, '').replace(/'[^']*'/g, '');
				(strCode.replace(/^[A-Za-z_]\w*:/, '').match(/[A-Za-z_]\w*/g) || []).forEach(function(str_a)
				{
					var strSec = objLibAutoLabel[str_a];
					if ((strSec !== undefined) && (strSec !== objSection_a.name))
					{
						objU[strSec] = true;
					}
				});
			});
			objSection_a.autouses = Object.keys(objU);
		}
		return objSection_a.autouses;
	}

	// a keyword that has a normal mode copy (else one copy for both modes)
	function isModeKw(strKw_a)
	{
		if (strKw_a.substr(0, 3) === 'fn_')
		{
			return false;		// asm keyword procedure: one copy, a straight keyword
		}
		return (objLibSections[strKw_a] === undefined) || objLibSections[strKw_a].mode;
	}

	// the platform's interrupt work is started in normal mode (;@irq 1), or only when the
	// program uses the Interrupt statement or interrupt classes (;@irq 2: cpcfw, where the
	// firmware does the rest and the fast ticker's block costs RAM)
	function irqNeeded()
	{
		if (!blnNormalUsed || !objPlat.irq)
		{
			return false;
		}
		return (objPlat.irq !== 2) || (arrIslots.length > 0) || (Object.keys(objHookProcs).length > 0);
	}

	// holeLayout - the memory map: the program fills from the org upward, going round the
	// Reserved ranges (and, for what paged code reads or calls, the Paged ones), the safe
	// classes' code placed in the Safe ranges first. The assembler does the sums (fwdref-ok)
	function orgNum()
	{
		var intV = parseInt(String(objOptions.org || '').replace(/^\s*(#|&H|0x|\$)/i, ''), 16);

		return isNaN(intV) ? 0 : intV;
	}
	var strIndentG = '\t\t\t';
	// the 45GS02 (vasm): the program's own lines (up to the keyword library) get $ for the
	// sjasmplus # in the numbers of its data and directive lines (dw, db, ds, equ, org, assert, if)
	function m65Numbers(strAsm_a)
	{
		var blnLib = false;

		if (!blnM65)
		{
			return strAsm_a;
		}
		return strAsm_a.split('\n').map(function(strL_a)
		{
			if (/^; Keyword library/.test(strL_a))
			{
				blnLib = true;
			}
			if (!blnLib && (/^\s*([A-Za-z_]\w*:?\s+)?(dw|db|ds|org|assert|if|elseif)\b/i.test(strL_a) || /^[A-Za-z_]\w*\s+equ\b/i.test(strL_a)))
			{
				return strL_a.replace(/#([0-9A-Fa-f]+)\b/g, '$$$1');
			}
			return strL_a;
		}).join('\n');
	}

	var objWinStats = null;
	// Option Lot Name = Class, Class ... (the 6502 with an REU): the REU past the kernel's 32K is
	// lots of 96K. A lot named here is a code lot: 64K for its classes' threads, 32K for their
	// workspace (their call stubs, variables and strings), which is in the C64's memory while
	// the lot is the one running. objLots: the lots in order (lot 1 first); objClassLot: class -> lot
	var arrLots = [];
	var objClassLot = {};
	function scanLots(arrFiles_a)
	{
		arrLots = [];
		objClassLot = {};
		arrFiles_a.forEach(function(objFile_a)
		{
			var blnHit = false;
			var arrL = String(objFile_a.text).split('\n').map(function(strL_a, intN_a)
			{
				var arrM = /^\s*option\s+lot\s+([A-Za-z_]\w*)\s*=\s*([^']+?)\s*('.*)?$/i.exec(strL_a.replace(/\r$/, ''));

				if (!arrM)
				{
					if (/^\s*option\s+lot\b/i.test(strL_a))
					{
						arrErrors.push({ file: objFile_a.name, line: intN_a + 1, msg: 'Option Lot Name = Class, Class ...' });
						blnHit = true;
						return '\' ' + strL_a;
					}
					return strL_a;
				}
				blnHit = true;
				if (arrLots.some(function(obj_a) { return obj_a.name.toLowerCase() === arrM[1].toLowerCase(); }))
				{
					arrErrors.push({ file: objFile_a.name, line: intN_a + 1, msg: 'Option Lot ' + arrM[1] + ' is given twice' });
				}
				else
				{
					arrLots.push({ name: arrM[1], classes: [] });
					arrM[2].split(',').forEach(function(strC_a)
					{
						var strC = strC_a.trim().toLowerCase();

						if (!/^[a-z_]\w*$/.test(strC))
						{
							arrErrors.push({ file: objFile_a.name, line: intN_a + 1, msg: 'Option Lot ' + arrM[1] + ': "' + strC_a.trim() + '" is not a class name' });
						}
						else if (objClassLot[strC])
						{
							arrErrors.push({ file: objFile_a.name, line: intN_a + 1, msg: 'Option Lot ' + arrM[1] + ': ' + strC_a.trim() + ' is in a lot already (a class is in one lot)' });
						}
						else
						{
							objClassLot[strC] = arrLots.length;
							arrLots[arrLots.length - 1].classes.push(strC);
						}
					});
				}
				return '\' ' + strL_a;		// (the line is done with: a comment to the parser)
			});

			if (blnHit)
			{
				objFile_a.text = arrL.join('\n');
			}
		});
	}

	// the 6502 with an REU (blnWin): the threads (the main one and every Sub's, between
	// "; Main Thread" and the end of the last Sub's) are taken out of the program and put after
	// its end as the pieces the windows show: a piece is 64 bytes, ends with kw_wnext (the next
	// piece) and never has a keyword cut from its arguments. They are assembled for their own
	// addresses (rorg NTC_THR_ORG: where they are in their lot). The platform's start code puts
	// them into the REU; after that the memory is the arrays' (ntc_end is before it). A --split
	// build keeps them in files of their own instead.
	// With Option Lot: each lot's classes' threads are a blob of their own, and their call stubs,
	// goto stubs, variables and strings are taken out too and made the lot's workspace (rorg
	// NTC_WS_ORG). A call into a lot from outside it goes through an entry (p_name_e) in the
	// kernel. objWinStats: per lot { pieces, bytes, pad, loops, cross }
	function winLayout(strAsm_a)
	{
		var arrIn = [];
		var arrOut = [];
		var arrKeep = [];
		var intFrom = -1;
		var intTo = -1;
		var intLib = -1;
		var intI = 0;
		var intJ = 0;
		var intL = 0;
		var strL = '';
		var arrM_ = null;
		var strIndent = '\t\t\t';
		var WIN = 64;		// a piece's bytes
		var intLots = arrLots.length;
		var arrThread = [];		// per lot: its thread lines
		var arrWs = [];			// per lot: { stubs, strings, vars } lines
		var objLabelLot = {};	// a thread label -> its lot
		var objStrLot = {};		// strN -> lot (lots only)
		var objStrSeen = {};	// strN -> { lot: true }
		var arrTake = [];		// per input line: the lot it is moved to (-1: stays)
		var arrKind = [];
		var intCur = 0;
		var objEntry = {};		// a lot proc called from outside its lot: name -> index
		var arrEntry = [];
		var arrCut = [];
		var arrBlob = [];		// { label, kind, lot }
		var strOwn = '';

		if (!blnWin)
		{
			return strAsm_a;
		}
		arrIn = strAsm_a.split('\n');
		for (intI = 0; intI < arrIn.length; intI++)
		{
			if ((intFrom < 0) && (arrIn[intI] === '; Main Thread'))
			{
				intFrom = intI - 1;
			}
			if ((intFrom >= 0) && (intTo < 0) && (arrIn[intI] === '; (the end of the threads)'))
			{
				intTo = intI;
			}
			if ((intTo >= 0) && (intLib < 0) && /^; Keyword library/.test(arrIn[intI]))
			{
				intLib = intI - 1;
			}
		}
		if ((intFrom < 0) || (intTo < 0))
		{
			arrErrors.push({ file: '', line: 0, msg: 'the threads were not found in the program (winLayout)' });
			return strAsm_a;
		}
		if (intLib < 0)
		{
			intLib = arrIn.length;
		}
		// the lot of a name made from a class's: p_<class>_..., var_<class>_...
		function nameLot(strName_a)
		{
			var arrN = /^(?:p|var)_([a-z0-9]+)_/.exec(strName_a);

			if (arrN && objClassLot[arrN[1]])
			{
				return objClassLot[arrN[1]];
			}
			// (a class name with _ in it)
			return Object.keys(objClassLot).reduce(function(intR_a, strC_a)
			{
				return ((strName_a.indexOf('p_' + strC_a + '_') === 0) || (strName_a.indexOf('var_' + strC_a + '_') === 0)) ? objClassLot[strC_a] : intR_a;
			}, 0);
		}
		// the words of a dw line (a thread line is one keyword and its arguments)
		function words(strL_a)
		{
			var strT = strL_a.replace(/;.*$/, '').replace(/^\s*dw\s+/, '');
			var intDepth = 0;
			var intC = 1;
			var intK = 0;

			for (intK = 0; intK < strT.length; intK++)
			{
				if (strT[intK] === '(') { intDepth++; }
				if (strT[intK] === ')') { intDepth--; }
				if ((strT[intK] === ',') && (intDepth === 0)) { intC++; }
			}
			return intC;
		}
		// a lot's thread lines cut into pieces. Loops and small Subs are kept whole: a label
		// that a later line comes back to (the label itself, its _go / _gs stub, a Sub's own
		// _r) starts a span that ends at the last such line; a span that fits a piece but not
		// what is left of this one starts a new piece, so going round it never fetches.
		function cut(arrLines_a)
		{
			var arrThr = [];
			var arrPiece = [];
			var arrPend = [];
			var objDef = {};
			var objLast = {};
			var arrSize = [];
			var arrSpan = [];
			var objPieceOf = {};
			var arrLoopRef = [];
			var intUsed = 0;
			var intPieces = 0;
			var intBytes = 0;
			var intPad = 0;
			var intN = 0;
			var intK = 0;
			var intQ = 0;
			var intNeed = 0;
			var intSum = 0;
			var intLoops = 0;
			var intCross = 0;
			var strT = '';
			var arrD = null;

			function endPiece()
			{
				arrPiece.push(strIndent + 'dw kw_wnext-1\t\t; the next piece');
				if (intUsed + 2 < WIN)
				{
					arrPiece.push(strIndent + 'ds ' + (WIN - intUsed - 2));
					intPad += WIN - intUsed - 2;
				}
				arrThr = arrThr.concat(arrPiece);
				arrPiece = [];
				intUsed = 0;
				intPieces++;
			}
			for (intK = 0; intK < arrLines_a.length; intK++)
			{
				strT = arrLines_a[intK];
				arrSize[intK] = /^\s+dw\s/.test(strT) ? words(strT) * 2 : 0;
				arrD = /^([A-Za-z_]\w*):\s*(;.*)?$/.exec(strT);
				if (arrD)
				{
					objDef[arrD[1]] = intK;
				}
			}
			for (intK = 0; intK < arrLines_a.length; intK++)
			{
				if (arrSize[intK] > 0)
				{
					arrLines_a[intK].replace(/;.*$/, '').replace(/^\s*dw\s+/, '').split(',').forEach(function(strT_a)
					{
						var strN = strT_a.trim().replace(/-1$/, '').replace(/_(go|gs|rt|r)$/, '');

						if ((objDef[strN] !== undefined) && (objDef[strN] < intK))
						{
							objLast[strN] = intK;
						}
					});
				}
			}
			Object.keys(objLast).forEach(function(strLab_a)
			{
				intSum = 0;
				for (intQ = objDef[strLab_a]; intQ <= objLast[strLab_a]; intQ++)
				{
					intSum += arrSize[intQ];
				}
				arrSpan[objDef[strLab_a]] = Math.max(arrSpan[objDef[strLab_a]] || 0, intSum);
				arrLoopRef.push({ def: objDef[strLab_a], ref: objLast[strLab_a] });
			});
			for (intK = 0; intK < arrLines_a.length; intK++)
			{
				strT = arrLines_a[intK];
				if (arrSpan[intK] && (arrSpan[intK] <= WIN - 2))
				{
					intNeed = Math.max(intNeed, arrSpan[intK]);
				}
				if (/^\s+dw\s/.test(strT))
				{
					intN = arrSize[intK];
					if (intN > WIN - 2)
					{
						arrErrors.push({ file: '', line: 0, msg: 'a keyword with ' + (intN / 2) + ' words does not fit a 64 byte piece: ' + strT.trim() });
					}
					if ((intUsed + intN + 2 > WIN) || ((intUsed > 0) && (intNeed > 0) && (intUsed + intNeed + 2 > WIN)))
					{
						endPiece();		// (the labels and comments before this line go with it)
					}
					intNeed = 0;
					arrPiece = arrPiece.concat(arrPend);
					arrPend = [];
					arrPiece.push(strT);
					objPieceOf[intK] = intPieces;
					intUsed += intN;
					intBytes += intN;
				}
				else if (/^\s*(;.*)?$/.test(strT) || /^[A-Za-z_]\w*:\s*(;.*)?$/.test(strT))
				{
					arrPend.push(strT);
				}
				else
				{
					arrErrors.push({ file: '', line: 0, msg: 'a line in the thread the REU window cannot take: ' + strT.trim() });
				}
			}
			arrLoopRef.forEach(function(obj_a)
			{
				// the piece of a label is the piece of the first keyword at or after it
				for (intQ = obj_a.def; (intQ < arrLines_a.length) && (objPieceOf[intQ] === undefined); intQ++) { }
				intLoops++;
				if (objPieceOf[intQ] !== objPieceOf[obj_a.ref])
				{
					intCross++;
				}
			});
			arrPiece = arrPiece.concat(arrPend);
			if (intUsed > 0)
			{
				endPiece();
			}
			else
			{
				arrThr = arrThr.concat(arrPiece);
			}
			return { lines: arrThr, pieces: intPieces, bytes: intBytes, pad: intPad, loops: intLoops, cross: intCross };
		}

		for (intL = 0; intL <= intLots; intL++)
		{
			arrThread[intL] = [];
			arrWs[intL] = { stubs: [], strings: [], vars: [] };
		}
		for (intI = 0; intI < arrIn.length; intI++)
		{
			arrTake[intI] = -1;
			arrKind[intI] = '';
		}
		// ---- the threads, by lot: a Sub's body starts at its label p_<class>_<name>:
		intCur = 0;
		for (intI = intFrom; intI < intTo; intI++)
		{
			strL = arrIn[intI];
			arrM_ = /^(p_\w+):\s*(;.*)?$/.exec(strL);
			if (arrM_)
			{
				intCur = nameLot(arrM_[1]);
			}
			arrM_ = /^([A-Za-z_]\w*):\s*(;.*)?$/.exec(strL);
			if (arrM_)
			{
				objLabelLot[arrM_[1]] = intCur;
			}
			arrThread[intCur].push(strL);
		}
		if (intLots > 0)
		{
			// ---- the stubs, variables and strings after the threads, by lot. A stub block is
			// from its first label to the next block's; a string variable's capacity byte is the
			// line before its label
			intCur = 0;
			strOwn = '';
			for (intI = intTo + 1; intI < intLib; intI++)
			{
				strL = arrIn[intI];
				if (/^; =====/.test(strL) || /^;/.test(strL) && (strOwn === ''))
				{
					strOwn = '';
					continue;
				}
				arrM_ = /^([A-Za-z_]\w*):/.exec(strL);
				if (arrM_)
				{
					if (/^p_\w+_c$/.test(arrM_[1]))
					{
						strOwn = 'stub';
						intCur = nameLot(arrM_[1]);
					}
					else if (/_(go|gs)$/.test(arrM_[1]) && (objLabelLot[arrM_[1].replace(/_(go|gs)$/, '')] !== undefined))
					{
						strOwn = 'stub';
						intCur = objLabelLot[arrM_[1].replace(/_(go|gs)$/, '')];
					}
					else if (/^str\d+$/.test(arrM_[1]))
					{
						strOwn = 'str:' + arrM_[1];
						intCur = 0;
					}
					else if (/^(var_\w+|p_\w+_rs)$/.test(arrM_[1]) && /^\w+:\s+(dw|ds|db)\b/.test(strL))
					{
						strOwn = 'var';
						intCur = nameLot(arrM_[1]);
						if ((intCur > 0) && /^\s+db\s+\d+\s*;\s*capacity/.test(arrIn[intI - 1]))
						{
							arrTake[intI - 1] = intCur;
							arrKind[intI - 1] = 'vars';
						}
					}
					else if (/_rs$/.test(arrM_[1]) && (objLabelLot[arrM_[1].replace(/_rs$/, '')] !== undefined) && /^\w+:\s+(dw|ds|db)\b/.test(strL))
					{
						strOwn = 'var';
						intCur = objLabelLot[arrM_[1].replace(/_rs$/, '')];
					}
					else if ((strOwn !== 'stub') || /^\w+:\s+(dw|ds|db)\b/.test(strL))
					{
						strOwn = '';		// (a kernel variable, a temporary ...)
					}
				}
				else if ((strOwn === 'var') || (/^str:/.test(strOwn) && !/^\s+db\b/.test(strL)))
				{
					strOwn = '';			// (one line each; a string's text may run on)
				}
				if (strOwn === 'stub')
				{
					arrTake[intI] = intCur;
					arrKind[intI] = 'stubs';
				}
				else if (strOwn === 'var')
				{
					arrTake[intI] = intCur;
					arrKind[intI] = 'vars';
				}
				else if (/^str:/.test(strOwn))
				{
					arrTake[intI] = -2;		// (its lot is settled below)
					arrKind[intI] = strOwn.slice(4);
				}
			}
			// ---- a string is its lot's when only that lot's lines name it
			function seen(strLine_a, intLot_a)
			{
				var arrS = strLine_a.replace(/;.*$/, '').match(/\bstr\d+\b/g);

				(arrS || []).forEach(function(strS_a)
				{
					objStrSeen[strS_a] = objStrSeen[strS_a] || {};
					objStrSeen[strS_a][intLot_a] = true;
				});
			}
			for (intL = 0; intL <= intLots; intL++)
			{
				arrThread[intL].forEach(function(str_a) { seen(str_a, intL); });
			}
			for (intI = 0; intI < arrIn.length; intI++)
			{
				if ((intI >= intFrom) && (intI < intTo))
				{
					continue;
				}
				if (arrTake[intI] === -2)
				{
					continue;				// (the string's own line)
				}
				seen(arrIn[intI], (arrTake[intI] > 0) ? arrTake[intI] : 0);
			}
			for (intI = intTo + 1; intI < intLib; intI++)
			{
				if (arrTake[intI] === -2)
				{
					var arrLotsOf = Object.keys(objStrSeen[arrKind[intI]] || {});

					if ((arrLotsOf.length === 1) && (arrLotsOf[0] !== '0'))
					{
						arrTake[intI] = parseInt(arrLotsOf[0], 10);
						objStrLot[arrKind[intI]] = arrTake[intI];
						arrKind[intI] = 'strings';
					}
					else
					{
						arrTake[intI] = -1;
						arrKind[intI] = '';
					}
				}
			}
			for (intI = intTo + 1; intI < intLib; intI++)
			{
				if (arrTake[intI] > 0)
				{
					arrWs[arrTake[intI]][arrKind[intI]].push(arrIn[intI]);
				}
			}
			// ---- calls and names across lots. A lot's Sub named from outside the lot (or by
			// AddressOf anywhere) is reached through its entry in the kernel; nothing else of a
			// lot can be named from outside it: it is not in memory then
			function entry(strProc_a, intLot_a)
			{
				if (objEntry[strProc_a] === undefined)
				{
					if (arrWs[intLot_a].stubs.some(function(strS_a, intK_a, arrS_a)
					{
						// a pla in the stub before its NTC_POS: it takes a parameter or gives a result
						var intAt = arrS_a.indexOf(arrS_a.filter(function(str_a) { return str_a.indexOf(strProc_a + '_c:') === 0; })[0]);
						var intK2 = 0;

						if (intK_a !== intAt) { return false; }
						for (intK2 = intAt; (intK2 < arrS_a.length) && !/^\s+NTC_POS\b/.test(arrS_a[intK2]); intK2++)
						{
							if (/^\s+pla\b/.test(arrS_a[intK2]) || /^\s+NTC_POP\b/.test(arrS_a[intK2])) { return true; }
						}
						return false;
					}))
					{
						arrErrors.push({ file: '', line: 0, msg: 'lot ' + arrLots[intLot_a - 1].name + ': ' + strProc_a.replace(/^p_/, '') + ' is called from outside its lot, so it can take no parameters and give no result (pass them through a class that is in no lot)' });
					}
					objEntry[strProc_a] = arrEntry.length;
					arrEntry.push({ proc: strProc_a, lot: intLot_a });
					arrThread[intLot_a].push(strProc_a + '_t:');
					arrThread[intLot_a].push(strIndent + 'dw ' + strProc_a + '_c-1, ntc_lot_ret-1, ' + (arrEntry.length - 1) + '\t\t; called from outside the lot');
					if (arrEntry.length === 65)
					{
						arrErrors.push({ file: '', line: 0, msg: 'more than 64 Subs of lots are called from outside their lot' });
					}
				}
				return strProc_a + '_e';
			}
			function across(strLine_a, intLot_a, blnThread_a)
			{
				var strCode = strLine_a.replace(/;.*$/, '');
				var strRest = strLine_a.slice(strCode.length);

				strCode = strCode.replace(/\b(p_\w+)_c\b(-1)?/g, function(strAll_a, strProc_a, strM1_a)
				{
					var intTo_a = nameLot(strProc_a);

					// a lot's own stubs and variables name its Subs directly; a thread names them
					// directly for a call inside the lot; anything else (another lot, the kernel,
					// AddressOf's cell) gets the entry
					if ((intTo_a === 0) || ((intTo_a === intLot_a) && (strM1_a || !blnThread_a)) || (!blnThread_a && (intLot_a !== 0)))
					{
						return strAll_a;
					}
					return entry(strProc_a, intTo_a) + (strM1_a || '');
				});
				(strCode.match(/\b(var_\w+|p_\w+_rs|str\d+)\b/g) || []).forEach(function(strN_a)
				{
					var intOf = /^str/.test(strN_a) ? (objStrLot[strN_a] || 0) : nameLot(strN_a);

					if ((intOf > 0) && (intOf !== intLot_a))
					{
						arrErrors.push({ file: '', line: 0, msg: (intLot_a ? 'lot ' + arrLots[intLot_a - 1].name : 'the program outside the lots') + ' uses ' + strN_a.replace(/^var_/, '') + ', which is in lot ' + arrLots[intOf - 1].name + ': a lot\'s variables are in memory only while it runs (keep shared ones in a class that is in no lot)' });
					}
				});
				return strCode + strRest;
			}
			for (intL = 0; intL <= intLots; intL++)
			{
				// (entry() adds lines to a lot's thread: the loop runs to the length before them)
				intJ = arrThread[intL].length;
				for (intI = 0; intI < intJ; intI++)
				{
					arrThread[intL][intI] = across(arrThread[intL][intI], intL, true);
				}
			}
			for (intL = 1; intL <= intLots; intL++)
			{
				['stubs', 'vars'].forEach(function(strK_a)
				{
					arrWs[intL][strK_a] = arrWs[intL][strK_a].map(function(str_a) { return across(str_a, intL, false); });
				});
			}
			for (intI = 0; intI < arrIn.length; intI++)
			{
				if ((arrTake[intI] <= 0) && (arrTake[intI] !== -2) && ((intI < intFrom) || (intI > intTo)) && (intI < intLib))
				{
					arrIn[intI] = across(arrIn[intI], 0, false);
				}
			}
			// ---- a kernel Sub can be called from a lot's thread: its stub keeps the caller's
			// lot and puts it back (ntc_wlot; the window in use is let go when it changes)
			for (intI = intTo + 1; intI < intLib; intI++)
			{
				if ((arrTake[intI] > 0) || (arrTake[intI] === -2))
				{
					continue;
				}
				arrM_ = /^\s+stx (p_\w+)_rs\s*$/.exec(arrIn[intI]);
				if (arrM_ && /^\s+sty p_\w+_rs\+1\s*$/.test(arrIn[intI + 1] || '') && /^\s+NTC_POS\b/.test(arrIn[intI - 1] || ''))
				{
					arrIn[intI + 1] += '\n' + strIndent + 'NTC_LOTIN ' + arrM_[1] + '_rl';
					arrKeep.push(arrM_[1] + '_rl:\t\t\tdb 0');
				}
				arrM_ = /^\s+ldx (p_\w+)_rs\b/.exec(arrIn[intI]);
				if (arrM_ && /^\s+ldy p_\w+_rs\+1\s*$/.test(arrIn[intI + 1] || '') && /^p_\w+_r:/.test(arrIn[intI - 1] || ''))
				{
					arrIn[intI] = strIndent + 'NTC_LOTOUT ' + arrM_[1] + '_rl\n' + arrIn[intI];
				}
			}
		}

		objWinStats = [];
		for (intL = 0; intL <= intLots; intL++)
		{
			arrCut[intL] = cut(arrThread[intL]);
			objWinStats.push(arrCut[intL]);
		}
		// ---- the program without what was taken out; the lots' tables where the threads were
		for (intI = 0; intI < arrIn.length; intI++)
		{
			if ((intI >= intFrom) && (intI <= intTo))
			{
				if (intI === intFrom)
				{
					arrOut.push('; ============================================================');
					arrOut.push('; The lots (the 6502 with an REU): lot 0 is the kernel\'s 32K, lots 1 on are 96K each');
					arrOut.push('; (64K of thread, 32K of workspace). ntc_lot_bh / ntc_lot_bb: where each starts in');
					arrOut.push('; the REU (the high byte, the bank). The blobs: what goes into the REU at the start');
					arrOut.push('; ============================================================');
					arrOut.push('NTC_LOTS\t\tequ ' + intLots);
					arrOut.push('NTC_NOTEH\t\tequ ' + ((intLots > 0) ? '$7F' : '$FF') + '\t\t; NTC\'s own notes in the REU: this page of lot 0');
					arrOut.push('NTC_THR_ORG\tequ $0100\t\t; a lot\'s thread starts here in it');
					// (an REU's banks are a power of two: one too small for the lots shows bank 0 again
					// at the highest power of two in the last bank they need)
					arrOut.push('NTC_REUTOP\tequ ' + ((intLots > 0) ? Math.pow(2, Math.floor(Math.log2((0x8000 + intLots * 0x18000 - 1) >> 16))) : 0) + '\t\t\t; the bank that tells whether the REU is big enough for the lots (0: no lots)');
					if (intLots > 0)
					{
						arrOut.push(strIndent + 'ifnd NTC_WS_ORG');
						arrOut.push('NTC_WS_ORG\tequ $8000\t\t; where the running lot\'s workspace is in the C64 (test/c64build.js sets it:');
						arrOut.push(strIndent + 'endif\t\t\t\t; as high as the biggest workspace lets it be)');
						arrOut.push('NTC_BSSTOP\tequ NTC_WS_ORG\t; the arrays end below it');
					}
					else
					{
						arrOut.push('NTC_BSSTOP\tequ $D000');
					}
					var arrBh = ['$00'];
					var arrBb = ['0'];
					for (intL = 1; intL <= intLots; intL++)
					{
						arrBh.push((((0x8000 + (intL - 1) * 0x18000) >> 8) & 255) ? '$80' : '$00');
						arrBb.push(String((0x8000 + (intL - 1) * 0x18000) >> 16));
					}
					arrOut.push('ntc_lot_bh:\t\tdb ' + arrBh.join(', '));
					arrOut.push('ntc_lot_bb:\t\tdb ' + arrBb.join(', '));
					arrBlob.push({ label: 'ntc_thr', kind: 'thread', lot: 0 });
					for (intL = 1; intL <= intLots; intL++)
					{
						arrBlob.push({ label: 'ntc_thr' + intL, kind: 'thread', lot: intL });
						arrBlob.push({ label: 'ntc_ws' + intL, kind: 'workspace', lot: intL });
					}
					arrOut.push('; a blob: where it is in the file\'s memory, its length, where it goes in the REU (low, high, bank)');
					arrOut.push('ntc_blob_n:\t\tdb ' + arrBlob.length);
					arrOut.push('ntc_blobs:');
					arrBlob.forEach(function(obj_a)
					{
						var intBase = (obj_a.lot === 0) ? 0 : 0x8000 + (obj_a.lot - 1) * 0x18000;
						var intAt = intBase + ((obj_a.kind === 'thread') ? 0x0100 : 0x10000);

						arrOut.push(strIndent + 'dw ' + obj_a.label + '_from, ' + obj_a.label + '_to-' + obj_a.label + '_from');
						arrOut.push(strIndent + 'db ' + (intAt & 255) + ', ' + ((intAt >> 8) & 255) + ', ' + (intAt >> 16) + '\t\t; ' + obj_a.kind + ', lot ' + obj_a.lot);
					});
					if (intLots > 0)
					{
						arrOut.push('; each lot\'s workspace: its length, where its variables start in it, their length');
						arrOut.push('ntc_lot_wsz:\tdw 0' + arrLots.map(function(obj_a, intK_a) { return ', ntc_ws' + (intK_a + 1) + '_end-NTC_WS_ORG'; }).join(''));
						arrOut.push('ntc_lot_vof:\tdw 0' + arrLots.map(function(obj_a, intK_a) { return ', ntc_ws' + (intK_a + 1) + '_vars-NTC_WS_ORG'; }).join(''));
						arrOut.push('ntc_lot_vsz:\tdw 0' + arrLots.map(function(obj_a, intK_a) { return ', ntc_ws' + (intK_a + 1) + '_end-ntc_ws' + (intK_a + 1) + '_vars'; }).join(''));
						arrOut.push('; the entries: a lot\'s Sub called from outside it. Its lot, its start thread, the caller kept');
						arrOut.push('ntc_ent_lot:\tdb ' + (arrEntry.map(function(obj_a) { return obj_a.lot; }).join(', ') || '0'));
						arrOut.push('ntc_ent_lo:\t\tdb ' + (arrEntry.map(function(obj_a) { return '<' + obj_a.proc + '_t'; }).join(', ') || '0'));
						arrOut.push('ntc_ent_hi:\t\tdb ' + (arrEntry.map(function(obj_a) { return '>' + obj_a.proc + '_t'; }).join(', ') || '0'));
						arrOut.push('ntc_ent_sv:\t\tds ' + Math.max(1, arrEntry.length) * 4);
						arrEntry.forEach(function(obj_a, intK_a)
						{
							arrOut.push(obj_a.proc + '_e:' + strIndent + 'lda #' + intK_a);
							arrOut.push(strIndent + 'jmp ntc_lot_enter');
						});
						arrKeep.forEach(function(str_a) { arrOut.push(str_a); });
					}
				}
				continue;
			}
			if (arrTake[intI] > 0)
			{
				continue;
			}
			arrOut.push(arrIn[intI]);
		}
		arrOut.push('');
		arrOut.push('; ============================================================');
		arrOut.push('; The threads' + (intLots ? ' and the lots\' workspaces' : '') + '. They go into the REU at the start; this memory is then the arrays\'.');
		arrOut.push('; The threads: ' + arrCut[0].pieces + ' pieces of 64 bytes (' + arrCut[0].bytes + ' bytes of thread)' + (intLots ? ' in the kernel' : ''));
		arrOut.push('; Loops and Subs: ' + (arrCut[0].loops - arrCut[0].cross) + ' in one piece, ' + arrCut[0].cross + ' over more than one (three pieces at a time are in the windows)');
		for (intL = 1; intL <= intLots; intL++)
		{
			arrOut.push('; Lot ' + intL + ' (' + arrLots[intL - 1].name + ': ' + arrLots[intL - 1].classes.join(', ') + '): ' + arrCut[intL].pieces + ' pieces (' + arrCut[intL].bytes + ' bytes of thread); loops and Subs ' + (arrCut[intL].loops - arrCut[intL].cross) + ' in one piece, ' + arrCut[intL].cross + ' over more');
		}
		arrOut.push('; ============================================================');
		arrBlob.forEach(function(obj_a)
		{
			arrOut.push(strIndent + 'db "NTC!BLB>"\t\t; (test/c64build.js --split cuts the file here) blob: ' + obj_a.kind + ' lot ' + obj_a.lot);
			arrOut.push(obj_a.label + '_from:');
			if (obj_a.kind === 'thread')
			{
				arrOut.push(strIndent + 'rorg NTC_THR_ORG');
				arrOut = arrOut.concat(arrCut[obj_a.lot].lines);
				arrOut.push(strIndent + 'rend');
			}
			else
			{
				arrOut.push(strIndent + 'rorg NTC_WS_ORG');
				arrOut = arrOut.concat(arrWs[obj_a.lot].stubs);
				arrOut = arrOut.concat(arrWs[obj_a.lot].strings);
				arrOut.push(obj_a.label + '_vars:');
				arrOut = arrOut.concat(arrWs[obj_a.lot].vars);
				arrOut.push(obj_a.label + '_end:');
				arrOut.push(strIndent + 'rend');
			}
			arrOut.push(obj_a.label + '_to:');
		});
		return arrOut.join('\n');
	}

	function holeLayout(strAsm_a)
	{
		// The memory map (docs/memory-map.md). Two rules:
		//   1. safe memory (Option Memory Safe) gets what must be there - the safe classes'
		//      procedures (Option Class Safe) and, in a program with pages, what must stay in sight
		//      while a page is in the window (the stubs, the #asm blocks, the data, the library,
		//      the procedures a page calls). What they leave of a Safe range is ordinary memory.
		//   2. everything else fills from the org upward, in the order written, through all the
		//      memory that is not Reserved (Option Memory Reserved: every part goes round it, ds)
		//      and not used safe memory.
		// At each cut between parts a guard decides, in the assembler (the sizes come from its
		// earlier pass: fwdref-ok), where the next part goes. A Paged range is not a hole: code
		// fills through it (page 0 under the window) - unless a page is loaded over it in place
		// (Option Memory Heap Main, or start bank 0), when nothing may be there, like Reserved.
		var arrHoles = [];
		var arrIn = strAsm_a.split('\n');
		var arrOut = [];
		var intK = 0;
		var blnIn = false;
		var blnLib = false;
		var intI = 0;
		var blnWin = false;
		// two passes over the memory, when there is safe memory and something that must be in it
		// (blnTwo): first the parts that must be there go into the Option Memory Safe ranges
		// (first fit, in the order written: ntc_saN_ed is how far range N is used), then the rest
		// fills from the bottom through everything that is not Reserved and not used safe memory
		// - what the safe parts left of a Safe range is ordinary memory again. (org goes back
		// down between the two: only with a device, where the memory image is what gets saved.)
		var blnTwo = false;
		// blnNeedVis: the program has a Paged range that code may sit under, so some parts must
		// stay in sight while a page is in (the stubs, the #asm blocks, the data, the library, the
		// procedures a page calls - decidePinned). With safe memory they go into it; with none
		// they fill with the rest, and one that ends up in the Paged range is an error that says
		// so (blnAssertVis)
		var blnNeedVis = false;
		var blnAssertVis = false;
		var blnLazySafe = false;		// the safe classes' procedures placed as the fill reaches a Safe range (no device: one pass upward)
		var blnGuards = false;
		var strPhase = '';				// 'n' the safe memory's parts, 'f' the fill after them, '' one pass
		var blnOpen = false;
		var blnPrevVis = false;
		var strPrevTitle = '';
		var blnDevice = (String(objOptions.amsdos || '').length > 0) || (String(objOptions.platform).toLowerCase() === 'zxn');
		// a CPC build with no AMSDOS name (plain bytes: the assembler writes them in the order
		// assembled) cannot go back down - so when the two passes are wanted it gets the device
		// too, and the memory image is saved as NTCIMAGE.BIN (ntc_image says so)
		var blnMakeDevice = !blnDevice && /^(cpc|cpcmin|cpcfw)$/.test(String(objOptions.platform).toLowerCase());
		var blnStrs = false;
		var blnVars = false;
		var intOrg = orgNum();
		// code may sit under a Paged range only where a page swapped in leaves it intact and
		// brings it back: hardware banking (CPCExpansion: the expansion's banks, the Next's
		// MMU) from bank 1 up. With the Small scheme a page is LOADED into the window over
		// whatever is there, and with startbank 0 the window's own 16K is a swap page itself:
		// then nothing goes under it (it is a hole for every part, like Reserved)
		var blnPagedCode = (objMemory.scheme !== 'small') && ((objPageWindow === null) || (objPageWindow.startbank >= 1));
		var strPagedWhy = blnPagedCode ? 'code may sit under it (page 0), its data never' : ((objMemory.scheme === 'small') ? 'nothing under it: Option Memory Small loads a page into the window in place' : 'nothing under it: paging from bank 0, the window is a swap page itself');

		arrReserve.filter(function(objR_a) { return objR_a.start > intOrg; }).map(function(objR_a) { return { s: objR_a.start, e: objR_a.start + objR_a.size, kind: 'r' }; })
			.sort(function(a_a, b_a) { return a_a.s - b_a.s; }).forEach(function(objH_a)
			{
				var objLast = arrHoles[arrHoles.length - 1];

				if (objLast && (objH_a.s <= objLast.e)) { objLast.e = Math.max(objLast.e, objH_a.e); } else { arrHoles.push({ s: objH_a.s, e: objH_a.e, kind: 'r' }); }
			});
		// the Paged ranges: holes for the parts that must not be under a page, cut down to what is
		// not Reserved already (a Reserved range over the window keeps everything out anyway)
		arrPaged.map(function(objP_a) { return { s: objP_a.start, e: objP_a.start + objP_a.size }; }).forEach(function(objP_a)
		{
			var arrCut = [objP_a];

			arrHoles.filter(function(objH_a) { return objH_a.kind === 'r'; }).forEach(function(objR_a)
			{
				var arrNext = [];

				arrCut.forEach(function(objC_a)
				{
					if ((objR_a.e <= objC_a.s) || (objR_a.s >= objC_a.e)) { arrNext.push(objC_a); return; }
					if (objR_a.s > objC_a.s) { arrNext.push({ s: objC_a.s, e: objR_a.s }); }
					if (objR_a.e < objC_a.e) { arrNext.push({ s: objR_a.e, e: objC_a.e }); }
				});
				arrCut = arrNext;
			});
			arrCut.forEach(function(objC_a) { if ((objC_a.s > intOrg) || ((objOptions.platform === 'zealos') && (objC_a.e > intOrg))) { arrHoles.push({ s: objC_a.s, e: objC_a.e, kind: 'p' }); } });		// (20261208-2: zealos with Option Org &H4020 - the program starts inside the window)
		});
		arrHoles.sort(function(a_a, b_a) { return a_a.s - b_a.s; });
		arrHoles.forEach(function(objH_a, intH_a) { objH_a.n = intH_a + 1; });
		// the window (#4000-#7FFF) is built round when a Reserved range covers it: the window data
		// (; @window) can go there, and NTC_WINHOLE says so. A Paged range alone is not that.
		blnWin = arrHoles.some(function(objH_a) { return (objH_a.kind === 'r') && (objH_a.s <= 0x4000) && (objH_a.e >= 0x8000); });
		var objWinAny = arrHoles.filter(function(objH_a) { return (objH_a.s <= 0x4000) && (objH_a.e >= 0x8000); })[0] || null;
		// window data: the lines of #asm blocks between "; @window" and "; @endwindow" go into the
		// window hole itself (from #4000: in the file, not in the program's RAM) - code and data
		// the program copies from there at its start (into a page that it then calls in the
		// window), before anything uses the window. A macro, defined first: the guard that
		// skips the hole puts it there (only one guard does)
		// safe code: each safe class procedure is its own block (; @safe ... ; @endsafe, one pair
		// per procedure), a macro ntc_sfN placed by the first Safe range it fits (ntc_safeplace)
		var arrWinData = [];
		var arrSafeBlocks = [];
		(function()
		{
			var arrKeep = [];
			var blnWd = false;
			var objSf = null;

			arrIn.forEach(function(strL_a)
			{
				var arrM = null;

				if (/^\s*;\s*@window\b/i.test(strL_a)) { blnWd = true; return; }
				if (/^\s*;\s*@endwindow\b/i.test(strL_a)) { blnWd = false; return; }
				if (/^\s*;\s*@safe\b/i.test(strL_a)) { objSf = { name: '', lines: [] }; arrSafeBlocks.push(objSf); return; }
				if (/^\s*;\s*@endsafe\b/i.test(strL_a)) { objSf = null; return; }
				if (objSf !== null)
				{
					arrM = strL_a.match(/^(p_\w+|kw_\w+):/);
					if ((objSf.name === '') && arrM && !/_rs$/.test(arrM[1])) { objSf.name = arrM[1]; }
					objSf.lines.push(strL_a);
					return;
				}
				(blnWd ? arrWinData : arrKeep).push(strL_a);
			});
			arrIn = arrKeep;
			arrSafeBlocks = arrSafeBlocks.filter(function(objB_a) { return objB_a.lines.some(function(strL_a) { return !/^\s*(;.*)?$/.test(strL_a); }); });
			arrSafeBlocks.forEach(function(objB_a, intB_a) { objB_a.n = intB_a + 1; if (objB_a.name === '') { objB_a.name = 'safe block ' + objB_a.n; } });
		})();
		var arrWinFile = [];
		if ((arrWinData.length > 0) && (objWindowFile !== null))
		{
			// Option WindowFile: the window data goes to its own file, staged at its address (the
			// labels stay the window's: DISP), written after the program; the window is free
			arrWinFile = arrWinData;
			arrWinData = [];
		}
		if ((arrWinData.length > 0) && !blnWin)
		{
			arrErrors.push({ file: '', line: 0, msg: '; @window data needs the program built round the window (Option Memory Reserved &H4000, &H4000), or Option WindowFile "NAME.EXT", address to write it as a file of its own' });
			arrWinData = [];
		}
		if ((arrSafeBlocks.length > 0) && (arrSafeAreas.length === 0))
		{
			arrErrors.push({ file: '', line: 0, msg: 'Option Class Safe: safe classes need safe memory - give it with Option Memory Safe start, size, ...' });
			arrSafeBlocks = [];
		}
		var strFrom = (arrIn.indexOf('ntc_start2:') >= 0) ? 'ntc_start2:' : 'ntc_start:';
		var arrLate = [];
		var arrSafeAreasS = arrSafeAreas.map(function(objA_a, intA_a) { return { s: objA_a.start, e: objA_a.start + objA_a.size, n: intA_a + 1, file: objA_a.file, line: objA_a.line }; }).sort(function(a_a, b_a) { return a_a.s - b_a.s; });
		// a Safe range must be memory that is there and never under a page: one in a Reserved range
		// (a platform's screen, say) or in a Paged range is refused
		arrSafeAreasS.forEach(function(objA_a)
		{
			arrReserve.concat(arrPaged.map(function(objP_a) { return { start: objP_a.start, size: objP_a.size, file: objP_a.file, line: objP_a.line, paged: true }; })).forEach(function(objR_a)
			{
				if ((objA_a.s < objR_a.start + objR_a.size) && (objA_a.e > objR_a.start))
				{
					arrErrors.push({ file: objA_a.file, line: objA_a.line, msg: 'Option Memory Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ' overlaps ' + (objR_a.paged ? 'Option Memory Paged ' : 'Option Memory Reserved ') + hex4(objR_a.start) + '-' + hex4(objR_a.start + objR_a.size - 1) + ' (' + (objR_a.plat ? objR_a.file + ': Option Memory Available frees it' : objR_a.file + ' line ' + objR_a.line) + ') - safe memory is never Reserved or under a page' });
				}
			});
		});
		// what must stay in sight while a page is in the window - the stubs, the #asm blocks, the
		// data, the library, the procedures a page calls - belongs in safe memory (Option Memory
		// Safe), with the safe classes' procedures (Option Class Safe). Those parts go first, into
		// the Safe ranges; everything else then fills from the bottom, in the order written
		blnNeedVis = blnPagedCode && arrHoles.some(function(objH_a) { return objH_a.kind === 'p'; }) && !objPlat.rom;
		blnTwo = (blnDevice || blnMakeDevice) && !objPlat.rom && !blnM68k && !blnM65 && (arrSafeAreasS.length > 0) && (blnNeedVis || (arrSafeBlocks.length > 0));
		blnAssertVis = blnNeedVis && !blnTwo;
		blnLazySafe = !blnTwo && (arrSafeBlocks.length > 0);
		blnGuards = (arrHoles.length > 0) || (arrSafeBlocks.length > 0) || blnTwo;
		if (blnTwo)
		{
			arrSafeAreasS.forEach(function(objA_a)
			{
				if (objA_a.s < intOrg)
				{
					arrErrors.push({ file: objA_a.file, line: objA_a.line, msg: 'Option Memory Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ' starts below the program (its org is ' + hex4(intOrg) + '): what goes there would not be in the file' });
				}
			});
			(function()
			{
				var intFrom = arrIn.indexOf(strFrom);
				var intEnd = -1;
				var arrParts = [];
				var intI2 = 0;
				var blnLib2 = false;
				var intCut = -1;
				var arrHead = [];
				var arrVis = [];
				var arrRest = [];
				var arrLibHdr = [];
				var notHdr = function(strL_a) { return !blnNeedVis || !/^; Keyword library \(/.test(strL_a); };

				for (intI2 = intFrom + 1; intI2 < arrIn.length; intI2++)
				{
					if (/^ntc_end:/.test(arrIn[intI2])) { intEnd = intI2; break; }
				}
				if ((intFrom < 0) || (intEnd < 0))
				{
					blnTwo = false;
					blnLazySafe = (arrSafeBlocks.length > 0);
					blnAssertVis = blnNeedVis;
					return;
				}
				// the cuts, as guard() sees them: a part is from one cut to the next
				for (intI2 = intFrom + 1; intI2 < intEnd; intI2++)
				{
					if (/^; Keyword library \(/.test(arrIn[intI2])) { blnLib2 = true; }
					if (/^;## /.test(arrIn[intI2]) || (!blnLib2 && isCut(arrIn, intI2)))
					{
						if (intCut >= 0) { arrParts.push({ s: intCut, e: intI2 }); }
						intCut = intI2;
					}
				}
				if (intCut >= 0) { arrParts.push({ s: intCut, e: intEnd }); }
				arrHead = arrIn.slice(intFrom + 1, arrParts.length ? arrParts[0].s : intEnd);
				arrSafeBlocks.forEach(function(objB_a)
				{
					arrVis.push('; @@npart Option Class Safe: ' + objB_a.name + '@@');
					// (its own heading is not a cut here: the block is one part, under its name)
					arrVis = arrVis.concat(objB_a.lines.filter(function(strL_a) { return strL_a !== '; ============================================================'; }));
				});
				arrParts.forEach(function(objP_a)
				{
					var arrLines = arrIn.slice(objP_a.s, objP_a.e);

					if (blnNeedVis && !partUnderPagedIn(arrIn, objP_a.s)) { arrVis = arrVis.concat(arrLines); } else { arrRest = arrRest.concat(arrLines); }
				});
				// the "; Keyword library (" line turns the ; ==== cuts off from where it stands (the
				// library's own ; ==== headings are not parts): when the library has moved, it goes
				// last, so every part still gets its guard
				if (blnNeedVis)
				{
					arrLibHdr = arrVis.concat(arrRest).filter(function(strL_a) { return /^; Keyword library \(/.test(strL_a); });
				}
				arrIn = arrIn.slice(0, intFrom + 1).concat(arrHead.filter(notHdr), ['; @@safe@@'], arrVis.filter(notHdr), ['; @@fill@@'], arrRest.filter(notHdr), arrLibHdr, arrIn.slice(intEnd));
				arrSafeBlocks = [];
			})();
		}
		// a jr from one part to another may end up across a hole: those become jp
		(function()
		{
			var objLabPart = {};
			var arrPart = [];
			var intP = 0;
			var blnIn2 = false;
			var blnLib2 = false;

			if (!blnGuards)
			{
				return;
			}
			arrIn.forEach(function(strL_a, intI_a)
			{
				var arrM = null;

				if (strL_a === strFrom) { blnIn2 = true; }
				if (/^ntc_end:/.test(strL_a)) { blnIn2 = false; }
				if (blnIn2)
				{
					if (/^; Keyword library \(/.test(strL_a)) { blnLib2 = true; }
					if (/^; @@npart /.test(strL_a) || /^;## /.test(strL_a) || (!blnLib2 && isCut(arrIn, intI_a)))
					{
						intP++;
					}
					arrM = strL_a.match(/^([A-Za-z_][\w.]*):?(\s|$)/);
					if (arrM && !/^\s*(equ|=)\b/i.test(strL_a.substr(arrM[1].length + 1).replace(/^:/, '')))
					{
						objLabPart[arrM[1]] = intP;
					}
				}
				arrPart.push(blnIn2 ? intP : -1);
			});
			arrIn = arrIn.map(function(strL_a, intI_a)
			{
				var arrM = strL_a.match(/^(\s*(?:[A-Za-z_]\w*:?)?\s+)jr(\s+(?:(?:nz|z|nc|c)\s*,\s*)?)([A-Za-z_]\w*)\s*(;.*)?$/i);

				if ((arrPart[intI_a] < 0) || !arrM || (objLabPart[arrM[3]] === undefined) || (objLabPart[arrM[3]] === arrPart[intI_a]))
				{
					return strL_a;
				}
				return arrM[1] + 'jp' + arrM[2] + arrM[3] + '\t\t; (jr: another part, maybe across Option Memory Reserved)';
			});
		})();
		// a cut between parts: a three-line ; ==== / title / ; ==== heading, or the Jump stubs' two-line
		// one (its title's comment lines follow it: the stubs are a part of their own, never a thread's
		// tail - they are called from pages)
		function isCut(arrL_a, intAt_a)
		{
			if (arrL_a[intAt_a] !== '; ============================================================')
			{
				return false;
			}
			return (arrL_a[intAt_a + 2] === '; ============================================================') || /^; Jump stubs\b/.test(String(arrL_a[intAt_a + 1] || ''));
		}
		// the part after a cut: may it sit under a Paged range? Only a procedure's thread (page 0
		// code) that no page calls, and the main thread. The title is the line after the cut's
		// first ; ==== line; the body label is the first p_ label in the part.
		function partUnderPaged(intAt_a)
		{
			return partUnderPagedIn(arrIn, intAt_a);
		}
		function partUnderPagedIn(arrL_a, intAt_a)
		{
			var arrIn = arrL_a;
			var strTitle = String(arrIn[intAt_a + 1] || '');
			var intJ = 0;
			var arrM = null;

			if (/^;## /.test(String(arrIn[intAt_a] || '')))
			{
				return false;			// a library section
			}
			if (strTitle === '; Main Thread')
			{
				return true;
			}
			if (!/^; (sub|function|prop\w*) \S+( \((normal|turbo) mode\))?$/.test(strTitle))
			{
				return false;
			}
			for (intJ = intAt_a + 3; intJ < arrIn.length; intJ++)
			{
				if (isCut(arrIn, intJ) || /^;## /.test(arrIn[intJ]) || /^ntc_end:/.test(arrIn[intJ]))
				{
					break;
				}
				arrM = arrIn[intJ].match(/^(p_\w+):/);
				if (arrM && !/_rs$/.test(arrM[1]))		// (not the position word in front of the body: Option CompactCalls)
				{
					return !objPinned[arrM[1]];
				}
			}
			return true;
		}
		// round one hole when strCond_a holds (the assembler decides): ZeroFill pads to its end;
		// Skip packs on (DISP: the code is assembled for above the gap, put in the file here, and
		// ntc_skN_psd notes where - the mover reads it through ntc_skN_ps, defined once at the end)
		function holeRound(objH_a, strCond_a)
		{
			arrOut.push(strIndentG + 'IF ' + strCond_a + '\t; fwdref-ok');
			if ((arrWinData.length > 0) && (objH_a.kind === 'r') && (objH_a.s <= 0x4000) && (objH_a.e >= 0x8000))
			{
				arrOut.push(strIndentG + 'ds #4000 - $\t\t; the window data (; @window), from #4000');
				arrOut.push(strIndentG + 'ntc_windata');
				arrOut.push(strIndentG + 'ASSERT $ <= ' + objH_a.e + ', "the window data (; @window) must fit in the window"');
			}
			if (objH_a.e >= 0x10000)
			{
				// the top of memory: nothing fits past it - no padding (it would write past
				// #FFFF: a second error on zxn), the assert says what happened
				arrOut.push(strIndentG + 'ASSERT ntc_oom, "out of memory: the program does not fit below ' + hex4(objH_a.s) + ' (' + ((objH_a.kind === 'p') ? 'Option Memory Paged' : 'Option Memory Reserved') + ' ' + hex4(objH_a.s) + '-' + hex4(objH_a.e - 1) + ' is the top of memory)"');
				arrOut.push('ntc_oom = 1\t\t; (said once: the parts after this one reach it too)');
			}
			else
			{
				arrOut.push(strIndentG + 'ds ' + objH_a.e + ' - $\t\t; ' + ((objH_a.kind === 'p') ? 'Option Memory Paged' : 'Option Memory Reserved') + ' ' + hex4(objH_a.s) + '-' + hex4(objH_a.e - 1) + ': round it');
			}
			arrOut.push(strIndentG + 'ENDIF');
		}
		// the safe blocks' placement at a Safe range, the first time the fill reaches it: pad up
		// to its start (round the holes on the way), then each block not yet placed that fits goes
		// in, in source order (first fit over the ranges, in address order)
		function safePlace(objA_a)
		{
			arrOut.push(strIndentG + 'IF ntc_sa' + objA_a.n + '_o == 0\t\t; Option Memory Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': the safe classes\' code first, the fill goes on after it');
			arrOut.push('ntc_sa' + objA_a.n + '_o = 1');
			arrHoles.forEach(function(objH_a)
			{
				if (objH_a.e <= objA_a.s)
				{
					holeRound(objH_a, '$ < ' + objH_a.e);
				}
			});
			arrOut.push(strIndentG + 'IF $ < ' + objA_a.s);
			arrOut.push(strIndentG + 'ds ' + objA_a.s + ' - $');
			arrOut.push(strIndentG + 'ENDIF');
			arrOut.push('ntc_sa' + objA_a.n + '_sd = $');
			arrSafeBlocks.forEach(function(objB_a)
			{
				arrOut.push(strIndentG + 'IF (ntc_sf' + objB_a.n + '_p == 0) && ($ + ntc_sf' + objB_a.n + '_e - ntc_sf' + objB_a.n + '_s <= ' + objA_a.e + ')\t; fwdref-ok');
				arrOut.push('ntc_sf' + objB_a.n + '_p = ' + objA_a.n);
				arrOut.push(strIndentG + 'ntc_sf' + objB_a.n);
				arrOut.push(strIndentG + 'ENDIF');
			});
			arrOut.push('ntc_sa' + objA_a.n + '_ed = $');
			arrOut.push(strIndentG + 'ENDIF');
		}
		// a guard between two parts: round each hole the next part may not enter when it would
		// reach into it (its size from the assembler's earlier pass); open each Safe range the
		// next part reaches or would cross into (major cuts only: not between single strings or
		// variables, which are never safe code and have the holes' guards of their own)
		function closePart()
		{
			var strLab = 'ntc_rg' + intK;

			if (!blnOpen)
			{
				return;
			}
			blnOpen = false;
			arrOut.push(strLab + '_e:');
			if (strPhase === 'n')
			{
				arrSafeAreasS.forEach(function(objA_a)
				{
					arrOut.push(strIndentG + 'IF ntc_pl == ' + objA_a.n);
					arrOut.push('ntc_sa' + objA_a.n + '_ed = $');
					arrOut.push(strIndentG + 'ENDIF');
				});
			}
			if (blnAssertVis && blnPrevVis)
			{
				arrHoles.forEach(function(objH_a)
				{
					if (objH_a.kind !== 'p')
					{
						return;
					}
					arrOut.push(strIndentG + 'IF (ntc_vis == 0) && (' + strLab + '_e > ' + strLab + ') && (' + strLab + ' < ' + objH_a.e + ') && (' + strLab + '_e > ' + objH_a.s + ')');
					arrOut.push('ntc_vis = 1');
					arrOut.push(strIndentG + 'ASSERT 0, "' + strPrevTitle + ' must stay in sight while a page is in, and it is in the Paged range ' + hex4(objH_a.s) + '-' + hex4(objH_a.e - 1) + ': give the program safe memory for it (Option Memory Safe start, size) - docs/memory-map.md"');
					arrOut.push(strIndentG + 'ENDIF');
				});
			}
		}
		function partTitle(intAt_a)
		{
			var strL = String(arrIn[intAt_a] || '');
			var arrM = strL.match(/^; @@npart (.*)@@$/);

			if (arrM)
			{
				return arrM[1];
			}
			if (/^;## /.test(strL))
			{
				return 'the library\'s ' + strL.replace(/^;##\s*/, '').split(/\s+/)[0].replace(/"/g, '\'');
			}
			return String(arrIn[intAt_a + 1] || '').replace(/^;\s*/, '').replace(/"/g, '\'');
		}
		function guard(blnMajor_a, blnUnderPaged_a, strTitle_a)
		{
			var strSize = '';
			var arrObs = [];

			closePart();
			intK++;
			strSize = 'ntc_rg' + intK + '_e - ntc_rg' + intK;
			blnPrevVis = !blnUnderPaged_a;
			strPrevTitle = String(strTitle_a || 'a part');
			if (strPhase === 'n')
			{
				// safe memory: the first Safe range with the room (ntc_saN_ed: how far it is used)
				arrOut.push('ntc_pl = 0');
				arrSafeAreasS.forEach(function(objA_a)
				{
					arrOut.push(strIndentG + 'IF (ntc_pl == 0) && (ntc_sa' + objA_a.n + '_ed + ' + strSize + ' <= ' + objA_a.e + ')\t; fwdref-ok');
					arrOut.push('ntc_pl = ' + objA_a.n);
					arrOut.push(strIndentG + 'org ntc_sa' + objA_a.n + '_ed');
					arrOut.push(strIndentG + 'ENDIF');
				});
				arrOut.push(strIndentG + 'IF (ntc_pl == 0) && (ntc_oos == 0)');
				arrOut.push('ntc_oos = 1');
				arrOut.push(strIndentG + 'ASSERT 0, "' + strPrevTitle + ' fits in no Option Memory Safe range (' + arrSafeAreasS.map(function(objA_a) { return hex4(objA_a.s) + '-' + hex4(objA_a.e - 1); }).join(', ') + ') - make one bigger, or add one"');
				arrOut.push(strIndentG + 'ENDIF');
			}
			else
			{
				if (blnMajor_a && blnLazySafe)
				{
					arrSafeAreasS.forEach(function(objA_a)
					{
						arrOut.push(strIndentG + 'IF (ntc_sa' + objA_a.n + '_o == 0) && (' + arrSafeBlocks.map(function(objB_a) { return '(ntc_sf' + objB_a.n + '_p == 0)'; }).join(' || ') + ') && ($ < ' + objA_a.e + ') && (' + strSize + ' + $ > ' + objA_a.s + ')\t; fwdref-ok');
						safePlace(objA_a);
						arrOut.push(strIndentG + 'ENDIF');
					});
				}
				// the fill: round each Reserved range, and over the used part of each Safe range,
				// lowest first. A Paged range that code may sit under is not in the way: what must
				// stay in sight is in safe memory, or (none given) is checked when its part ends
				arrObs = arrHoles.map(function(objH_a) { return { s: objH_a.s, hole: objH_a }; });
				if (blnTwo)
				{
					arrObs = arrObs.concat(arrSafeAreasS.map(function(objA_a) { return { s: objA_a.s, area: objA_a }; }));
				}
				arrObs.sort(function(a_a, b_a) { return a_a.s - b_a.s; });
				arrObs.forEach(function(objO_a)
				{
					if (objO_a.hole)
					{
						if ((objO_a.hole.kind === 'p') && blnPagedCode && (blnUnderPaged_a || !objPlat.rom))
						{
							// (20261208-2: zealos with Option Org &H4020 - the program starts inside the
							// window, so a part that must stay in sight and would land in it goes round
							// it; a part that may sit under it - a thread - stays)
							if (!blnUnderPaged_a && (intOrg >= objO_a.hole.s) && (intOrg < objO_a.hole.e))
							{
								holeRound(objO_a.hole, '($ < ' + objO_a.hole.e + ') && (' + strSize + ' + $ > ' + objO_a.hole.s + ')');
							}
							return;
						}
						holeRound(objO_a.hole, '($ < ' + objO_a.hole.e + ') && (' + strSize + ' + $ > ' + objO_a.hole.s + ')');
						return;
					}
					arrOut.push(strIndentG + 'IF (ntc_sa' + objO_a.area.n + '_ed > ' + objO_a.area.s + ') && ($ < ntc_sa' + objO_a.area.n + '_ed) && (' + strSize + ' + $ > ' + objO_a.area.s + ')\t; fwdref-ok');
					arrOut.push(strIndentG + 'org ntc_sa' + objO_a.area.n + '_ed\t\t; over what is in Option Memory Safe ' + hex4(objO_a.area.s) + '-' + hex4(objO_a.area.e - 1));
					arrOut.push(strIndentG + 'ENDIF');
				});
			}
			arrOut.push('ntc_rg' + intK + ':');
			blnOpen = true;
		}
		// the report: what went where (rule 3 of the map) - DISPLAY lines sjasmplus prints when it
		// assembles (not for vasm: the 68000 and the 45GS02), from the ranges as declared
		function report()
		{
			if (blnM68k || blnM65)
			{
				return;
			}
			arrOut.push(strIndentG + 'DISPLAY "NTC memory: program ", /H, ntc_start, "-", /H, ntc_end - 1, ' + ((arrWinData.length > 0) ? '" (the file: to ", /H, ntc_fileend - 1, ")", ' : '') + '" arrays ", /H, ntc_bss, "-", /H, ntc_free - 1, " stack ' + (objStack ? hex4(objStack.addr) + ' down (Option Stack)' : ((String(objPlat.stack).length > 0) ? String(objPlat.stack) + ' down (the platform\'s)' : 'the caller\'s')) + '"');
			arrReserve.forEach(function(objR_a)
			{
				var objH = arrHoles.filter(function(objH_a) { return (objH_a.kind === 'r') && (objH_a.s <= objR_a.start) && (objH_a.e >= objR_a.start + objR_a.size); })[0] || null;
				var strWhat = 'Reserved' + ' ' + hex4(objR_a.start) + '-' + hex4(objR_a.start + objR_a.size - 1) + (objR_a.plat ? ' (' + objR_a.file + ')' : (objR_a.buffer ? ' (Option Buffer)' : ''));

				if (objH === null)
				{
					arrOut.push(strIndentG + 'DISPLAY "NTC memory: ' + strWhat + ' - at or below the org: the program starts past it"');
				}
				else
				{
					arrOut.push(strIndentG + 'DISPLAY "NTC memory: ' + strWhat + '"');
				}
			});
			arrPaged.forEach(function(objP_a)
			{
				var blnHole = arrHoles.some(function(objH_a) { return (objH_a.kind === 'p') && (objH_a.s >= objP_a.start) && (objH_a.e <= objP_a.start + objP_a.size); });
				var blnRsv = arrReserve.some(function(objR_a) { return (objR_a.start <= objP_a.start) && (objR_a.start + objR_a.size >= objP_a.start + objP_a.size); });

				arrOut.push(strIndentG + 'DISPLAY "NTC memory: Paged ' + hex4(objP_a.start) + '-' + hex4(objP_a.start + objP_a.size - 1) + ((objPageWindow && (objPageWindow.start === objP_a.start)) ? (((objOptions.platform === 'zxn') && (objPageWindow.startbank >= 2)) ? ' from Next bank ' : ' from bank ') + objPageWindow.startbank : '') + ' - ' + (blnRsv ? 'Reserved too: nothing under it' : (blnHole ? strPagedWhy : 'at or below the org: the program starts in it')) + '"');
			});
			arrSafeAreasS.forEach(function(objA_a)
			{
				if (blnTwo)
				{
					arrOut.push(strIndentG + 'IF ntc_sa' + objA_a.n + '_ed > ' + objA_a.s);
					arrOut.push(strIndentG + 'DISPLAY "NTC memory: Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': used to ", /H, ntc_sa' + objA_a.n + '_ed - 1, ", the rest of it ordinary memory"');
					arrOut.push(strIndentG + 'ELSE');
					arrOut.push(strIndentG + 'DISPLAY "NTC memory: Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': nothing needed it - ordinary memory"');
					arrOut.push(strIndentG + 'ENDIF');
					return;
				}
				if (arrSafeBlocks.length === 0)
				{
					arrOut.push(strIndentG + 'DISPLAY "NTC memory: Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': no safe classes (Option Class Safe) - ordinary memory"');
					return;
				}
				arrOut.push(strIndentG + 'IF ntc_sa' + objA_a.n + '_o');
				arrOut.push(strIndentG + 'DISPLAY "NTC memory: Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': safe code ", /H, ntc_sa' + objA_a.n + '_sd, "-", /H, ntc_sa' + objA_a.n + '_ed - 1, ", the rest filled on"');
				arrOut.push(strIndentG + 'ELSE');
				arrOut.push(strIndentG + 'DISPLAY "NTC memory: Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': no safe code in it"');
				arrOut.push(strIndentG + 'ENDIF');
			});
			arrSafeBlocks.forEach(function(objB_a)
			{
				arrOut.push(strIndentG + 'IF ntc_sf' + objB_a.n + '_p != 0');
				arrOut.push(strIndentG + 'DISPLAY "NTC memory:   ' + objB_a.name + ' at ", /H, ntc_sf' + objB_a.n + '_s, ", ", /D, ntc_sf' + objB_a.n + '_e - ntc_sf' + objB_a.n + '_s, " bytes (Safe range ", /D, ntc_sf' + objB_a.n + '_p, ")"');
				arrOut.push(strIndentG + 'ENDIF');
			});
			blnReported = true;
		}
		var blnReported = false;
		// Option WindowFile: the ; @window data, assembled for the window (DISP #4000: its labels
		// are where it runs) but put at the staging address and saved as its own file
		function winFile()
		{
			if (arrWinFile.length === 0)
			{
				return;
			}
			// assembled at #4000 - where it runs, and so its own DISP / ENT stay its own - in another
			// of the device's 16K pages (the CPC device has 8: the program is in 0-3), saved from there
			arrOut.push('');
			arrOut.push('; Option WindowFile: the window data (; @window ... ; @endwindow in #asm) as a file of its own: assembled at #4000 in another page of the assembler\'s memory, saved from there; the program loads it at ' + hex4(objWindowFile.at) + ' and copies it into the window / its page');
			arrOut.push(strIndentG + 'SLOT 1');
			arrOut.push(strIndentG + 'PAGE 4');
			arrOut.push(strIndentG + 'org #4000');
			arrOut.push('ntc_winfile_s:');
			arrOut = arrOut.concat(arrWinFile);
			arrOut.push('ntc_winfile_e:');
			arrOut.push(strIndentG + 'ASSERT $ <= #8000, "the window data (; @window) must fit in the window"');
			arrOut.push(strIndentG + 'ASSERT ' + objWindowFile.at + ' + ntc_winfile_e - ntc_winfile_s <= #10000, "Option WindowFile: the window data does not fit from ' + hex4(objWindowFile.at) + ' to #FFFF"');
			arrOut.push(strIndentG + 'SAVEAMSDOS "' + objWindowFile.file + '", ntc_winfile_s, ntc_winfile_e - ntc_winfile_s, ntc_winfile_s');
			arrOut.push(strIndentG + 'PAGE 1\t\t; (the program\'s own window back in the assembler\'s memory)');
			arrOut.push(strIndentG + 'DISPLAY "NTC memory: window file ' + objWindowFile.file + ': ", /D, ntc_winfile_e - ntc_winfile_s, " bytes, loaded at ' + hex4(objWindowFile.at) + ', its labels #4000-", /H, ntc_winfile_e - 1');
		}
		if (arrWinData.length > 0)
		{
			arrOut.push('; the window data (; @window ... ; @endwindow in #asm): put in the window hole by its guard');
			arrOut.push(strIndentG + 'MACRO ntc_windata');
			arrOut = arrOut.concat(arrWinData);
			arrOut.push(strIndentG + 'ENDM');
		}
		if (blnLazySafe)
		{
			arrOut.push('; the safe classes\' procedures (Option Safe): each a block, placed in the first Option Memory Safe range it fits');
			arrSafeAreasS.forEach(function(objA_a)
			{
				arrOut.push('ntc_sa' + objA_a.n + '_o = 0\t\t; Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': 1 once the fill has opened it (its safe code placed)');
				arrOut.push('ntc_sa' + objA_a.n + '_sd = 0');
				arrOut.push('ntc_sa' + objA_a.n + '_ed = 0');
			});
			arrSafeBlocks.forEach(function(objB_a)
			{
				arrOut.push('ntc_sf' + objB_a.n + '_p = 0\t\t; ' + objB_a.name + ': the Safe range it is in');
				arrOut.push(strIndentG + 'MACRO ntc_sf' + objB_a.n);
				arrOut.push('ntc_sf' + objB_a.n + '_s:');
				arrOut = arrOut.concat(objB_a.lines);
				arrOut.push('ntc_sf' + objB_a.n + '_e:');
				arrOut.push(strIndentG + 'ENDM');
			});
		}
		if (arrHoles.some(function(objH_a) { return objH_a.e >= 0x10000; }))
		{
			arrOut.push('ntc_oom = 0\t\t; 1 = out of memory (the fill reached the top range): said once');
		}
		if (blnTwo && blnMakeDevice)
		{
			arrOut.push(strIndentG + 'DEVICE AMSTRADCPC6128\t\t; (the memory image: saved as NTCIMAGE.BIN at the end)');
		}
		if (blnTwo)
		{
			arrSafeAreasS.forEach(function(objA_a) { arrOut.push('ntc_sa' + objA_a.n + '_ed = ' + objA_a.s + '\t\t; Option Memory Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': used up to here (the rest of it is ordinary memory)'); });
			arrOut.push('ntc_pl = 0\t\t; the Safe range the part in hand went into (0: none had the room)');
			arrOut.push('ntc_oos = 0\t\t; 1 = out of safe memory: said once');
		}
		if (blnAssertVis)
		{
			arrOut.push('ntc_vis = 0\t\t; 1 = a part that must stay in sight is in the Paged range: said once');
		}
		for (intI = 0; intI < arrIn.length; intI++)
		{
			var strL = arrIn[intI];

			if (strL === 'NTC_WINHOLE\tequ @@WINHOLE@@\t\t; 1 = the program is built round an Option Reserve range over the window #4000-#7FFF')
			{
				arrOut.push(strL.replace('@@WINHOLE@@', objWinAny ? '1' : '0'));		// Reserved or Paged over the window: the data and the Memory class's tables are out of it (the library takes the program's free RAM as above it)
				arrOut.push('NTC_WINPAGED\tequ ' + ((objWinAny && (objWinAny.kind === 'p') && blnPagedCode) ? '1' : '0') + '\t\t; 1 = page 0 code may sit under the window (Option Memory Paged, not Reserved): the Memory class never hands out page 1 (main RAM\'s own #4000-#7FFF) when the code reaches past #4000');
				continue;
			}
			if (strL === '@@MEMTAB@@')
			{
				// the Memory class's page tables: after the program - above the window when the
				// program is built round it (or it is Paged: the tables are data) and ends below it
				if (objWinAny)
				{
					arrOut.push(strIndentG + 'IF ntc_free <= ' + objWinAny.e + '\t; fwdref-ok');
					arrOut.push('ntc_memtab\tequ ' + objWinAny.e + '\t\t; the Memory class\'s tables: above the window');
					arrOut.push(strIndentG + 'ELSE');
					arrOut.push('ntc_memtab\tequ ntc_free');
					arrOut.push(strIndentG + 'ENDIF');
				}
				else
				{
					arrOut.push('ntc_memtab\tequ ntc_free\t\t; the Memory class\'s tables');
				}
				continue;
			}
			if (strL === '@@BSS@@')
			{
				// the arrays: after the program, or after the hole they would reach into (data: a
				// Paged range too). Library: ROM: from the start code on, when it is last (it has
				// run by then)
				if (blnRomDrop)
				{
					arrOut.push(strIndentG + 'IF ntc_rj_dropend == ntc_end\t; fwdref-ok');
					arrOut.push('ntc_bssfrom\tequ ntc_rj_drop\t\t; the arrays over the start code (it has run)');
					arrOut.push(strIndentG + 'ELSE');
					arrOut.push('ntc_bssfrom\tequ ntc_end' + (cpmLike() ? ' + 256\t\t; (after the real stack: ntc_cpmstack)' : ''));
					arrOut.push(strIndentG + 'ENDIF');
				}
				else
				{
					arrOut.push('ntc_bssfrom\tequ ntc_end' + (cpmLike() ? ' + 256\t\t; (after the real stack: ntc_cpmstack)' : ''));
				}
				var arrB = [];
				arrHoles.forEach(function(objH_a, intH_a)
				{
					arrB.push(strIndentG + ((intH_a === 0) ? 'IF' : 'ELSEIF') + ' (ntc_bssfrom < ' + objH_a.e + ') && (ntc_bssfrom + ntc_bss_size > ' + objH_a.s + ')\t; fwdref-ok');
					arrB.push('ntc_bss\t\tequ ' + objH_a.e + '\t\t; after ' + ((objH_a.kind === 'p') ? 'Option Memory Paged' : 'Option Memory Reserved') + ' ' + hex4(objH_a.s) + '-' + hex4(objH_a.e - 1));
				});
				if (arrB.length > 0)
				{
					arrOut = arrOut.concat(arrB);
					arrOut.push(strIndentG + 'ELSE');
					arrOut.push('ntc_bss\t\tequ ntc_bssfrom');
					arrOut.push(strIndentG + 'ENDIF');
					if (!blnM68k && !blnM65)
					{
						arrOut.push(strIndentG + 'ASSERT ntc_bss + ntc_bss_size <= #10000, "out of memory: the arrays (after the last Option Memory Reserved / Paged range) do not fit below #10000"\t; fwdref-ok');
					}
				}
				else
				{
					arrOut.push('ntc_bss\t\tequ ntc_bssfrom');
				}
				continue;
			}
			if (blnGuards)
			{
				if (strL === strFrom)
				{
					blnIn = true;		// after the start code's first bytes (the bank switch at #0044)
					arrOut.push(strL);
					continue;
				}
				if (blnIn && (strL === '; @@safe@@'))
				{
					// the safe memory first: each part that must be there, in the first range it fits
					closePart();
					arrOut.push('ntc_fb = $\t\t; the fill starts here, once the safe memory has its parts');
					arrSafeAreasS.forEach(function(objA_a)
					{
						arrOut.push(strIndentG + 'IF ($ > ' + objA_a.s + ') && ($ < ' + objA_a.e + ')');
						arrOut.push('ntc_sa' + objA_a.n + '_ed = $\t\t; (the start code is in this Safe range)');
						arrOut.push(strIndentG + 'ENDIF');
					});
					strPhase = 'n';
					continue;
				}
				if (blnIn && (strL === '; @@fill@@'))
				{
					// the rest: from the bottom, through everything not Reserved and not used safe memory
					closePart();
					arrOut.push(strIndentG + 'org ntc_fb\t\t; the fill: from the bottom');
					strPhase = 'f';
					continue;
				}
				if (/^ntc_end:/.test(strL) && blnIn)
				{
					closePart();
					if (blnTwo)
					{
						// the fill ended below safe memory that is used: the program ends after it
						arrSafeAreasS.forEach(function(objA_a)
						{
							arrOut.push(strIndentG + 'IF (ntc_sa' + objA_a.n + '_ed > ' + objA_a.s + ') && ($ < ntc_sa' + objA_a.n + '_ed)');
							arrOut.push(strIndentG + 'org ntc_sa' + objA_a.n + '_ed\t\t; Option Memory Safe ' + hex4(objA_a.s) + '-' + hex4(objA_a.e - 1) + ': the program ends after what is in it');
							arrOut.push(strIndentG + 'ENDIF');
						});
					}
					strPhase = '';
					if (blnLazySafe)
					{
						// Safe ranges the fill never reached (the program ended below them): their
						// safe code now, BEFORE ntc_end, so it is inside the program image (the saved
						// file and the arrays both run off ntc_end): pad up to each, round the holes
						arrSafeAreasS.forEach(function(objA_a)
						{
							arrOut.push(strIndentG + 'IF ' + arrSafeBlocks.map(function(objB_a) { return '(ntc_sf' + objB_a.n + '_p == 0)'; }).join(' || ') + '\t; (a safe block still unplaced)');
							safePlace(objA_a);
							arrOut.push(strIndentG + 'ENDIF');
						});
						arrSafeBlocks.forEach(function(objB_a)
						{
							arrOut.push(strIndentG + 'ASSERT ntc_sf' + objB_a.n + '_p != 0, "Option Class Safe: ' + objB_a.name + ' fits in no Option Memory Safe range (' + arrSafeAreasS.map(function(objA_a) { return hex4(objA_a.s) + '-' + hex4(objA_a.e - 1); }).join(', ') + ') - enlarge one, or add one"');
						});
					}
					arrOut.push(strL);
					// names that are another label + n (a glyph in the font, fs_buf): after
					// everything, so sjasmplus has their final values by its last pass
					arrOut = arrOut.concat(arrLate);
					if (arrWinData.length > 0)
					{
						// a program that ends below the window (no guard skipped it): the window
						// data after it, still in the file (ntc_fileend), not in the program
						arrOut.push(strIndentG + 'IF $ < #4000\t; fwdref-ok');
						arrOut.push(strIndentG + 'ds #4000 - $\t\t; the window data (; @window), from #4000');
						arrOut.push(strIndentG + 'ntc_windata');
						arrOut.push(strIndentG + 'ASSERT $ <= #8000, "the window data (; @window) must fit in the window"');
						arrOut.push(strIndentG + 'ENDIF');
					}
					if (arrWinData.length > 0)
					{
						arrOut.push('ntc_fileend:\t\t\t; the file ends here (the window data in it)');
					}
					if (blnTwo && blnMakeDevice)
					{
						arrOut.push('ntc_image\tequ 1\t\t; the program is NTCIMAGE.BIN (the memory image), not the bytes in the order assembled');
						arrOut.push(strIndentG + 'SAVEBIN "NTCIMAGE.BIN", ntc_start, ' + ((arrWinData.length > 0) ? 'ntc_fileend' : 'ntc_end') + ' - ntc_start');
					}
					report();
					winFile();
					blnIn = false;
					continue;
				}
				else if (blnIn && /^[a-z_]\w*\s+equ\s+[a-z_]/.test(strL))
				{
					arrLate.push(strL);
					continue;
				}
				else if (blnIn)
				{
					if (/^; Keyword library \(/.test(strL)) { blnLib = true; }
					if (/^; @@npart /.test(strL) || /^;## /.test(strL) || (!blnLib && isCut(arrIn, intI)))
					{
						blnStrs = !blnLib && (arrIn[intI + 1] === '; Strings');
						blnVars = !blnLib && (arrIn[intI + 1] === '; Variables');
						guard(true, partUnderPaged(intI), partTitle(intI));
					}
					else if (blnStrs && /^str\w*:/.test(strL))
					{
						guard(false, false, blnStrs ? 'a string' : 'a variable');	// each string on its own: the strings fill what is left below the hole
					}
					else if (blnVars)
					{
						// each variable on its own too, with a prefix line before it (a string's
						// capacity byte) kept with it
						var blnLabel = /^[A-Za-z_]\w*:/.test(strL);
						var blnPrefix = !blnLabel && /^\s+(db|dw)\b/i.test(strL) && /^[A-Za-z_]\w*:/.test(arrIn[intI + 1] || '');
						var blnAfterPrefix = blnLabel && /^\s+(db|dw)\b/i.test(arrIn[intI - 1] || '') && !/^[A-Za-z_]\w*:/.test(arrIn[intI - 1] || '');
						if (blnPrefix || (blnLabel && !blnAfterPrefix))
						{
							guard(false, false, blnStrs ? 'a string' : 'a variable');
						}
					}
				}
			}
			if ((arrWinData.length > 0) && /^\s+SAVEAMSDOS\s.*,\s*ntc_start,\s*ntc_end - ntc_start,/.test(strL))
			{
				strL = strL.replace('ntc_end - ntc_start', 'ntc_fileend - ntc_start');		// (the window data / the packed file)
			}
			arrOut.push(strL);
			if (/^ntc_end:/.test(strL) && !blnReported)
			{
				report();		// (no holes, no safe code: the plain layout, reported all the same)
				winFile();
			}
		}
		return arrOut.join('\n');
	}

	// highLayout - Option HighCode (cpcfw, built round the window #4000-#7FFF): the program's
	// parts in three places instead of one line from the org:
	//   #0040-#3FFF  the start code, the keyword library's code, the Option Place classes (code
	//                that must be in main RAM whatever is at #C000: a ROM selected there, a bank's
	//                page put there), then as much of the rest as fits
	//   #C000-#FFFF  the rest of the code (the BASIC procedures, other classes' #asm): in the file
	//                at #4000-#7FFF - round the window data, at the same offsets (+#8000) - and
	//                copied up by the start code, which moves the screen to #4000
	//   #8000 on     the variables, strings and the library's data (the firmware and the ROMs read
	//                them: central RAM), code that did not fit up there, then the arrays
	// Each part (a procedure, an #asm block, a library section) goes where it fits, by guards
	// sjasmplus works out (its sizes from the pass before: fwdref-ok)
	function highLayout(strAsm_a)
	{
		var arrIn = strAsm_a.split('\n');
		var arrWinData = [];
		var arrKeep = [];
		var blnWd = false;
		var intWStart = 0x4000;
		var blnWin = arrReserve.concat(arrPaged).some(function(objR_a) { return (objR_a.start <= 0x4000) && (objR_a.start + objR_a.size >= 0x8000); });		// (HighCode: a Paged window is built round too - its screen is there)

		if (!blnWin)
		{
			arrErrors.push({ file: '', line: 0, msg: 'Option HighCode needs the program built round the window (Option Reserve &H4000, &H4000): the code for #C000 is in the file there' });
			return strAsm_a;
		}
		if (objOptions.library === 'rom')
		{
			arrErrors.push({ file: '', line: 0, msg: 'Option HighCode: not with Library: ROM (the keyword ROM is at #C000)' });
			return strAsm_a;
		}
		arrIn.forEach(function(strL_a)
		{
			if (/^\s*;\s*@window\b/i.test(strL_a)) { blnWd = true; return; }
			if (/^\s*;\s*@endwindow\b/i.test(strL_a)) { blnWd = false; return; }
			(blnWd ? arrWinData : arrKeep).push(strL_a);
		});
		arrIn = arrKeep;
		// where the window data starts in the file: its first ds #nnnn - $ (else at #4000)
		arrWinData.some(function(strL_a)
		{
			var arrM = strL_a.match(/^\s+ds\s+#([0-9A-Fa-f]+)\s*-\s*\$/i);

			if (arrM) { intWStart = parseInt(arrM[1], 16); return true; }
			return /^\s+[a-z]/i.test(strL_a.replace(/;.*$/, '')) && !/^\s+(ds|org)\b/i.test(strL_a);
		});
		var strFrom = (arrIn.indexOf('ntc_start2:') >= 0) ? 'ntc_start2:' : 'ntc_start:';
		var intFrom = arrIn.indexOf(strFrom);
		var intEnd = -1;
		var intI = 0;

		for (intI = intFrom; intI < arrIn.length; intI++)
		{
			if (/^ntc_end:/.test(arrIn[intI])) { intEnd = intI; break; }
		}
		if ((intFrom < 0) || (intEnd < 0))
		{
			arrErrors.push({ file: '', line: 0, msg: 'Option HighCode: the program\'s start or end not found (highLayout)' });
			return strAsm_a;
		}
		// the parts: { kind: S start, K library code, P Option Place, M the rest of the code, D data;
		// lines }
		var arrParts = [{ kind: 'S', lines: [], title: 'start' }];
		var objCur = arrParts[0];
		var blnLib = false;
		var blnAsm = false;
		var arrLate = [];
		var objPartOf = {};

		function begin(strKind_a, strTitle_a)
		{
			objCur = { kind: strKind_a, lines: [], title: strTitle_a };
			arrParts.push(objCur);
		}
		for (intI = intFrom; intI < intEnd; intI++)
		{
			var strL = arrIn[intI];
			var arrM = null;
			var blnTriple = !blnLib && (strL === '; ============================================================') && (arrIn[intI + 2] === '; ============================================================') && /^; /.test(arrIn[intI + 1] || '');

			if (/^[a-z_]\w*\s+equ\s+[a-z_]/.test(strL))
			{
				arrLate.push(strL);		// (names that are another label + n: after everything)
				continue;
			}
			if (blnTriple)
			{
				var strT = arrIn[intI + 1];

				blnAsm = false;
				if (/^; Keyword library \(/.test(strT)) { blnLib = true; begin('K', strT); }
				else if (/^; Main Thread\b/.test(strT)) { begin('M', strT); }
				else if (/\((normal|turbo) mode\)\s*$/.test(strT))
				{
					begin('M', strT);
					objCur.proc = true;		// P when its first label is a placed class's (p_class_...)
				}
				else if (/^; Inline assembly\b/.test(strT)) { begin('M', strT); blnAsm = true; }
				else if (/^; (Variables|Strings)\b/.test(strT)) { begin('D', strT); }
				else { begin('M', strT); }
			}
			else if (blnLib && /^;## /.test(strL))
			{
				var arrW = strL.substr(4).split(/\s+/);
				begin((/@data\b/.test(strL) || /^ntc_(d_\w+|data|buf\w*|plat_data)$/.test(arrW[0])) ? 'D' : 'K', strL);
			}
			else if (blnAsm && (arrM = strL.match(/^([A-Za-z_]\w*):\s*;.*?\b([A-Za-z_]\w*)\.(cls|bas) line \d+/i)))
			{
				// each #asm block on its own: its class decides where it goes
				begin(objPlace[arrM[2].toLowerCase()] && /\.cls$/i.test(arrM[2] + '.' + arrM[3]) ? 'P' : 'M', strL);
			}
			if (objCur.proc && !objCur.labelled && (arrM = strL.match(/^p_([a-z0-9]+)_\w+:/)))
			{
				objCur.labelled = true;
				if (objPlace[arrM[1]]) { objCur.kind = 'P'; }
			}
			objCur.lines.push(strL);
		}
		// a jr from one part to another becomes jp (the parts move apart)
		arrParts.forEach(function(objP_a, intP_a)
		{
			objP_a.lines.forEach(function(strL_a)
			{
				var arrM = strL_a.match(/^([A-Za-z_][\w.]*):?(\s|$)/);

				if (arrM && !/^\s*(equ|=|defl)\b/i.test(strL_a.substr(arrM[1].length + 1).replace(/^:/, '')))
				{
					objPartOf[arrM[1]] = intP_a;
				}
			});
		});
		arrParts.forEach(function(objP_a, intP_a)
		{
			objP_a.lines = objP_a.lines.map(function(strL_a)
			{
				var arrM = strL_a.match(/^(\s*(?:[A-Za-z_]\w*:?)?\s+)jr(\s+(?:(?:nz|z|nc|c)\s*,\s*)?)([A-Za-z_]\w*)\s*(;.*)?$/i);

				if (!arrM || (objPartOf[arrM[3]] === undefined) || (objPartOf[arrM[3]] === intP_a))
				{
					return strL_a;
				}
				return arrM[1] + 'jp' + arrM[2] + arrM[3] + '\t\t; (jr: another part - Option HighCode moves them)';
			});
		});
		var arrOut = [];
		var intG = 0;
		var strI = strIndentG;

		if (arrWinData.length > 0)
		{
			arrOut.push('; the window data (; @window ... ; @endwindow in #asm): in the file at its place in the window, by highLayout');
			arrOut.push(strI + 'MACRO ntc_windata');
			arrOut = arrOut.concat(arrWinData);
			arrOut.push(strI + 'ENDM');
		}
		arrIn.slice(0, intFrom).forEach(function(strL_a)
		{
			if (strL_a === 'NTC_WINHOLE\tequ @@WINHOLE@@\t\t; 1 = the program is built round an Option Reserve range over the window #4000-#7FFF') { arrOut.push(strL_a.replace('@@WINHOLE@@', '1')); arrOut.push('NTC_WINPAGED\tequ 0\t\t; (Option HighCode: nothing under the window)'); return; }
			arrOut.push(strL_a);
		});
		function emit(objP_a) { arrOut = arrOut.concat(objP_a.lines); }
		arrParts.filter(function(o_a) { return o_a.kind === 'S'; }).forEach(emit);
		arrOut.push('; ---- Option HighCode: below #4000 - the library\'s code, the Option Place classes');
		arrParts.filter(function(o_a) { return o_a.kind === 'K'; }).forEach(emit);
		arrParts.filter(function(o_a) { return o_a.kind === 'P'; }).forEach(emit);
		// <--- NEW (20261208-6)  Option Buffer with an address under the window (CyborgOS's C0 build: #3F80, 128): the code
		// below #4000 stops under the buffer - it ran on to #3FFF, over it, and the first FileSystem / Memory.Copy
		// call wrote its bytes into the program (CYBC0.BIN hung at the start)
		var strLow = ((intBufAt > 0) && (intBufAt < 0x4000)) ? '#' + intBufAt.toString(16).toUpperCase() : '#4000';
		arrOut.push(strI + 'ASSERT $ <= ' + strLow + ', "Option HighCode: the start code, the library\'s code and the Option Place classes must fit below ' + strLow + '"');   // <--- CHANGED (was #4000)
		arrOut.push('; ---- the rest of the code: below #4000 as far as it goes, then #C000-#FFFF (in the file round the');
		arrOut.push(';      window data, at the same offsets), then from #8000 with the data');
		arrOut.push('ntc_hph\t\tdefl 0\t\t\t; where the code goes now: 0 below #4000, 1 #C000 up to the window data, 2 after it, 3 from #8000');
		arrParts.filter(function(o_a) { return o_a.kind === 'M'; }).forEach(function(objP_a)
		{
			var strS = '(ntc_hg' + intG + '_e - ntc_hg' + intG + ')';

			arrOut.push(strI + 'IF (ntc_hph == 0) && ($ + ' + strS + ' > ' + strLow + ')\t; fwdref-ok');   // <--- CHANGED (was #4000)
			arrOut.push(strI + 'ds #4000 - $');
			arrOut.push(strI + 'DISP #C000');
			arrOut.push('ntc_hph\t\tdefl 1');
			arrOut.push(strI + 'ENDIF');
			arrOut.push(strI + 'IF (ntc_hph == 1) && ($ + ' + strS + ' > #' + (intWStart + 0x8000).toString(16).toUpperCase() + ')\t; fwdref-ok');
			arrOut.push(strI + 'ENT');
			if (arrWinData.length > 0) { arrOut.push(strI + 'ntc_windata'); }
			arrOut.push(strI + 'DISP $ + #8000');
			arrOut.push('ntc_hph\t\tdefl 2');
			arrOut.push(strI + 'ENDIF');
			arrOut.push(strI + 'IF (ntc_hph == 2) && ($ + ' + strS + ' > #10000)\t; fwdref-ok');
			arrOut.push(strI + 'ENT');
			arrOut.push(strI + 'ds #8000 - $');
			arrOut.push('ntc_hph\t\tdefl 3');
			arrOut.push(strI + 'ENDIF');
			arrOut.push('ntc_hg' + intG + ':');
			emit(objP_a);
			arrOut.push('ntc_hg' + intG + '_e:');
			intG++;
		});
		arrOut.push(strI + 'IF ntc_hph == 0');
		arrOut.push(strI + 'IF $ < #4000');
		arrOut.push(strI + 'ds #4000 - $');
		arrOut.push(strI + 'ENDIF');
		if (arrWinData.length > 0) { arrOut.push(strI + 'ntc_windata'); }
		arrOut.push(strI + 'ELSEIF ntc_hph == 1');
		arrOut.push(strI + 'ENT');
		if (arrWinData.length > 0) { arrOut.push(strI + 'ntc_windata'); }
		arrOut.push(strI + 'ELSEIF ntc_hph == 2');
		arrOut.push(strI + 'ENT');
		arrOut.push(strI + 'ENDIF');
		arrOut.push(strI + 'ASSERT $ <= #8000 || ntc_hph == 3, "Option HighCode: the window data and the code for #C000 must fit in the file\'s #4000-#7FFF"');
		arrOut.push(strI + 'IF $ < #8000');
		arrOut.push(strI + 'ds #8000 - $');
		arrOut.push(strI + 'ENDIF');
		arrOut.push('ntc_hiph\tequ ntc_hph\t\t; (where the code ended: 3 = it reached the data from #8000)');
		arrOut.push('; ---- from #8000: the variables, strings and the library\'s data');
		arrParts.filter(function(o_a) { return o_a.kind === 'D'; }).forEach(emit);
		arrIn.slice(intEnd).forEach(function(strL_a, intK_a)
		{
			if (strL_a === '@@MEMTAB@@')
			{
				arrOut.push('ntc_memtab\tequ ntc_free\t\t; the Memory class\'s tables');
				return;
			}
			if (strL_a === '@@BSS@@')
			{
				arrOut.push('ntc_bssfrom\tequ ntc_end' + (cpmLike() ? ' + 256\t\t; (after the real stack: ntc_cpmstack)' : ''));
				arrOut.push('ntc_bss\t\tequ ntc_bssfrom');
				return;
			}
			if (/^\s+SAVEAMSDOS\s.*,\s*ntc_start,\s*ntc_end - ntc_start,/.test(strL_a))
			{
				strL_a = strL_a.replace('ntc_end - ntc_start', 'ntc_fileend - ntc_start');
			}
			arrOut.push(strL_a);
			if (intK_a === 0)
			{
				arrOut = arrOut.concat(arrLate);
				arrOut.push('ntc_fileend:\t\t\t; the file ends here');
			}
		});
		return arrOut.join('\n');
	}

	// irqRate - the platform's interrupts a second (;@irqrate: 300 on the CPC and the Next,
	// a frame's on msx and sc3000): Option Class Interrupt's rates count in them
	function irqRate()
	{
		return parseInt(objPlat.irqrate, 10) || 300;
	}

	// romHead - a cartridge ROM's start: the platform's section ntc_plat_romhead, at the org (the
	// MSX's "AB" header, the SC-3000's restart vectors); it goes on to ntc_start
	// after linking: the Next's bank switch glue at #0040 (CyborgOS's: ;@@bkglue{ ... }) stays
	// only when something in the program uses it (the hypervisor's #asm: ntc_bk_sp, ntc_bk_out
	// ...), else it goes (a Next program that isn't CyborgOS). The CPC's (14 bytes) always stays:
	// without it a cpcfw Library: ROM test (irqfar, a set of 4 ROMs) crashed - see todo.md.
	// NTC_ZXIRQ (zxn) is 1 when the interrupt handler is in the program (normal mode) - Frame's
	// catch-up of lost ticks is built only then
	function linkTidy(strAsm_a)
	{
		var arrL = strAsm_a.split('\n');
		var intA = arrL.indexOf(';@@bkglue{');
		var intB = arrL.indexOf(';@@bkglue}');
		var strRest = '';

		if ((intA >= 0) && (intB > intA))
		{
			strRest = arrL.slice(0, intA).concat(arrL.slice(intB + 1)).map(function(strL_a) { return strL_a.replace(/;.*$/, ''); }).join('\n');
			if (/\bntc_bk_(sp|out|land|recv|svd|svh|hpg)\b/.test(strRest))
			{
				arrL.splice(intB, 1);
				arrL.splice(intA, 1);
			}
			else
			{
				arrL.splice(intA, intB - intA + 1);
			}
		}
		strAsm_a = arrL.join('\n');
		return strAsm_a.replace('@@ZXIRQ@@', /^ntc_irq:/m.test(strAsm_a) ? '1' : '0');
	}

	function romHead()
	{
		var arrOut = ['; ============================================================', '; Platform start code (the platform\'s ntc_plat_romhead) - at the org, on to ntc_start', '; ============================================================'];
		var blnIn = false;

		String(platformText() || '').split(/\r?\n/).forEach(function(strLine_a)
		{
			if (/^;## /.test(strLine_a))
			{
				blnIn = /^;##\s+ntc_plat_romhead\b/.test(strLine_a);
			}
			else if (blnIn)
			{
				arrOut.push(strLine_a);
			}
		});
		return arrOut.join('\n');
	}

	// romTail - a cartridge ROM: checked against the ROM's room and RAM, then padded to the
	// smallest of the platform's sizes (;@romsizes, in K) it fits in
	function romTail()
	{
		var arrRom = String(objPlat.rom).split(/\s+/);
		var arrSizes = String(objPlat.romsizes || '16 32').split(/\s+/).map(function(str_a) { return parseInt(str_a, 10) * 1024; });
		var arrOut = ['', '; ROM: the cartridge, padded to its size'];

		arrOut.push(strIndentG + 'ASSERT ntc_end <= ' + arrRom[1] + ', "the program does not fit in the cartridge ROM (' + arrRom[0] + ' - ' + arrRom[1] + ')"');
		arrOut.push(strIndentG + 'ASSERT ntc_rbss_end <= ' + (objPlat.ramtop || objPlat.stack) + ' - 128, "the variables do not fit in RAM (' + objPlat.ram + ' up to ' + (objPlat.ramtop || objPlat.stack) + ', less 128 bytes of stack)"');
		arrSizes.forEach(function(intSize_a, intI_a)
		{
			arrOut.push(strIndentG + ((intI_a === 0) ? 'IF' : 'ELSEIF') + ' ntc_end <= ' + arrRom[0] + ' + ' + intSize_a);
			arrOut.push(strIndentG + 'ds ' + arrRom[0] + ' + ' + intSize_a + ' - $, #FF\t\t; ' + (intSize_a / 1024) + 'K');
		});
		arrOut.push(strIndentG + 'ENDIF');
		return arrOut.join('\n');
	}

	// romLayout - a program in a cartridge ROM (the platform's ;@rom start end, ;@ram org:
	// msx, sc3000). The code, the threads, the strings and the numbers stay in the ROM where
	// they were built; what the program writes goes to RAM: the Variables part, the library's
	// variables (a label with data after it; @data sections), the sections that run from RAM
	// (@romram, whole) and the data of the #asm blocks. Those lines move into an image built
	// for RAM (DISP ;@ram) at the end of the ROM, which the start code copies to RAM; a
	// variable that is only ds (no value) takes no ROM: it is an equ after the image, and the
	// start code clears it. Unlabelled data straight after code is code (inline opcodes) and
	// stays. ;@const on a label's line keeps that data in the ROM (a table nothing writes).
	// IF / ELSE / ENDIF lines go to every part, so each part's conditions stay matched
	function romLayout(strAsm_a)
	{
		var arrIn = strAsm_a.split('\n');
		var intS = arrIn.indexOf('ntc_start:');
		var intE = -1;
		var arrRom = [];
		var arrRam = [];
		var arrBss = [];
		var arrPend = [];		// labels on their own lines: the next line decides where they go
		var arrPrefix = [];		// unlabelled data after a ds variable: the next variable's (a capacity byte)
		var strMode = 'rom';	// rom: all stays; ram: all moves; mixed: by the rules above; romram: the whole section moves
		var objItem = null;		// the variable being moved: { bss, lines }
		var blnLib = false;
		var blnConstRun = false;	// in a ;@const table: its unlabelled lines stay in the ROM
		var intI = 0;
		var strL = '';

		for (intI = intS + 1; intI < arrIn.length; intI++)
		{
			if (/^ntc_end:/.test(arrIn[intI]))
			{
				intE = intI;
				break;
			}
		}
		if ((intS < 0) || (intE < 0))
		{
			return strAsm_a;
		}
		function flushItem()
		{
			if (objItem === null)
			{
				return;
			}
			if (arrPrefix.length > 0)
			{
				objItem.lines = objItem.lines.concat(arrPrefix);		// no variable followed: they stay with this one
				objItem.bss = false;
				arrPrefix = [];
			}
			if (objItem.bss)
			{
				objItem.lines.forEach(function(strI_a)
				{
					var strC = strI_a.replace(/;.*$/, '');
					var arrLab = strC.match(/^([A-Za-z_]\w*):?/);
					var arrDs = strC.replace(/^[A-Za-z_]\w*:?/, '').match(/^\s*(?:ds|defs)\s+([^,]+?)\s*(?:,\s*0\s*)?$/i);

					if (arrLab)
					{
						arrBss.push(arrLab[1] + '\t\tequ ntc_rbss_p');
					}
					if (arrDs)
					{
						arrBss.push('ntc_rbss_p\t= ntc_rbss_p + (' + arrDs[1] + ')');
					}
				});
			}
			else
			{
				arrRam.push.apply(arrRam, objItem.lines);
			}
			objItem = null;
		}
		function flushPend(arrTo_a)
		{
			arrTo_a.push.apply(arrTo_a, arrPend);
			arrPend = [];
		}
		function toAll(strLine_a)
		{
			flushItem();
			flushPend(arrRom);
			arrRom.push(strLine_a);
			arrRam.push(strLine_a);
			arrBss.push(strLine_a);
		}
		for (intI = intS; intI < intE; intI++)
		{
			strL = arrIn[intI];
			var strCode = strL.replace(/"[^"]*"|'[^']'/g, '""').replace(/;.*$/, '');
			var arrLabel = strCode.match(/^([A-Za-z_][\w.]*):?(\s+(.*))?$/);
			var strBody = arrLabel ? String(arrLabel[3] || '').trim() : strCode.trim();
			var blnData = /^(db|dw|ds|defb|defw|defs|dm|byte|word)\b/i.test(strBody);
			var blnDs = /^(ds|defs)\s+[^,]+(,\s*0\s*)?$/i.test(strBody);
			var blnConst = /;\s*@const\b/i.test(strL);

			// the parts: a ; ==== block's title before the library, a ;## section in it
			if (!blnLib && (strL === '; ============================================================') && (arrIn[intI + 2] === '; ============================================================'))
			{
				flushItem();
				flushPend(arrRom);
				if (/^; Keyword library \(/.test(arrIn[intI + 1]))
				{
					blnLib = true;
				}
				strMode = (arrIn[intI + 1] === '; Variables') ? 'ram' : (/^; Inline assembly/.test(arrIn[intI + 1]) ? 'mixed' : 'rom');
				arrRom.push(strL);
				continue;
			}
			if (!blnLib && /^; numbers passed by address/.test(strL))
			{
				flushItem();
				flushPend(arrRam);
				strMode = 'rom';
				arrRom.push(strL);
				continue;
			}
			if (blnLib && /^;## /.test(strL))
			{
				blnConstRun = false;
				flushItem();
				flushPend(arrRom);
				strMode = /\s@romram\b/.test(strL) ? 'romram' : (/\s@data\b/.test(strL) ? 'ram' : (/\s@const\b/.test(strL) ? 'rom' : 'mixed'));
				(((strMode === 'romram') || (strMode === 'ram')) ? arrRam : arrRom).push(strL);
				continue;
			}
			if (/^\s*(IF|IFDEF|IFNDEF|IFUSED|IFNUSED|ELSE|ELSEIF|ENDIF)\b/i.test(strCode))
			{
				toAll(strL);
				continue;
			}
			if (strCode.trim().length === 0)
			{
				((objItem !== null) ? objItem.lines : (((strMode === 'ram') || (strMode === 'romram')) ? arrRam : arrRom)).push(strL);
				continue;
			}
			if (strMode === 'rom')
			{
				arrRom.push(strL);
				continue;
			}
			if (strMode === 'romram')
			{
				arrRam.push(strL);
				continue;
			}
			if (arrLabel && /^(equ|=|defl)\b/i.test(strBody))
			{
				flushItem();
				flushPend(arrRom);
				arrRom.push(strL);
				continue;
			}
			if (/^\s*(ASSERT|DISPLAY|DEFINE)\b/i.test(strCode))
			{
				arrRom.push(strL);
				continue;
			}
			if (arrLabel && (strBody.length === 0))
			{
				arrPend.push(strL);
				continue;
			}
			if (blnData && !arrLabel && (arrPend.length === 0) && blnConstRun)
			{
				arrRom.push(strL);		// the rest of a table kept in the ROM (;@const)
				continue;
			}
			blnConstRun = false;
			if (blnData && !arrLabel && (arrPend.length === 0) && /^[A-Za-z_]\w*:?\s+(db|dw|ds|defb|defw|defs)\b/i.test(arrIn[intI + 1] || ''))
			{
				flushItem();
				arrPrefix.push(strL);		// just before a variable: its own (a capacity byte)
				continue;
			}
			if (blnData && (arrLabel || (arrPend.length > 0)))
			{
				// a variable starts (labels alone just before it are its other names)
				var arrBefore = arrPrefix;

				arrPrefix = [];
				flushItem();
				if (blnConst || (/@const/.test(arrPend.join(' '))))
				{
					flushPend(arrRom);
					arrRom.push.apply(arrRom, arrBefore);
					arrRom.push(strL);
					blnConstRun = true;
					continue;
				}
				objItem = { bss: blnDs && (arrBefore.length === 0), lines: arrBefore.concat(arrPend) };
				arrPend = [];
				objItem.lines.push(strL);
				continue;
			}
			if (blnData && (objItem !== null))
			{
				if (objItem.bss && !blnDs)
				{
					arrPrefix.push(strL);		// after a buffer: the next variable's, or this one's
					continue;
				}
				if (arrPrefix.length > 0)
				{
					objItem.lines = objItem.lines.concat(arrPrefix);
					arrPrefix = [];
				}
				objItem.bss = objItem.bss && blnDs;
				objItem.lines.push(strL);
				continue;
			}
			if (blnData && (strMode === 'ram'))
			{
				arrPrefix.push(strL);		// a first, unlabelled data line: the next variable's (a capacity byte)
				continue;
			}
			// code (or unlabelled data straight after code: inline opcodes)
			if (strMode === 'ram')
			{
				flushItem();
				flushPend(arrRam);
				arrRam.push.apply(arrRam, arrPrefix);
				arrPrefix = [];
				arrRam.push(strL);
				continue;
			}
			flushItem();
			arrRom.push.apply(arrRom, arrPrefix);
			arrPrefix = [];
			flushPend(arrRom);
			arrRom.push(strL);
		}
		flushItem();
		flushPend(arrRom);
		arrRom.push.apply(arrRom, arrPrefix);
		return arrIn.slice(0, intS).concat(arrRom, [
			'',
			'; ============================================================',
			'; RAM image: the variables and the code that runs from RAM, built for ' + objPlat.ram + ',',
			'; copied there by the start code. Then the variables with no value (cleared)',
			'; ============================================================',
			'ntc_rimg:',
			strIndentG + 'DISP ' + objPlat.ram,
			'ntc_rimg_ram:'
		], arrRam, [
			'ntc_rimg_rend:',
			strIndentG + 'ENT',
			'ntc_rimg_end:',
			'ntc_rbss_p\t= ntc_rimg_rend'
		], arrBss, [
			'ntc_rbss_end\tequ ntc_rbss_p',
			''
		], arrIn.slice(intE)).join('\n').replace(/^ntc_bssfrom\tequ ntc_end\b/m, 'ntc_bssfrom\tequ ntc_rbss_end\t\t; (ROM: the arrays go after the RAM variables)');
	}

	// gfxHighCopy - CP/M: the Graphics line loop (ntc_gfx from ; >gfxhi to ; <gfxhi)
	// again, assembled for GFH_AT (#C000, common memory on CP/M Plus) with its labels
	// gfx_ renamed gfh_; gfx_cpmver copies it there (CP/M Plus draws from there in C1)
	function gfxHighCopy(arrLines_a)
	{
		var arrOut = [';## ntc_gfx (CP/M Plus copy, for GFH_AT)', 'GFH_AT\tequ #C000', 'gfh_src:', '\t\t\tDISP GFH_AT', 'gfh_start:'];
		var blnIn = false;

		arrLines_a.forEach(function(strLine_a)
		{
			if (/^;\s*>gfxhi/.test(strLine_a)) { blnIn = true; return; }
			if (/^;\s*<gfxhi/.test(strLine_a)) { blnIn = false; return; }
			if (blnIn)
			{
				arrOut.push(strLine_a.replace(/\bgfx_/g, 'gfh_'));
			}
		});
		arrOut.push('gfh_end:');
		arrOut.push('\t\t\tENT');
		arrOut.push('\t\t\tASSERT ntc_end <= GFH_AT\t\t; CP/M Plus Graphics: the program ends below its copy');
		arrOut.push('');
		return arrOut;
	}

	function linkLibrary(objUsedT_a, objUsedN_a, blnIrq_a, blnRamOnly_a)
	{
		var arrOrder = arrLibOrder;
		var arrQueue = [];
		var arrResult = [];
		var intI = 0;
		var objModeLabels = objLibModeLabels;
		var objNeeded = {};		// name -> { t, n, s }
		var objSections = objLibSections;
		var objSection = null;
		var objItem = null;
		var strName = '';
		var strMode_ = '';
		var blnNormal = false;

		if (!blnLibLoaded)
		{
			return '';
		}

		arrQueue = [{ name: 'ntc_data', mode: 't' }, { name: 'kw_stop', mode: 't' }];
		if ((objOptions.library === 'all') || (objOptions.library === 'allmodes'))
		{
			for (intI = 0; intI < arrOrder.length; intI++)
			{
				arrQueue.push({ name: arrOrder[intI], mode: 't' });
				if (objOptions.library === 'allmodes')
				{
					arrQueue.push({ name: arrOrder[intI], mode: 'n' });		// both modes (measuring a ROM)
				}
			}
		}
		for (strName in objUsedT_a)
		{
			if (objUsedT_a.hasOwnProperty(strName))
			{
				arrQueue.push({ name: strName, mode: 't' });
			}
		}
		for (strName in objUsedN_a)
		{
			if (objUsedN_a.hasOwnProperty(strName))
			{
				arrQueue.push({ name: strName, mode: 'n' });
				blnNormal = true;
			}
		}
		if (blnNormal)
		{
			arrQueue.push({ name: 'ntc_xn', mode: 't' });
		}
		if (blnIrq_a && (objSections['ntc_plat_irq'] !== undefined))
		{
			arrQueue.push({ name: 'ntc_plat_irq', mode: 't' });
		}

		while (arrQueue.length > 0)
		{
			objItem = arrQueue.pop();
			if ((String(objPlat.head || '').length > 0) && (objItem.name === objPlat.head))
			{
				continue;		// (20261125-1) ;@head's section is before the org already
			}
			if ((String(objPlat.boot || '').length > 0) && (objItem.name === objPlat.boot))
			{
				continue;		// (20261125-1) ;@boot's section is in the start code already: never linked a second time
			}
			if (blnHookUsed && (objItem.name === 'ntc_xn'))
			{
				objItem.name = 'ntc_xnh';	// the window that also runs the Interrupt hook
			}
			objSection = objSections[objItem.name];
			if (objSection === undefined)
			{
				if (objNeeded[objItem.name] === undefined)
				{
					arrErrors.push({ file: '', line: 0, msg: 'not in library: ' + objItem.name });
					objNeeded[objItem.name] = {};
				}
				continue;
			}
			strMode_ = objSection.mode ? objItem.mode : 's';
			if (objNeeded[objItem.name] === undefined)
			{
				objNeeded[objItem.name] = {};
			}
			if (objNeeded[objItem.name][strMode_] === true)
			{
				continue;
			}
			objNeeded[objItem.name][strMode_] = true;
			for (intI = 0; intI < objSection.deps.length; intI++)
			{
				arrQueue.push({ name: objSection.deps[intI], mode: (strMode_ === 's') ? 't' : strMode_ });
			}
			autoUses(objSection).forEach(function(strSec_a)
			{
				arrQueue.push({ name: strSec_a, mode: (strMode_ === 's') ? 't' : strMode_ });
			});
		}

		for (intI = 0; intI < arrOrder.length; intI++)
		{
			objItem = objNeeded[arrOrder[intI]];
			objSection = objSections[arrOrder[intI]];
			if ((objItem === undefined) || (blnRamOnly_a && !objSection.ramonly))
			{
				continue;		// (Library: ROM - only the sections the ROM hasn't got)
			}
			if ((objItem.s === true) || (objItem.t === true))
			{
				arrResult.push(objSection.header);
				if ((objSection.name === 'ntc_buf2k') && (intBufAt >= 0))
				{
					arrResult.push('ntc_buf\tequ ' + intBufAt + '\t\t; Option Buffer: the buffer outside the program');
					arrResult.push('');
					continue;
				}
				arrResult.push(objSection.lines.join('\n').replace(/\s+$/, ''));
				arrResult.push('');
				if ((objSection.name === 'ntc_gfx') && cpmLike())
				{
					arrResult = arrResult.concat(gfxHighCopy(objSection.lines));
				}
			}
			if (objItem.n === true)
			{
				arrResult.push(objSection.header.replace(/^;##\s+(\S+)/, ';## $1 (normal mode copy)'));
				arrResult.push(normalCopy(objSection, objModeLabels).join('\n').replace(/\s+$/, ''));
				arrResult.push('');
			}
		}

		return arrResult.join('\n');
	}

	// ------------------------------------------------------------
	// main
	// ------------------------------------------------------------

	// the flavour preprocessor first: every file as VB5 text (ntcPrep)
	var objPrep = ntcPrep(input_a, objOptions);
	var arrFiles = objPrep.files;
	var objOrigName = {};		// translated file name -> the name the user gave (messages)
	var intI = 0;
	var intJ = 0;
	var intValue = 0;
	var objRec = null;
	var strCur = '';

	arrFiles.forEach(function(objFile_a) { if (objFile_a.orig) { objOrigName[objFile_a.name] = objFile_a.orig; } });
	arrWarnings = arrWarnings.concat(objPrep.warnings);		// a flavour's (Locomotive: the lines left out)
	if (objPrep.errors.length > 0)
	{
		return { asm: '', libasm: '', layout: [], errors: objPrep.errors, warnings: objPrep.warnings, xref: [], map: '', procs: [], vbfiles: arrFiles, stats: { threadbytes: 0, keywords: 0, variables: 0, temps: 0, stemps: 0, normal: false, start: 'n' } };
	}
	readPlatform();
	blnX86 = (String(objPlat.cpu || '').toLowerCase() === 'x86');
	blnArm = (String(objPlat.cpu || '').toLowerCase() === 'arm');
	blnM68k = (String(objPlat.cpu || '') === '68000') || blnX86 || blnArm;
	blnWin = (String(objPlat.cpu || '').toLowerCase() === '6502');
	blnM65 = (String(objPlat.cpu || '').toLowerCase() === '45gs02') || blnWin;
	if ((objOptions.org === null) || (objOptions.org === undefined))
	{
		objOptions.org = findOrg(arrFiles) || objPlat.org;
	}
	if (/^&h/i.test(String(objOptions.org)))
	{
		objOptions.org = '#' + String(objOptions.org).substr(2);		// (&H4000 as BASIC writes it: sjasmplus's #4000)
	}
	arrFiles = addPlatformClasses(arrFiles);
	objMemory = findMemory(arrFiles);
	objDefinesIn = { ntc: -1 };
	objDefinesIn['ntc_' + String(objOptions.platform).toLowerCase()] = -1;	// #If NTC_CPM Then ...
	if (objPlat.base)
	{
		objDefinesIn['ntc_' + String(objPlat.base).toLowerCase()] = -1;	// built on another: what is written for that one holds (#If NTC_MSX on msx9990)
	}
	if (objPlat.vdp)
	{
		objDefinesIn.ntc_vdp = -1;		// the screen is a video chip on ports (asm/ntc_lib_vdp.asm: msx, sc3000, cpccard, cpc9990)
	}
	if (platIs('cyborgos'))					// (cyborgos, and cyborgoshh built on it)
	{
		objDefinesIn.ntc_cpm = -1;				// (a slot is CP/M 2.2: what is written for cpm holds)
		if (String(objOptions.amsdos || '').length === 0)
		{
			objOptions.amsdos = programName(arrFiles);		// the output is always a .CYB (the AMSDOS header)
		}
	}
	// --const NAME[=value] (cli): #Const values given when building, for #If (a program built
	// for one platform that runs under more than one host: CyborgOS's commands)
	Object.keys(objOptions.consts || {}).forEach(function(strKey_a) { objDefinesIn[strKey_a.toLowerCase()] = objOptions.consts[strKey_a]; });
	strTerminal = findTerminal(arrFiles);
	if ((strTerminal === 'none') && (String(objPlat.terminal || '').length > 0) && !findTerminalGiven(arrFiles))
	{
		strTerminal = String(objPlat.terminal).toLowerCase();	// the platform's default (cyborgos: VT52)
	}
	// StdIO.SetTerminal n (20261116-4, cpm): the terminal chosen while the program runs - Cls and
	// Locate then carry every terminal's codes, and the console can position and clear
	blnTermRt = (String(objOptions.platform).toLowerCase() === 'cpm') && arrFiles.some(function(objFile_a) { return !/(^|[\/\\])stdio\.cls$/i.test(String(objFile_a.name)) && String(objFile_a.text).split('\n').some(function(strL_a) { return /\bStdIO\s*\.\s*SetTerminal\b/i.test(strL_a.replace(/'.*$/, '')); }); });
	// DEPRECATED 20261208 - ROM library targets (cpcrom, cpcminrom, cpcfwrom: Library: ROM). The option is
	// refused here, whoever gives it (the IDE's Library list, --library=rom, a builder's layout): the
	// code for it further down is as it was and is never reached. The last ROMs: deprecated/rom.
	// To bring it back: take this test out, and put back the lines commented out under each
	// "DEPRECATED 20261208 - ROM library targets" (here, test/, tools/, src/ntc.html, docs/).
	if (objOptions.library === 'rom')
	{
		arrErrors.push({ file: '', line: 0, msg: 'Library: ROM is deprecated (20261208): the ROM library targets (cpcrom, cpcminrom, cpcfwrom) are retired - build with the library in RAM. The last NTCCPC.ROM, NTCMIN.ROM and NTCFW.ROM are in deprecated/rom' });
		objOptions.library = 'used';
	}
//	if (objOptions.library === 'rom')
//	{
//		objDefinesIn.ntc_library_rom = -1;		// #If NTC_LIBRARY_ROM Then ... (built for the keyword library ROM)
//	}
	// END DEPRECATED 20261208 - ROM library targets
	objDefinesIn['ntc_mem_' + objMemory.scheme] = -1;		// #If NTC_MEM_SMALL Then ... (and @if: library sections)
	if (strTerminal !== 'none')
	{
		objDefinesIn['ntc_term_' + strTerminal] = -1;
		objDefinesIn.ntc_term_pos = -1;
	}
	if (blnTermRt)
	{
		objDefinesIn.ntc_term_pos = -1;
	}
	blnDeprecated = arrFiles.some(function(objFile_a) { return activeLines(objFile_a.text).some(function(objLine_a) { return /^\s*option\s+deprecated\s*$/i.test(String(objLine_a.text).replace(/'.*$/, '')); }); });
	scanLots(arrFiles);
	scanPages(arrFiles);
	arrFiles = addOverlayMembers(arrFiles);
	objMemory = findMemory(arrFiles, true);
	blnMemoryUsed = arrFiles.some(function(objFile_a) { return /(^|[\/\\])(memory|list)\.cls$/i.test(String(objFile_a.name)); });
	blnZxnFs = (objOptions.platform === 'zxn') && arrFiles.some(function(objFile_a) { return /(^|[\/\\])filesystem\.cls$/i.test(String(objFile_a.name)); });
	blnZxnDos = (objOptions.platform === 'zxn') && arrFiles.some(function(objFile_a) { return /(^|[\/\\])(filesystem|loader)\.cls$/i.test(String(objFile_a.name)); });
	blnZxnGfx = (objOptions.platform === 'zxn') && arrFiles.some(function(objFile_a) { return /(^|[\/\\])graphics\.cls$/i.test(String(objFile_a.name)); });
	if (strTerminal !== 'none')
	{
		objDefinesIn['ntc_term_' + strTerminal] = -1;		// #If NTC_TERM_VT52 Then ...
		objDefinesIn.ntc_term_pos = -1;						// a terminal that can position and clear
	}
	if (blnTermRt)
	{
		objDefinesIn.ntc_term_pos = -1;
	}
	objParse = ntcParse(arrFiles, objDefinesIn);
	objEl = objParse.elements;
	arrRecords = objParse.records;
	for (intI = 0; intI < objParse.errors.length; intI++)
	{
		arrErrors.push(objParse.errors[intI]);
	}
	strStartMode = objOptions.turbo ? 't' : 'n';

	// split the records: main program and procedures
	for (intI = 0; intI < arrRecords.length; intI++)
	{
		objRec = arrRecords[intI];
		if ((objRec.k === 'module') && (strFirstModule.length === 0))
		{
			strFirstModule = objRec.name;
		}
		if (objRec.k === 'option')
		{
			if (objRec.what === 'explicit')
			{
				objExplicit[objRec.module] = true;
			}
			else if (objRec.what === 'turbo')
			{
				strStartMode = 't';
			}
			else if (objRec.what === 'normal')
			{
				strStartMode = 'n';
			}
			else if (objRec.what === 'noromdisc')
			{
				arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option NoRomDisc is gone: the ROM disc is no longer in FileSystem (it is the ROMDiscFS class) - take the line out' });
			}
			else if (objRec.what === 'noturbo')
			{
				blnNoTurbo = true;
				objNoTurboLine = objRec;
			}
			else if (objRec.what === 'compactcalls')
			{
				// gone (20261116-2): ByRef parameters are passed in place, so a procedure's stub has little
				// left to shrink. blnCompactCalls is never set now; its code in procStubs is dead.
				arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option CompactCalls is gone: leave the line out (ByRef parameters are passed in place now, so the call stubs are small without it)' });
			}
			else if (objRec.what === 'comparetext')
			{
				objCompareText[objRec.module] = true;
			}
			else if (objRec.what === 'vbprint')
			{
				blnVBPrint = true;
			}
			else if ((objRec.what === 'terminal') && !cpmLike())
			{
				arrWarnings.push({ file: objRec.file, line: objRec.line, msg: 'Option Terminal is for CP/M - no effect on ' + objOptions.platform });
			}
			else if (objRec.what === 'base')
			{
				objBase[objRec.module] = objRec.value;
			}
			else if (objRec.what === 'reserve')
			{
				if (!blnDeprecated)
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Reserve is deprecated - use Option Memory Reserved start, size, ... (or add Option Deprecated to allow it)' });
				}
				else
				{
					readReserve(objRec);
				}
			}
			else if (objRec.what === 'highcode')
			{
				if (!blnDeprecated)
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option HighCode is deprecated - page the code instead (Option Memory Paged + Option Page), or add Option Deprecated to allow it' });
				}
				else if (objOptions.platform !== 'cpcfw')
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option HighCode is for cpcfw (the CPC through the firmware)' });
				}
				else
				{
					blnHighCode = true;
				}
			}
			else if (objRec.what === 'place')
			{
				if (!blnDeprecated)
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Place is deprecated (it only served Option HighCode) - add Option Deprecated to allow it' });
				}
				else
				{
				String(objRec.value).split(',').forEach(function(strC_a)
				{
					var strC = trim(strC_a).toLowerCase();

					if (!/^[a-z_]\w*$/.test(strC))
					{
						arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Place: class names, separated by commas - ' + objRec.value });
					}
					else
					{
						objPlace[strC] = true;
					}
				});
				}
			}
			else if (objRec.what === 'safe')
			{
				// Option Safe (areas and named class groups) is parsed in scanPages, next to Option
				// Page, where the class machinery is - nothing to do with the option record here.
			}
			else if (objRec.what === 'savenex')
			{
				var arrSnM = String(objRec.value).match(/^\s*"([^"]+)"\s*,\s*(.+?)\s*$/);
				var arrSnPages = [];
				var blnSnBad = !arrSnM;

				if (arrSnM)
				{
					arrSnM[2].split(',').forEach(function(strP_a)
					{
						var arrR = trim(strP_a).match(/^(\S+)\s+to\s+(\S+)$/i);
						var intFrom = parseNumber(arrR ? arrR[1] : trim(strP_a));
						var intTo = arrR ? parseNumber(arrR[2]) : intFrom;
						var intN = 0;

						if (isNaN(intFrom) || isNaN(intTo) || (intFrom < 2) || (intTo < intFrom) || (intTo > 256))
						{
							blnSnBad = true;
							return;
						}
						for (intN = intFrom; intN <= intTo; intN++)
						{
							arrSnPages.push(intN);
						}
					});
				}
				if (blnSnBad || (arrSnPages.length === 0))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option SaveNex "FILE", page [, page | page To page] ...: the pages (2 and up, as Loaded n) the file\'s 16K pieces go in, in order - ' + objRec.value });
				}
				else if (objOptions.platform !== 'zxn')
				{
					arrWarnings.push({ file: objRec.file, line: objRec.line, msg: 'Option SaveNex is for the ZX Spectrum Next (zxn) - no effect on ' + objOptions.platform });
				}
				else
				{
					arrSnPages.forEach(function(intP_a)
					{
						arrSaveNex.forEach(function(objS_a)
						{
							if (objS_a.pages.indexOf(intP_a) >= 0)
							{
								arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option SaveNex "' + arrSnM[1] + '": page ' + intP_a + ' is also "' + objS_a.file + '"\'s (line ' + objS_a.line + ')' });
							}
						});
						if (arrSnPages.indexOf(intP_a) !== arrSnPages.lastIndexOf(intP_a))
						{
							arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option SaveNex "' + arrSnM[1] + '": page ' + intP_a + ' is named twice' });
						}
					});
					arrSaveNex.push({ file: arrSnM[1], pages: arrSnPages, src: objRec.file, line: objRec.line });
				}
			}
			else if (objRec.what === 'nexdata')
			{
				arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option NexData is gone - use Option SaveNex "FILE", page [, page | page To page] ... (the pages are yours to name: page n is Next bank 22 + n - 2)' });
			}
			else if (objRec.what === 'windowfile')
			{
				var arrWfM = String(objRec.value).match(/^\s*"([^"]+)"\s*,\s*(\S+)\s*$/);

				intValue = arrWfM ? parseNumber(arrWfM[2]) : NaN;
				if (!arrWfM || isNaN(intValue) || (intValue < 0) || (intValue > 0xC000))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option WindowFile "NAME.EXT", address: the ; @window data as a file of its own, staged at the address (0-&HC000) the program loads it to' });
				}
				else if (blnHighCode)
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option WindowFile: not with Option HighCode (its layout stages the high code in the window itself)' });
				}
				else
				{
					objWindowFile = { file: arrWfM[1], at: intValue, file2: objRec.file, line: objRec.line };
				}
			}
			else if (objRec.what === 'files')
			{
				// Option Files n: how many files the FileSystem class can have open at once (cpm and what is   <--- NEW
				// built on it: 1-16, 170 bytes each; cpcfw: 2 = one read and one written). The platform's
				// library takes it as NTC_FSHANDLES; #Const FS_HANDLES = n is the same
				if (/^\s*\d+\s*$/.test(String(objRec.value)) && (parseInt(objRec.value, 10) >= 1) && (parseInt(objRec.value, 10) <= 16))
				{
					intOptFiles = parseInt(objRec.value, 10);
				}
				else
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Files n (how many files can be open at once: 1-16) - ' + objRec.value });
				}
			}
			else if (objRec.what === 'buffer')
			{
				// Option Buffer address, size: the library's buffer (FileSystem, Memory.Copy) there,
				// not in the program - kept out of like a Reserved range. size 32 - 2048 (Memory.Copy
				// copies that much at a time; FileSystem on a CPC needs the whole 2048)
				// Option Buffer address, size - the one form (20261116-1): both are needed
				var arrBufM = String(objRec.value).match(/^\s*([^,\s]+)\s*,\s*(\S+)\s*$/);
				var strBufAt = '';
				var strBufSize = '';
				if (!arrBufM || /^size$/i.test(arrBufM[1]))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Buffer address, size (both: where the library\'s buffer is, and its size 32-2048) - ' + objRec.value });
				}
				else
				{
					strBufAt = arrBufM[1];
					strBufSize = arrBufM[2];
				}
				if (strBufSize !== '')
				{
					intValue = parseNumber(strBufSize);
					if (isNaN(intValue) || (intValue < 32) || (intValue > 2048))
					{
						arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Buffer: a size 32-2048' });
					}
					else
					{
						intBufSize = intValue;
					}
				}
				if (strBufAt !== '')
				{
					intValue = parseNumber(strBufAt);
					if (isNaN(intValue) || (intValue < 0) || (intValue > 65536 - intBufSize))
					{
						arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Buffer address, size: an address with the size from there inside memory' });
					}
					else
					{
						intBufAt = intValue;
						arrReserve.push({ start: intValue, size: intBufSize, file: objRec.file, line: objRec.line, buffer: true });
					}
				}
			}
			else if (objRec.what === 'memory')
			{
				// the region form (Option Memory Available | Reserved | Paged | Safe start, size ...)
				// is the memory map, read in scanPages; only the scheme form (Small | CPCExpansion n)
				// is readMemory's
				if (!/^\s*(available|reserved|paged|safe|reserve\s+pages)\b/i.test(String(objRec.value)))
				{
					readMemory(objRec);
				}
			}
			else if (objRec.what === 'class')
			{
				readClassOption(objRec);
			}
			else if (objRec.what === 'library')
			{
				if (/^rom$/i.test(objRec.value))
				{
					// DEPRECATED 20261208 - ROM library targets: Option Library ROM is refused
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Library ROM is deprecated (20261208): the ROM library targets (cpcrom, cpcminrom, cpcfwrom) are retired - take the line out (the library goes in RAM). The last ROMs are in deprecated/rom' });
//					objOptions.library = 'rom';		// the keywords in the platform's ROM (cpcfw: NTCFW.ROM)
					// END DEPRECATED 20261208 - ROM library targets
				}
				else if (/^ram$/i.test(objRec.value))
				{
					if (objOptions.library === 'rom')
					{
						objOptions.library = 'used';
					}
				}
				else
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Library: ROM or RAM - ' + objRec.value });
				}
			}
			else if (objRec.what === 'romenable')
			{
				if (objRec.old && !blnDeprecated)
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option RomEnable is now two words: Option ROM Enable All | rom, rom ... (or add Option Deprecated to allow the old spelling)' });
				}
				else
				{
					readRomEnable(objRec);
				}
			}
			else if (objRec.what === 'pressanykeyonend')
			{
				// the program's end (End, Error, a failed Debug.Assert, the last line): the message,
				// then a key - so a program RUN from AMSDOS doesn't reset before it can be read
				strPakEnd = (objRec.value.length > 0) ? objRec.value : '"Press any key"';
				if (!/^"([^"]|"")*"$/.test(strPakEnd))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option PressAnyKeyOnEnd: a message in quotes, or none - ' + objRec.value });
					strPakEnd = null;
				}
			}
			else if (objRec.what === 'org')
			{
				intValue = parseNumber(objRec.value);
				if (isNaN(intValue) || (intValue < 0) || (intValue > 65535))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Org needs an address, 0-&HFFFF: ' + objRec.value });
				}
			}
			else if (objRec.what === 'stack')
			{
				intValue = parseNumber(objRec.value);
				if (isNaN(intValue) || (intValue < 0) || (intValue > 65535))
				{
					arrErrors.push({ file: objRec.file, line: objRec.line, msg: 'Option Stack needs an address, 0-&HFFFF (the stack grows down from it): ' + objRec.value });
				}
				else
				{
					objStack = { addr: intValue, file: objRec.file, line: objRec.line };
					if ((objOptions.platform === 'cpcfw') && (intValue > 0xA000) && (intValue < 0xC000))		// <--- CHANGED (20261210-1: cpcfw's ceiling is #A000, it was #A600; cpcmin is gone)
					{
						arrWarnings.push({ file: objRec.file, line: objRec.line, msg: 'Option Stack ' + hex4(intValue) + ': on ' + objOptions.platform + ' #A000-#BFFF is the firmware\'s and the ROMs\' RAM' });
					}
				}
			}
		}
		if (objRec.k === 'proc')
		{
			strCur = objRec.full;
			objProcRecs[strCur] = [objRec];
			arrProcOrder.push(strCur);
			continue;
		}
		if (strCur.length > 0)
		{
			objProcRecs[strCur].push(objRec);
			if (objRec.k === 'procend')
			{
				strCur = '';
			}
			continue;
		}
		if (DECLARATION_KINDS[objRec.k] === undefined)
		{
			arrMainRecs.push(objRec);
		}
	}

	// Private Paged: only in an overlay class
	for (strCur in objEl)
	{
		if (objEl.hasOwnProperty(strCur) && objEl[strCur].paged && (objOvlVars[objEl[strCur].module] === undefined))
		{
			arrErrors.push({ file: objEl[strCur].file || '', line: objEl[strCur].line || 0, msg: 'Paged variables (' + objEl[strCur].id + ') go in a class in a page (Option Page / Option Class Overlay)' });
		}
	}
	strCur = '';

	// Option NoTurbo: normal mode from the start, whatever Option Turbo / the turbo setting say
	if (blnNoTurbo)
	{
		if (strStartMode === 't')
		{
			arrWarnings.push({ file: objNoTurboLine.file, line: objNoTurboLine.line, msg: 'Option NoTurbo: the program starts in normal mode (Option Turbo / the turbo setting are ignored)' });
		}
		strStartMode = 'n';
	}

	// the 68000 has one mode: its interrupts use their own stack, never the thread
	if (blnM68k || blnM65)
	{
		strStartMode = 't';		// (the 45GS02: interrupts are off - one mode too)
	}

	// Sub Main runs after the top level code
	if (find('main') !== null && (find('main').etype === 'proc') && (find('main').kind === 'sub'))
	{
		arrMainRecs.push({ k: 'call', name: 'main', args: [], explicit: false, raw: 'main', file: arrFiles[0].name, line: 0, module: strFirstModule, proc: '', inclass: false });
	}
	findAsmKeywords();

	expandUdts();
	intStrMax = findStrMax();
	if (objOptions.library === 'rom')
	{
		intStrMax = 255;		// Library: ROM - the ROM's buffers are built for 255
		// Library: ROM - the 2K buffer is the ROM's own (in its RAM): Option Buffer has no buffer
		// to place, and its range is free for the program
		if (intBufAt >= 0)
		{
			intBufAt = -1;
			arrReserve = arrReserve.filter(function(objR_a) { return !objR_a.buffer; });
		}
		intBufSize = 2048;		// (the ROM's buffer is 2K)
	}
	applyPlatformReserved();

	// pass 1 (twice, so types of undeclared variables settle)
	for (intRun = 0; intRun < 2; intRun++)
	{
		objScanInput = {};
		objScanNumAssign = {};
		objScanStrAssign = {};
		objScanNumUse = {};
		objScanStrUse = {};
		objLabels = {};
		arrScanJumps = [];
		arrScanCalls = [];
		arrScanReturns = [];
		arrScanProcCalls = [];
		objFarCalled = {};
		objBankStubs = {};
		objTmpSize = {};
		objTmpBase = {};
		objScanFallIn = {};
		objWritten = {};
		objAsmParam = {};
		objProcModes = {};
		compilePass(1);
		objTypes = {};

		// later rules win: INPUT, used in sums, compared with "text", assigned
		for (strKey in objScanInput)
		{
			if (objScanInput.hasOwnProperty(strKey))
			{
				objTypes[strKey] = 'str';
			}
		}
		for (strKey in objScanNumUse)
		{
			if (objScanNumUse.hasOwnProperty(strKey))
			{
				objTypes[strKey] = 'int';
			}
		}
		for (strKey in objScanStrUse)
		{
			if (objScanStrUse.hasOwnProperty(strKey))
			{
				objTypes[strKey] = 'str';
			}
		}
		for (strKey in objScanNumAssign)
		{
			if (objScanNumAssign.hasOwnProperty(strKey))
			{
				objTypes[strKey] = 'int';
			}
		}
		for (strKey in objScanStrAssign)
		{
			if (objScanStrAssign.hasOwnProperty(strKey))
			{
				objTypes[strKey] = 'str';
			}
		}
		objLabelNames = {};
		objLabelUsed = {};
	}

	// keep the pass 1 errors that only pass 1 can find (labels used twice etc.)
	decideSubs();
	decideProcs();
	decideTempBases();
	decideLocalCalls();
	decidePinned();

	// pass 2 - code
	compilePass(2);
	// ByRef in place: a by-reference parameter that no call gives a value to has no variable at all
	arrDecl = arrDecl.filter(function(objD_a)
	{
		if ((objRefLabel[objD_a.label] !== undefined) && (objRefSlotUsed[objD_a.label] !== true))
		{
			delete objDecl[objD_a.label];
			return false;
		}
		return true;
	});

	var arrGlyphCodes = [];
	var arrGlyphLine = [];
	var strText = '';
	var intBytes = 0;
	var intKeywords = 0;
	var arrAsm = [];
	var arrAsmMain = [];
	var arrBss = [];
	var intBss = 0;			// arrays: addresses after the program (ntc_end on), cleared at start
	var objItem = null;
	var objUsedT = {};
	var objUsedN = {};
	var blnNormalUsed = false;
	var strIndent = '\t\t\t';
	var strName = '';
	var strMode_ = '';
	var strFirstMode = '';
	var intStraight = 0;

	for (intI = 0; intI < arrLabelRefs.length; intI++)
	{
		if (objLabels[arrLabelRefs[intI].label] === undefined)
		{
			arrErrors.push({ file: arrLabelRefs[intI].file, line: arrLabelRefs[intI].line, msg: 'no such label: ' + arrLabelRefs[intI].label.replace(/^(ln|lbl)_/, '') });
		}
	}
	for (intI = 0; intI < arrGotoRefs.length; intI++)
	{
		if ((objLabelMode[arrGotoRefs[intI].label] !== undefined) && (objLabelMode[arrGotoRefs[intI].label] !== arrGotoRefs[intI].mode))
		{
			arrErrors.push({ file: arrGotoRefs[intI].file, line: arrGotoRefs[intI].line, msg: 'GOTO / GOSUB into a different turbo mode' });
		}
	}

	peephole();
	loadLibrary();

	for (intI = 0; intI < arrOut.length; intI++)
	{
		objItem = arrOut[intI];
		if (((objItem.t === 'kw') || (objItem.t === 'stub')) && (objItem.mode === 'n'))
		{
			blnNormalUsed = true;
		}
	}

	// header
	arrAsm.push('; ============================================================');
	arrAsm.push('; NTC program - generated by NTC BASIC (VB style BASIC to NTC)');
	arrAsm.push('; platform: ' + objOptions.platform + ((objPlat.name !== objOptions.platform) ? ' (' + objPlat.name + ')' : '') + ', starts in ' + ((strStartMode === 't') ? 'turbo' : 'normal') + ' mode');
	arrAsm.push('; ============================================================');
	arrAsm.push('');
	if (String(objOptions.amsdos || '').length > 0)
	{
		arrAsm.push(strIndent + 'DEVICE AMSTRADCPC6128\t\t; for SAVEAMSDOS at the end');
	}
	if (String(objOptions.platform).toLowerCase() === 'zxn')
	{
		// ZX Spectrum Next: a NEX file (SAVENEX at the end). The program in RAM pages 16-21
		// (banks 8-10), mapped at #0000-#BFFF as it runs (asm/ntc_plat_zxn.asm)
		arrAsm.push(strIndent + 'DEVICE ZXSPECTRUMNEXT\t\t; for SAVENEX at the end');
		arrAsm.push(strIndent + 'MMU 0 5, 0\t\t\t; #0000-#BFFF: the Next\'s 8K pages 0-5 (its 16K banks 0, 1, 2: NTC pages 0, 1, 2 - 20261116-7, it was banks 8, 9, 10)');
		arrAsm.push(strIndent + 'MMU 6 7, 10\t\t\t; #C000-#FFFF: pages 10, 11 (bank 5) - main memory too (20261116-6)');
	}
	if (objPlat.rom)
	{
		// a cartridge ROM (msx, sc3000): the file is the ROM, padded to a cartridge size (the end)
		arrAsm.push(strIndent + 'OUTPUT "' + programName(arrFiles) + '.' + String(objPlat.romfile || 'ROM').toUpperCase() + '"\t\t; the cartridge ROM');
	}
	if (objPlat.dotfile)
	{
		// a ZX Spectrum Next dot command (zxndot, zxndotl): the file is NAME.DOT, raw, from #2000 (the
		// Large Model: its first 8K, then the program for #8000 on - the entry reads it from the file)
		arrAsm.push(strIndent + 'OUTPUT "' + programName(arrFiles) + '.DOT"\t\t; the dot command (C:/DOT/' + programName(arrFiles) + '.DOT: .' + programName(arrFiles).toLowerCase() + ' at the BASIC prompt)');
		arrAsm.push('; ' + objPlat.name + ': NTC_ZXNDOT defined' + (objPlat.dotorg ? ', and NTC_ZXNDOTL (the Large Model: the program from ' + objPlat.dotorg + ', the Memory class\'s banks from NextZXOS\'s allocator - asm/ntc_lib_dot.asm)' : ''));
		arrAsm.push(strIndent + 'DEFINE NTC_ZXNDOT');
		if (objPlat.dotorg)
		{
			arrAsm.push(strIndent + 'DEFINE NTC_ZXNDOTL');
			// dot_fs_call and its buffers (about 430 bytes of the 8K) only when the program's own code
			// names them (20261116-4: they were in every Large Model DOT)
			if (arrFiles.some(function(objFile_a) { return /\bdot_fs_(call|name|stat|data|hook|a|bc|de|hl|cy)\b/.test(String(objFile_a.text)); }))
			{
				arrAsm.push(strIndent + 'DEFINE NTC_DOT_FS');
				// its name, stat and data buffers are the Option Buffer buffer (20261116-5: not 336 bytes of their own)
				if (intBufAt >= 0)
				{
					arrAsm.push('ntc_dotfs_buf\tequ ' + intBufAt + '\t\t; Option Buffer: dot_fs_call\'s name, stat and data');
				}
				else
				{
					arrErrors.push({ file: '', line: 0, msg: 'dot_fs_call needs its buffers placed: Option Buffer address, size - 336 bytes or more, in the DOT\'s own 8K after its code (an address up to &H3EB0)' });
				}
			}
		}
	}
	// (defined here, before the library: its IFDEF sees only what is defined above it)
	if (takenPages().length > 0)
	{
		arrAsm.push(strIndent + 'DEFINE NTC_PGLOADED\t\t; Option Page ... Loaded n / Option SaveNex pages: taken from the start (ntc_pgloaded)');
	}
	if ((objOptions.platform !== 'zxn') && arrPageOrder.some(function(strId_a) { return objPages[strId_a].loaded; }))
	{
		arrAsm.push(strIndent + 'DEFINE NTC_PGFIX\t\t; Option Page "FILE" Loaded n: a page file with a RAM page of its own (ntc_pgfix)');
		if (objOptions.library === 'rom')
		{
			arrErrors.push({ file: objPages[arrPageOrder[0]].srcfile, line: objPages[arrPageOrder[0]].line, msg: 'Option Page "FILE" Loaded n: not with the keyword library ROM yet (the ROM\'s page loader always takes a free page) - build with the library in RAM' });
		}
	}
	if (String(objOptions.org).replace(/\s/g, '').length > 0)
	{
		if (String(objPlat.head || '').length > 0)
		{
			// (20261125-1) ;@head name: the section of that name goes before the program's org - a file
			// header the loader wants in front (it has its own org, just under the program's)
			arrAsm.push('NTC_HEADORG\tequ ' + objOptions.org + '\t\t; the program\'s org, for the platform\'s file header (;@head)');
			arrAsm.push('@@HEAD@@');
		}
		arrAsm.push(strIndent + 'org ' + ((blnM68k || blnM65) ? String(objOptions.org).replace(/^#/, '$') : objOptions.org));
		arrAsm.push('');
	}
	if (objPlat.rom || /^;##\s+ntc_plat_romhead\b/m.test(String(platformText() || '')))
	{
		// a cartridge ROM (msx, sc3000, colecovision) OR a RAM platform that still needs
		// start code before the thread (trs80 / system80: di + mask NMI/INT). romHead goes
		// at the org and ends  jp ntc_start ; the ROM-only padding (romTail/romLayout) below
		// stays gated on objPlat.rom, so a RAM platform gets the start code and no padding.
		arrAsm.push(romHead());
		if (objPlat.dotorg)
		{
			// the Large Model dot command: the entry's 8K is the file's first 8K (padded), the program
			// follows in the file and runs from ;@dotorg (#8000), in pages the entry allocates
			arrAsm.push(strIndent + 'ASSERT $ <= #4000, "the dot command\'s entry code and data must fit in #2000-#3FFF"');
			arrAsm.push('ntc_dot8k_end:\t\t\t; the 8K\'s code and data end here: the rest of it (to #3FFF) is free - Option Buffer may be there');
			arrAsm.push(strIndent + 'ds #4000 - $\t\t\t; the first 8K of the file, padded');
			arrAsm.push(strIndent + 'OPT -Wno-fileorg\t\t; (the file goes on where the 8K ends: the org below is where the program runs, not a gap)');
			arrAsm.push(strIndent + 'org ' + objPlat.dotorg + '\t\t\t; the program: read into its own pages by the entry');
			arrAsm.push('');
		}
	}
	if (blnM68k)
	{
		arrAsm.push('NTC_RAMEND\tequ ' + String(objPlat.ramend || '$01000000') + '\t\t; the end of the RAM the variables and arrays are in (;@ramend)');
		if (!blnX86 && !blnArm)		// (20261123-2: vasm's macro, not for the 80386's nasm - with it every towns program failed to assemble)
		{
			arrAsm.push('NTC_A16ADD\tequ ' + String(objPlat.a16 || '0') + '\t\t; (;@a16) added to a 16 bit address once sign extended: where the RAM\'s 64K is (0: $FF8000 on, the Mega Drive)');
			arrAsm.push('NTC_A16\t\tmacro\t\t\t; an address register loaded from a 16 bit address (movea.w): to the RAM it means');
			arrAsm.push(strIndent + 'ifne NTC_A16ADD');
			arrAsm.push(strIndent + 'adda.l #NTC_A16ADD, \\1');
			arrAsm.push(strIndent + 'endif');
			arrAsm.push(strIndent + 'endm');
		}
		arrAsm.push('@@MDVECTORS@@');		// the platform's vectors and header (at 0), put in after linking
	}
	if (blnM65)
	{
		arrAsm.push('@@M65STUB@@');		// the PRG's BASIC line and the jump to the start code, put in after linking
	}
	arrAsm.push('NTC_TERM\tequ ' + ({ none: 0, vt52: 1, ansi: 2, adm3a: 3, televideo: 4 })[strTerminal] + '\t\t; Option Terminal: 0 none, 1 VT52, 2 ANSI, 3 ADM-3A, 4 Televideo (CP/M)');
	arrAsm.push('NTC_TERM_RT\tequ ' + (blnTermRt ? 1 : 0) + '\t\t; 1: the program calls StdIO.SetTerminal (the terminal is chosen while it runs)');
	arrAsm.push('NTC_STRMAX\tequ ' + intStrMax + '\t\t; the longest string (library buffers, temps)');
	arrAsm.push('NTC_MEMBANKS\tequ ' + Math.max(0, Math.min(64, Math.floor((Math.min(257, Math.max(1, objMemory.max || 257)) - 1) / 4))) + '\t\t; Option Memory: the most 64K banks the Memory class looks for');
	arrAsm.push('NTC_ROMENABLE\tequ ' + ((arrRomEnable !== null) ? 1 : 0) + '\t\t; Option RomEnable (cpcfw, cpcmin): the start code starts the ROMs');
	arrAsm.push('NTC_ROMLIB\tequ ' + ((objOptions.library === 'rom') ? 1 : 0) + '\t\t; 1 = the library is the keyword ROM (Library: ROM; ntcRomAsm builds it)');
	arrAsm.push('NTC_M3\t\tequ ' + (blnMode3 ? 1 : 0) + '\t\t; <--- NEW (20261211-1)  1 = the program has Mode 3 (cpc, cpcfw): the platform\'s text routines look at ntc_m3v');
	arrAsm.push('NTC_WINHOLE\tequ @@WINHOLE@@\t\t; 1 = the program is built round an Option Reserve range over the window #4000-#7FFF');
	arrAsm.push('NTC_BUFSIZE\tequ ' + intBufSize + '\t\t; the library\'s buffer (ntc_buf: FileSystem, Memory.Copy): Option Buffer');
	arrAsm.push('NTC_ISLN\tequ ' + Math.max(1, arrIslots.length) + '\t\t; interrupt classes (Option Class Interrupt): the slots ntc_isl has (8 bytes each)');
	arrAsm.push('NTC_INTS\tequ ' + ((String(objPlat.ints) === '0') ? '0' : '1') + '\t\t; 0 = the platform never lets interrupts in (;@ints 0: ntc_xn\'s safe point has no ei)');
	arrAsm.push('NTC_PLATRSV\tequ ' + (String(objPlat.reserved || '').length > 0 ? '1' : '0') + '\t\t; 1 = the platform\'s fixed areas (;@reserved) are Reserved in the memory map: the build goes round them (the old top-of-RAM asserts are off)');
	if (String(objOptions.platform).toLowerCase() === 'zxn')
	{
		arrAsm.push('NTC_ZXIRQ\tequ @@ZXIRQ@@\t\t; 1 = the interrupt handler (ntc_irq) is in the program: Frame catches up its lost ticks');
	}
	// Option Files n (or #Const FS_HANDLES = n) in the program: how many files the FileSystem class can have open at once,   <--- NEW
	// where the platform's library takes it (cpm and what is built on it: 1-16; cpcfw: 2 = one read and one written)
	if (intOptFiles > 0)
	{
		arrAsm.push(strIndent + 'DEFINE NTC_FSHANDLES ' + intOptFiles + '\t\t; Option Files');
	}
	else if (objParse && objParse.defines && (typeof objParse.defines.fs_handles === 'number') && (objParse.defines.fs_handles >= 1))
	{
		arrAsm.push(strIndent + 'DEFINE NTC_FSHANDLES ' + Math.min(16, Math.floor(objParse.defines.fs_handles)));
	}
	if (String(objOptions.platform).toLowerCase() === 'msxdos')
	{
		arrAsm.push('; MSX-DOS 2 / Nextor: NTC_MSXDOS defined (the Memory class\'s mapper: asm/ntc_lib_msx.asm)');
		arrAsm.push(strIndent + 'DEFINE NTC_MSXDOS');
	}
	if ((String(objOptions.platform).toLowerCase() === 'zeal') || (String(objOptions.platform).toLowerCase() === 'zealos'))		// (zealos: the same machine under its OS - asm/ntc_plat_zealos.asm has the same routines)
	{
		// (20261208-1) the Zeal 8-bit Computer: the Memory class's pages are the MMU's 16K pages of RAM
		arrAsm.push('; the Zeal 8-bit Computer: NTC_ZEAL defined (the Memory class\'s pages: asm/ntc_plat_zeal.asm)');
		arrAsm.push(strIndent + 'DEFINE NTC_ZEAL');
	}
	if (String(objOptions.platform).toLowerCase() === 'ep128')
	{
		// (20261125-1) the Enterprise: the Memory class's pages are the segments taken from EXOS at the start
		arrAsm.push('; the Enterprise: NTC_EP128 defined (the Memory class\'s segments: asm/ntc_lib_ep.asm)');
		arrAsm.push(strIndent + 'DEFINE NTC_EP128');
	}
	if (String(objOptions.platform).toLowerCase() === 'zxn')
	{
		arrAsm.push('; the ZX Spectrum Next: NTC_ZXN defined (a DEFINE - sjasmplus\'s IFDEF tests those, not labels)');
		arrAsm.push(strIndent + 'DEFINE NTC_ZXN');
		// the Memory class's banks start above the program, the screen, Layer 2 and the low banks (bank 22,
		// page 44), or at Option Memory Paged's start bank
		var intFirstBank = zxnFirstBank();
		arrAsm.push('ZXN_MEMTOP\tequ ' + (blnZxnDos ? '#BA00' : '#BE00') + '\t\t; the top of the memory under the stack (ntc_plat_memtop): #BA00 with the FileSystem / Loader classes\' DOS area, #BE00 without (20261118-1)');
		arrAsm.push('ZXN_PROGPAGE\tequ 0\t\t; the Next\'s 8K page the program starts in (#0000): its six are ZXN_PROGPAGE .. + 5 (20261116-7: it was 16)');
		arrAsm.push('ZXN_FIRSTBANK\tequ ' + intFirstBank + '\t\t; first free 16K bank (page ' + (2 * intFirstBank) + '), ' + (((objPageWindow !== null) && (objPageWindow.startbank >= 2)) ? 'Option Memory Paged\'s start bank' : 'above the program/screen/low banks'));
		arrAsm.push('ZXN_MAXBANK\tequ ' + (112 - intFirstBank) + '\t\t; scan range: banks ' + intFirstBank + '-111 (a 2MB Next has 112 16K banks, pages 0-223; the MMU has no page past 223 - a higher page number is not RAM)');
	}
	if ((String(objOptions.platform).toLowerCase() === 'zxn') || objPlat.islc)
	{
		arrAsm.push('; the interrupt handler passes 1 in C at a frame\'s interrupt (ntc_isl_tick: not the CPC\'s vertical sync)');
		arrAsm.push(strIndent + 'DEFINE NTC_ISLC');
	}
	arrAsm.push('NTC_CPMGFX\tequ ' + (cpmLike() ? 1 : 0) + '\t\t; 1 = CP/M: Graphics draws on an Amstrad CPC\'s screen (2.2: #C000, Plus: block 1 from common memory)');
	if (blnM68k)
	{
		// the 68000: the switch to the real stack (for jsr) and back, defined before any use
		if (blnArm)
		{
			// the ARM: SP is the real stack all the time (the thread pointer is r10), so the two are empty
			arrAsm.push(strIndent + '.macro NTC_RS');
			arrAsm.push(strIndent + '.endm');
			arrAsm.push(strIndent + '.macro NTC_TS');
			arrAsm.push(strIndent + '.endm');
		}
		else if (blnX86)
		{
			arrAsm.push('%macro NTC_RS 0\t\t\t; the real stack: the thread position kept in ntc_ip');
			arrAsm.push(strIndent + 'mov [ntc_ip], esp');
			arrAsm.push(strIndent + 'mov esp, [ntc_csp]');
			arrAsm.push('%endmacro');
			arrAsm.push('%macro NTC_TS 0\t\t\t; back to the thread');
			arrAsm.push(strIndent + 'mov esp, [ntc_ip]');
			arrAsm.push('%endmacro');
		}
		else
		{
		arrAsm.push('NTC_RS\t\tmacro\t\t\t; the real stack: the thread position kept in ntc_ip');
		arrAsm.push(strIndent + 'move.l sp, ntc_ip');
		arrAsm.push(strIndent + 'movea.l ntc_csp, sp');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_TS\t\tmacro\t\t\t; back to the thread');
		arrAsm.push(strIndent + 'movea.l ntc_ip, sp');
		arrAsm.push(strIndent + 'endm');
		}
	}
	if (blnWin)
	{
		// the 6502 with an REU: the same macros for a thread in the windows ($0100-$01BF) and the
		// real stack above them ($01C0-$01FF); the 45GS02 only instructions as macros
		arrAsm.push('NTC_C64\t\tequ 1\t\t; the plain 6502: the thread comes through the REU windows (asm/ntc_lib_m65.asm)');
		arrAsm.push('NTC_RS\t\tmacro\t\t\t; the real stack: the thread position kept in ntc_ip');
		arrAsm.push(strIndent + 'tsx');
		arrAsm.push(strIndent + 'stx ntc_ip');
		arrAsm.push(strIndent + 'ldx #$FF');
		arrAsm.push(strIndent + 'txs');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_TS\t\tmacro\t\t\t; back to the thread (A is kept)');
		arrAsm.push(strIndent + 'ldx ntc_ip');
		arrAsm.push(strIndent + 'txs');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_POP\t\tmacro\t\t\t; the next thread word into the base page word \\1');
		arrAsm.push(strIndent + 'pla');
		arrAsm.push(strIndent + 'sta \\1');
		arrAsm.push(strIndent + 'pla');
		arrAsm.push(strIndent + 'sta \\1+1');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_POS\t\tmacro\t\t\t; the thread position (the next word\'s) into Y:X. Uses A');
		arrAsm.push(strIndent + 'tsx');
		arrAsm.push(strIndent + 'inx');
		arrAsm.push(strIndent + 'txa');
		arrAsm.push(strIndent + 'and #$3F');
		arrAsm.push(strIndent + 'ora ntc_wb');
		arrAsm.push(strIndent + 'tax');
		arrAsm.push(strIndent + 'ldy ntc_wb+1');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_INW\t\tmacro\t\t\t; the base page word \\1 + 1 (no register used)');
		arrAsm.push(strIndent + 'inc \\1');
		arrAsm.push(strIndent + 'bne ntc_iw\\@');
		arrAsm.push(strIndent + 'inc \\1+1');
		arrAsm.push('ntc_iw\\@:');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_DEW\t\tmacro\t\t\t; the base page word \\1 - 1 (no register used)');
		arrAsm.push(strIndent + 'inc \\1');
		arrAsm.push(strIndent + 'dec \\1');
		arrAsm.push(strIndent + 'bne ntc_dw\\@');
		arrAsm.push(strIndent + 'dec \\1+1');
		arrAsm.push('ntc_dw\\@:');
		arrAsm.push(strIndent + 'dec \\1');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_MULGO\tmacro\t\t\t; NTC_MULP = NTC_MULA * NTC_MULB (ntc_mulsw). Uses A');
		arrAsm.push(strIndent + 'lda #<ntc_mg\\@');
		arrAsm.push(strIndent + 'sta ntc_mret');
		arrAsm.push(strIndent + 'lda #>ntc_mg\\@');
		arrAsm.push(strIndent + 'sta ntc_mret+1');
		arrAsm.push(strIndent + 'jmp ntc_mulsw');
		arrAsm.push('ntc_mg\\@:');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_LOTIN\tmacro\t\t\t; a kernel Sub\'s start: the caller\'s lot kept in \\1, the kernel\'s the one running');
		arrAsm.push(strIndent + 'lda ntc_wlot');
		arrAsm.push(strIndent + 'sta \\1');
		arrAsm.push(strIndent + 'beq ntc_li\\@');
		arrAsm.push(strIndent + 'lda #0');
		arrAsm.push(strIndent + 'sta ntc_wlot');
		arrAsm.push(strIndent + 'sta ntc_wb+1\t\t; (the window in use is another lot\'s: let go)');
		arrAsm.push('ntc_li\\@:');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_LOTOUT\tmacro\t\t\t; its end: the caller\'s lot back');
		arrAsm.push(strIndent + 'lda \\1');
		arrAsm.push(strIndent + 'beq ntc_lo\\@');
		arrAsm.push(strIndent + 'sta ntc_wlot');
		arrAsm.push(strIndent + 'lda #0');
		arrAsm.push(strIndent + 'sta ntc_wb+1');
		arrAsm.push('ntc_lo\\@:');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_MULGO16\tmacro\t\t\t; the same, 16 bits each (ntc_mulsw16). Uses A');
		arrAsm.push(strIndent + 'lda #<ntc_mh\\@');
		arrAsm.push(strIndent + 'sta ntc_mret');
		arrAsm.push(strIndent + 'lda #>ntc_mh\\@');
		arrAsm.push(strIndent + 'sta ntc_mret+1');
		arrAsm.push(strIndent + 'jmp ntc_mulsw16');
		arrAsm.push('ntc_mh\\@:');
		arrAsm.push(strIndent + 'endm');
	}
	if (blnM65 && !blnWin)
	{
		// the 45GS02's own instructions, as the macros the plain 6502 has code for
		arrAsm.push('NTC_INW\t\tmacro');
		arrAsm.push(strIndent + 'inw \\1');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_DEW\t\tmacro');
		arrAsm.push(strIndent + 'dew \\1');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_MULGO\tmacro\t\t\t; (the hardware multiplier has the product at once)');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_MULGO16\tmacro');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_MULA\tequ $D770\t\t; the hardware multiplier: A, B, the product');
		arrAsm.push('NTC_MULB\tequ $D774');
		arrAsm.push('NTC_MULP\tequ $D778');
	}
	if (blnM65 && !blnWin)
	{
		// the 45GS02: the switch to the real stack (for jsr) and back, and taking a word off the
		// thread, defined before any use (asm/ntc_lib_m65.asm, the platform classes' #asm)
		arrAsm.push('NTC_RS\t\tmacro\t\t\t; the real stack: the thread position kept in ntc_ip');
		arrAsm.push(strIndent + 'tsx');
		arrAsm.push(strIndent + 'stx ntc_ip');
		arrAsm.push(strIndent + 'tsy');
		arrAsm.push(strIndent + 'sty ntc_ip+1');
		arrAsm.push(strIndent + 'ldx ntc_csp');
		arrAsm.push(strIndent + 'txs');
		arrAsm.push(strIndent + 'ldy ntc_csp+1');
		arrAsm.push(strIndent + 'tys');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_TS\t\tmacro\t\t\t; back to the thread (A and the flags are kept)');
		arrAsm.push(strIndent + 'ldx ntc_ip');
		arrAsm.push(strIndent + 'txs');
		arrAsm.push(strIndent + 'ldy ntc_ip+1');
		arrAsm.push(strIndent + 'tys');
		arrAsm.push(strIndent + 'endm');
		arrAsm.push('NTC_POP\t\tmacro\t\t\t; the next thread word into the base page word \\1');
		arrAsm.push(strIndent + 'pla');
		arrAsm.push(strIndent + 'sta \\1');
		arrAsm.push(strIndent + 'pla');
		arrAsm.push(strIndent + 'sta \\1+1');
		arrAsm.push(strIndent + 'endm');
	}
	arrAsm.push('');
	// the options in a fixed order, wherever they are in the source: the stack first (the
	// ROM start runs on it), then the ROMs, then the program
	var intStartAt = arrAsm.length;		// (the 68000's start replaces the Z80 one below)
	arrAsm.push('ntc_start:');
	if ((platIs('cpc') || (['cpcmin', 'cpcfw'].indexOf(String(objOptions.platform).toLowerCase()) >= 0)) && (parseInt(String(objOptions.org).replace(/^#|^&H|^0x/i, ''), 16) === 0x40))
	{
		// the bank switch every 64K bank and main RAM share (CyborgOS, docs/cyborgos.md): the
		// side handing over pushes where it carries on, keeps SP at its own #0042, loads BC with
		// the other side's RAM setting and jumps to #0044; after the out the next byte comes
		// from the other side's #0046 - here main RAM's own landing: its SP back, ret
		arrAsm.push(strIndent + 'jr ntc_start2');
		arrAsm.push('ntc_bk_sp:\t\tdw 0\t\t\t; #0042: main RAM\'s SP while a bank runs');
		arrAsm.push('ntc_bk_out:');
		arrAsm.push(strIndent + 'out (c), c\t\t; #0044: BC = the other side\'s RAM setting');
		arrAsm.push(strIndent + 'jp ntc_bk_land\t\t; #0046: main RAM switched in');
		arrAsm.push('ntc_bk_land:');
		arrAsm.push(strIndent + 'ld sp, (ntc_bk_sp)');
		arrAsm.push(strIndent + 'ret\t\t\t\t; to where main RAM handed over');
		arrAsm.push(strIndent + 'ASSERT ntc_bk_out == #0044, "the bank switch must be at #0044"');
		arrAsm.push('ntc_start2:');
	}
	else if ((String(objOptions.platform).toLowerCase() === 'zxn') && (parseInt(String(objOptions.org).replace(/^#|^&H|^0x/i, ''), 16) === 0x40))
	{
		// ZX Next: the CPM<->hypervisor switch is a PIVOT, not the CPC's atomic full-64K flip. The
		// Next has no gate array and no shared/common memory, so the single instruction that has to
		// fit in CP/M page zero can only re-map the one 8K slot it is executing from. It MUST be the
		// pivot slot - with no common area, there is nowhere else to jump to.
		// CPM -> hypervisor (this glue): the task, running in its own slot 0, hits #0044 = a single
		// `nextreg #50, 16` that maps the hypervisor's slot-0 page (16) in. It takes no registers, so
		// A/DE/HL pass straight through as the message. The very next byte (#0048) is now the
		// hypervisor's own slot 0 = the receiver, which maps the hypervisor's other seven resting
		// pages back (slots 1-5 = 17..21, slot 6 = 10, slot 7 = 11, from the boot MMU map) and lands
		// on its SP. The slot 0 we are now in never flips here, so the message rests in its scratch
		// across the slot 1-7 remap - no alternate-set carry needed.
		// hypervisor -> task is the reverse-asymmetric half: it pivots on the HIGH slot (7) and lives
		// in the task's stub (sb_hin), reached from Run - not emitted here. High, so launching a task
		// never destroys the hypervisor's own low code mid-flip.
		arrAsm.push(';@@bkglue{');
		arrAsm.push(strIndent + 'jr ntc_start2\t\t; #0040 (2 bytes): over the glue');
		arrAsm.push('ntc_bk_sp:\t\tdw 0\t\t\t; #0042: this bank\'s SP while another runs');
		arrAsm.push('ntc_bk_out:');
		arrAsm.push(strIndent + 'db #08\t\t\t; #0044: ex af, af - stash A + FLAGS (carry = far-call / interrupt) to the alternate set, before the port flip clobbers A');
		arrAsm.push(strIndent + 'ld bc, #243B\t\t; PIVOT via the MMU ports (no Z80N opcode): select MMU slot 0 (#50)');
		arrAsm.push(strIndent + 'ld a, #50');
		arrAsm.push(strIndent + 'out (c), a');
		arrAsm.push(strIndent + 'inc b\t\t\t; #253B');
		arrAsm.push(strIndent + 'ld a, ZXN_PROGPAGE\t\t; the hypervisor\'s slot-0 page; slot 0 flips HERE - next byte is the receiver');
		arrAsm.push(strIndent + 'out (c), a');
		arrAsm.push('ntc_bk_recv:\t\t\t; now running in the hypervisor\'s slot 0 (A + FLAGS already in the alternate set)');
		arrAsm.push(strIndent + 'ld (ntc_bk_svd), de\t; DE / HL message to slot-0 scratch (slot 0 stays the hypervisor here)');
		arrAsm.push(strIndent + 'ld (ntc_bk_svh), hl');
		arrAsm.push(strIndent + 'ld hl, ntc_bk_hpg\t; the hypervisor\'s resting pages, slots 1-7');
		arrAsm.push(strIndent + 'ld bc, #243B\t\t; NextReg select port (#253B = value)');
		arrAsm.push(strIndent + 'ld d, #51\t\t; slot register 1');
		arrAsm.push('ntc_bk_rc1:');
		arrAsm.push(strIndent + 'ld a, d');
		arrAsm.push(strIndent + 'out (c), a\t\t; select the slot register');
		arrAsm.push(strIndent + 'inc b\t\t\t; #253B');
		arrAsm.push(strIndent + 'ld a, (hl)');
		arrAsm.push(strIndent + 'out (c), a\t\t; = its resting page');
		arrAsm.push(strIndent + 'dec b\t\t\t; #243B');
		arrAsm.push(strIndent + 'inc hl');
		arrAsm.push(strIndent + 'inc d');
		arrAsm.push(strIndent + 'ld a, d');
		arrAsm.push(strIndent + 'cp #58\t\t\t; slots #51..#57 (1..7) done? (clobbers flags - carry safe in AF\\\')');
		arrAsm.push(strIndent + 'jr nz, ntc_bk_rc1');
		arrAsm.push(strIndent + 'ld de, (ntc_bk_svd)');
		arrAsm.push(strIndent + 'ld hl, (ntc_bk_svh)');
		arrAsm.push(strIndent + 'db #08\t\t\t; ex af, af - A + FLAGS back (IX untouched throughout = also preserved)');
		arrAsm.push('ntc_bk_land:');
		arrAsm.push(strIndent + 'ld sp, (ntc_bk_sp)\t; the hypervisor\'s own SP');
		arrAsm.push(strIndent + 'ret\t\t\t\t; to where it handed over (Run\'s rn_back), A/DE/IX + carry intact');
		arrAsm.push(strIndent + 'ASSERT ntc_bk_out == #0044, "the bank switch must be at #0044"');
		arrAsm.push('ntc_bk_svd:\t\tdw 0\t\t; DE / HL message held across the slot 1-7 remap');
		arrAsm.push('ntc_bk_svh:\t\tdw 0');
		arrAsm.push('ntc_bk_hpg:\t\tdb ZXN_PROGPAGE + 1, ZXN_PROGPAGE + 2, ZXN_PROGPAGE + 3, ZXN_PROGPAGE + 4, ZXN_PROGPAGE + 5, 10, 11\t; hypervisor resting pages, slots 1-7 (boot MMU map)');
		arrAsm.push(';@@bkglue}');
		arrAsm.push('ntc_start2:');
		arrAsm.push('ntc_bk_cold:');
	}
	arrAsm.push(strIndent + 'di');
	if (String(objPlat.boot || '').length > 0)
	{
		// (20261125-1) ;@boot name: the platform's own start code - the section of that name is put
		// here, at the program's very start (so it is in the first bytes loaded, whatever the
		// program's size), and runs on into the rest of the start code. It is not linked anywhere
		// else: what it needs later it keeps in itself. Still on the stack the program was started
		// with (the platform's real stack is set after it)
		arrAsm.push('@@BOOT@@');
	}
	if (objOptions.library === 'rom')
	{
		arrAsm.push(strIndent + 'call ntc_rj_find\t\t; Library: ROM - find the ROM, patch the jump block');
		arrAsm.push(strIndent + 'jr nc, ntc_rj_ok');
		arrAsm.push(strIndent + 'ei');
		arrAsm.push(strIndent + 'ret\t\t\t\t; no ROM (the message is shown): back to the caller');
		arrAsm.push('ntc_rj_ok:');
		arrAsm.push(strIndent + 'di\t\t\t\t; (KL ROM SELECT lets interrupts in again)');
		arrAsm.push(strIndent + 'ld hl, ntc_rj_exit');
		arrAsm.push(strIndent + 'push hl\t\t\t; End comes back here: the caller\'s ROM selection again');
	}
	if (objStack !== null)
	{
		arrAsm.push(strIndent + 'ld (ntc_ssp), sp\t\t; Option Stack: the caller\'s stack, for End');
		arrAsm.push(strIndent + 'ld sp, ' + objStack.addr + '\t\t; the stack from ' + hex4(objStack.addr) + ' down');
		arrAsm.push(strIndent + 'ld hl, ntc_sback');
		arrAsm.push(strIndent + 'push hl\t\t\t; End returns here, then to the caller');
		arrAsm.push(strIndent + 'ASSERT (' + objStack.addr + ' <= ntc_start) || (' + objStack.addr + ' >= ntc_free + 64), "Option Stack ' + hex4(objStack.addr) + ' is in the program or its arrays, or less than 64 bytes above their end (' + objStack.file + ' line ' + objStack.line + ')"');
	}
	else if (String(objPlat.stack).length > 0)
	{
		arrAsm.push(strIndent + 'ld sp, ' + objPlat.stack + '\t\t; the platform\'s own real stack');
	}
	if (objPlat.rom)
	{
		arrAsm.push(strIndent + 'ld hl, ntc_rimg\t\t; ROM: the RAM image (variables, code that runs from RAM) to RAM');
		arrAsm.push(strIndent + 'ld de, ntc_rimg_ram');
		arrAsm.push(strIndent + 'ld bc, ntc_rimg_end - ntc_rimg + 1\t; (+ 1: never 0)');
		arrAsm.push(strIndent + 'ldir');
		arrAsm.push(strIndent + 'ld hl, ntc_rimg_rend\t\t; and the variables with no value cleared');
		arrAsm.push(strIndent + 'ld de, ntc_rimg_rend + 1');
		arrAsm.push(strIndent + 'ld bc, ntc_rbss_end - ntc_rimg_rend + 1');
		arrAsm.push(strIndent + 'ld (hl), 0');
		arrAsm.push(strIndent + 'ldir');
	}
	arrAsm.push(strIndent + 'ld (ntc_csp), sp');
	if (cpmLike() && (objProcModes['system.commandline'] !== undefined))
	{
		arrAsm.push(strIndent + 'call ntc_cmdsave\t\t; System.CommandLine: the command tail, before anything overwrites it');
	}
	if (arrRomEnable !== null)
	{
		// RUN" of a binary resets the firmware: the background ROMs (AMSDOS ...) are gone.
		// A program that was CALLed still has them (CAS IN OPEN is AMSDOS's far call, #DF)
		arrAsm.push(strIndent + 'ld a, (#BC77)\t\t; Option RomEnable: start the ROMs again');
		arrAsm.push(strIndent + 'cp #DF\t\t\t; AMSDOS has the cassette calls: they are running');
		arrAsm.push(strIndent + 'jp z, ntc_roms_on');
		arrAsm.push(strIndent + 'ei');
		if (objProcModes['loader.load'] !== undefined)
		{
			// the Loader class loads from where the program was run: AMSDOS's drive (its data area
			// is still where #BE7D points, RUN" doesn't clear it) is kept and put back when it runs again
			arrAsm.push(strIndent + 'ld hl, (#BE7D)\t\t; Loader: the drive AMSDOS was on (its data area: #A000 or above, else it never ran)');
			arrAsm.push(strIndent + 'ld a, h');
			arrAsm.push(strIndent + 'cp #A0');
			arrAsm.push(strIndent + 'jr c, ntc_roms_nodrv');
			arrAsm.push(strIndent + 'ld a, (hl)');
			arrAsm.push(strIndent + 'ld (ntc_roms_drvb), a');
			arrAsm.push('ntc_roms_nodrv:');
		}
		if (objOptions.library === 'rom')
		{
			arrAsm.push(strIndent + 'ld de, #A5F0\t\t; the lowest address the ROMs may use (the keyword ROM\'s RAM is below)');
		}
		else
		{
			arrAsm.push(strIndent + 'ld de, ntc_free\t\t; the lowest address the ROMs may use (above the arrays)');
		}
		arrAsm.push(strIndent + 'ld hl, #ABFF\t\t; the highest (as usual for AMSDOS: it takes about #A700-#ABFF)');
		if (arrRomEnable[0] === 'all')
		{
			arrAsm.push(strIndent + 'call #BCCB\t\t; KL ROM WALK: every background ROM');
		}
		else
		{
			arrRomEnable.forEach(function(intRom_a)
			{
				arrAsm.push(strIndent + 'ld c, ' + intRom_a);
				arrAsm.push(strIndent + 'call #BCCE\t\t; KL INIT BACK: ROM ' + intRom_a + ' (DE / HL come back as the new limits)');
			});
		}
		// the ROMs took their RAM from #ABFF down: HL = the highest byte left. More ROMs than
		// AMSDOS (an IDE / SD interface's ...) may take more than #A700-#ABFF. cpcfw (library in
		// RAM): the event block and the top of free RAM (heap, Memory's tables) go under the
		// ROMs' RAM - stopped only when the program and its arrays reach it. Elsewhere (cpcmin,
		// Library: ROM - the ROM's RAM is fixed): #A600 and up must be left free
		arrAsm.push(strIndent + 'inc hl\t\t\t; the first byte the ROMs took');
		arrAsm.push(strIndent + 'ld (ntc_roms_at), hl');
		arrAsm.push(strIndent + 'ld de, #A000\t\t; <--- CHANGED (20261210-1: was #A600)  the ceiling as built');
		arrAsm.push(strIndent + 'or a');
		arrAsm.push(strIndent + 'sbc hl, de');
		arrAsm.push(strIndent + 'jp nc, ntc_roms_fit\t; the ROMs took no more than down to #A000: as built');
		if ((objOptions.platform === 'cpcfw') && (objOptions.library !== 'rom'))
		{
			objUsedT['ntc_plat_data'] = true;
			arrAsm.push(strIndent + 'ld hl, (ntc_roms_at)');
			arrAsm.push(strIndent + 'ld de, -16');
			arrAsm.push(strIndent + 'add hl, de\t\t; the event block under the ROMs\' RAM: the new top');
			arrAsm.push(strIndent + 'ld (ntc_fwblk), hl');
			arrAsm.push(strIndent + 'ld (ntc_fwtop), hl');
			arrAsm.push(strIndent + 'ld de, ntc_free');
			arrAsm.push(strIndent + 'or a');
			arrAsm.push(strIndent + 'sbc hl, de');
			arrAsm.push(strIndent + 'jp nc, ntc_roms_fit\t; the program still ends below it');
		}
		arrAsm.push(strIndent + 'ld hl, ntc_roms_msg');
		arrAsm.push(strIndent + 'call ntc_roms_puts');
		arrAsm.push(strIndent + 'ld a, (ntc_roms_at + 1)');
		arrAsm.push(strIndent + 'call ntc_roms_hex');
		arrAsm.push(strIndent + 'ld a, (ntc_roms_at)');
		arrAsm.push(strIndent + 'call ntc_roms_hex');
		arrAsm.push(strIndent + 'ld hl, ntc_roms_msg2');
		arrAsm.push(strIndent + 'call ntc_roms_puts');
		arrAsm.push(strIndent + 'call #BB06\t\t; KM WAIT CHAR');
		arrAsm.push(strIndent + 'rst 0\t\t\t; (the machine starts again)');
		arrAsm.push('ntc_roms_puts:');
		arrAsm.push(strIndent + 'ld a, (hl)');
		arrAsm.push(strIndent + 'or a');
		arrAsm.push(strIndent + 'ret z');
		arrAsm.push(strIndent + 'call #BB5A\t\t; TXT OUTPUT');
		arrAsm.push(strIndent + 'inc hl');
		arrAsm.push(strIndent + 'jr ntc_roms_puts');
		arrAsm.push('ntc_roms_hex:');
		arrAsm.push(strIndent + 'push af');
		arrAsm.push(strIndent + 'rrca');
		arrAsm.push(strIndent + 'rrca');
		arrAsm.push(strIndent + 'rrca');
		arrAsm.push(strIndent + 'rrca');
		arrAsm.push(strIndent + 'call ntc_roms_dig');
		arrAsm.push(strIndent + 'pop af');
		arrAsm.push('ntc_roms_dig:');
		arrAsm.push(strIndent + 'and 15');
		arrAsm.push(strIndent + 'add a, #90');
		arrAsm.push(strIndent + 'daa');
		arrAsm.push(strIndent + 'adc a, #40');
		arrAsm.push(strIndent + 'daa');
		arrAsm.push(strIndent + 'jp #BB5A');
		arrAsm.push('ntc_roms_at:\tdw 0');
		if (objProcModes['loader.load'] !== undefined)
		{
			arrAsm.push('ntc_roms_drvb:\tdb #FF\t\t; Loader: the drive AMSDOS was on (#FF: none)');
		}
		arrAsm.push('ntc_roms_msg:\tdb "The ROMs\' RAM reaches down to #", 0');
		arrAsm.push('ntc_roms_msg2:\tdb ": no room for this program", 13, 10, "(fewer ROMs, or a smaller program)", 13, 10, "Press a key", 13, 10, 0');
		arrAsm.push('ntc_roms_fit:');
		if (objProcModes['loader.load'] !== undefined)
		{
			arrAsm.push(strIndent + 'ld a, (ntc_roms_drvb)\t; Loader: AMSDOS back on the drive it was on (0 or 1; anything else: left)');
			arrAsm.push(strIndent + 'cp 2');
			arrAsm.push(strIndent + 'jr nc, ntc_roms_drv');
			arrAsm.push(strIndent + 'ld hl, (#BE7D)');
			arrAsm.push(strIndent + 'ld c, a');
			arrAsm.push(strIndent + 'ld a, h');
			arrAsm.push(strIndent + 'cp #A0');
			arrAsm.push(strIndent + 'jr c, ntc_roms_drv');
			arrAsm.push(strIndent + 'ld (hl), c');
			arrAsm.push('ntc_roms_drv:');
		}
		arrAsm.push(strIndent + 'di');
		arrAsm.push(strIndent + 'IF NTC_PLATRSV == 0\t\t; (with the platform\'s #A600-#BFFF Reserved in the map, the build goes round it)');
		arrAsm.push(strIndent + 'ASSERT ntc_free <= #A000, "Option ROM Enable: the program and its arrays must end below #A000 (the ROMs take their RAM from #ABFF down)"');		// <--- CHANGED (20261210-1: was #A600)
		arrAsm.push(strIndent + 'ENDIF');
		arrAsm.push('ntc_roms_on:');
	}
	if (blnGosub)
	{
		arrAsm.push(strIndent + 'ld hl, ntc_gstack_top');
		arrAsm.push(strIndent + 'ld (ntc_gsp), hl');
	}
	if ((strStartMode === 'n') && (String(objPlat.ints) !== '0'))
	{
		arrAsm.push(strIndent + 'ld a, 1');
		arrAsm.push(strIndent + 'ld (ntc_nmode), a\t\t; normal mode: waits let interrupts in');
	}
	else if ((strStartMode === 'n') && (String(objPlat.ints) === '0'))
	{
		arrAsm.push(strIndent + '; (;@ints 0: ' + objOptions.platform + ' never lets interrupts in - ntc_nmode stays 0, the waits are the platform\'s)');
	}
	if (arrIslots.length > 0)
	{
		arrAsm.push(strIndent + '; Option Class Interrupt: the classes\' Tick subs, run at safe points (normal mode)');
		arrIslots.forEach(function(objSlot_a, intSlot_a)
		{
			if (objSlot_a.tick === undefined)
			{
				return;
			}
			if (objSlot_a.share)
			{
				arrAsm.push(strIndent + 'ld hl, #8000 + ' + objSlot_a.share + '\t\t; ' + objSlot_a.module + ': shared, weight ' + objSlot_a.share + ' (turns in the interrupts no fixed class uses)');
				arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8 + 2) + '), hl');
				arrAsm.push(strIndent + 'ld hl, 0');
				arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8) + '), hl');
				arrAsm.push(strIndent + 'ld hl, ' + procLabel(objSlot_a.tick, 'n') + '_c');
				arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8 + 6) + '), hl');
				return;
			}
			arrAsm.push(strIndent + 'ld hl, ' + ((objSlot_a.rate === 0) ? 0 : Math.max(1, Math.round(irqRate() / objSlot_a.rate))) + '\t\t; ' + objSlot_a.module + ': ' + ((objSlot_a.rate === 0) ? 'every frame' : ('every ' + Math.max(1, Math.round(irqRate() / objSlot_a.rate)) + ' interrupts')));
			arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8 + 2) + '), hl');
			arrAsm.push(strIndent + 'ld hl, ' + (((objSlot_a.rate === 0) ? 0 : Math.max(1, Math.round(irqRate() / objSlot_a.rate))) + intSlot_a + 1) + '\t\t\t; the first after one period (+ the slot, so they take turns)');
			arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8) + '), hl');
			arrAsm.push(strIndent + 'ld hl, ' + procLabel(objSlot_a.tick, 'n') + '_c');
			arrAsm.push(strIndent + 'ld (ntc_isl + ' + (intSlot_a * 8 + 6) + '), hl');
		});
		arrAsm.push(strIndent + 'ld a, ' + arrIslots.length);
		arrAsm.push(strIndent + 'ld (ntc_isln), a');
		if (arrIslots.some(function(o_a) { return o_a.share; }))
		{
			arrAsm.push(strIndent + 'ld a, ' + arrIslots.filter(function(o_a) { return o_a.share; }).length);
			arrAsm.push(strIndent + 'ld (ntc_islshn), a\t\t; shared classes');
		}
		arrAsm.push(strIndent + ((objOptions.library === 'rom') ? 'ld hl, (ntc_isl_tick + 1)\t; (Library: ROM: its address in the ROM - the jump block, low in RAM, is hidden by the lower ROM in the interrupt)' : 'ld hl, ntc_isl_tick'));
		arrAsm.push(strIndent + 'ld (ntc_irqv), hl\t\t; the interrupt handler counts for them');
		objUsedT['ntc_islots'] = true;
		if (strStartMode === 't')
		{
			arrWarnings.push({ file: arrIslots[0].file, line: arrIslots[0].line, msg: 'Option Class Interrupt: Tick only runs in normal mode, and this program starts in turbo mode' });
		}
	}
	if (irqNeeded())
	{
		arrAsm.push(strIndent + 'ld ix, ntc_go');
		arrAsm.push(strIndent + 'jp ntc_plat_irqon\t\t; interrupt handler for normal mode');
		arrAsm.push('ntc_go:');
	}
	if (blnHighCode)
	{
		// Option HighCode: the code for #C000-#FFFF is in the file at #4000-#7FFF (round the
		// window data, at the same offsets: highLayout) - copied up before any of it runs, and the
		// screen moved to #4000 (the firmware's text, Mode, Cls go there from now on)
		arrAsm.push(strIndent + 'call #B903\t\t; KL U ROM DISABLE: #C000 is RAM to run (RUN" may leave a ROM on there)');
		arrAsm.push(strIndent + 'ld hl, #4000');
		arrAsm.push(strIndent + 'ld de, #C000');
		arrAsm.push(strIndent + 'ld bc, #4000');
		arrAsm.push(strIndent + 'ldir\t\t\t; Option HighCode: #C000-#FFFF\'s code up from the file');
		arrAsm.push(strIndent + 'ld a, #40');
		arrAsm.push(strIndent + 'call #BC08\t\t; SCR SET BASE: the screen at #4000');
		arrAsm.push(strIndent + 'di');
	}
	arrAsm.push(strIndent + 'ld sp, main_thread');
	arrAsm.push(strIndent + 'ret');
	if (blnM68k)
	{
		// the 68000: the platform's start code has set up the machine and comes here in user
		// mode on the real stack; the thread starts
		arrAsm.splice(intStartAt);
		arrAsm.push('ntc_start:');
		if (blnArm)
		{
			// the ARM: the thread pointer is r10; SP stays the real stack
			arrAsm.push(strIndent + 'ldr r10, =main_thread');
			arrAsm.push(strIndent + 'ldr pc, [r10], #4');
			arrAsm.push(strIndent + '.ltorg');
		}
		else
		{
		arrAsm.push(strIndent + 'move.l sp, ntc_csp\t\t; the real stack (the library\'s jsr calls)');
		arrAsm.push(strIndent + 'lea main_thread, sp');
		arrAsm.push(strIndent + 'rts');
		}
		objStack = null;
	}
	if (blnM65)
	{
		// the 45GS02: the platform's start code has taken the machine over and comes here on the
		// real stack (16 bits); the thread starts: SP = main_thread - 1, rts
		arrAsm.splice(intStartAt);
		arrAsm.push('ntc_start:');
		if (blnWin)
		{
			// the 6502 with an REU: the platform's start code has put the thread in the REU and
			// emptied the windows; the first piece comes into one
			arrAsm.push(strIndent + 'ldx #<main_thread');
			arrAsm.push(strIndent + 'ldy #>main_thread');
			arrAsm.push(strIndent + 'jmp ntc_goxy');
		}
		else
		{
		arrAsm.push(strIndent + 'tsx\t\t\t\t; the real stack (the library\'s jsr calls)');
		arrAsm.push(strIndent + 'stx ntc_csp');
		arrAsm.push(strIndent + 'tsy');
		arrAsm.push(strIndent + 'sty ntc_csp+1');
		arrAsm.push(strIndent + 'ldx #<(main_thread-1)');
		arrAsm.push(strIndent + 'txs');
		arrAsm.push(strIndent + 'ldy #>(main_thread-1)');
		arrAsm.push(strIndent + 'tys');
		arrAsm.push(strIndent + 'rts');
		}
		objStack = null;
	}
	if (objStack !== null)
	{
		arrAsm.push('ntc_sback:\t\t\t; End with Option Stack: back to the caller\'s stack');
		arrAsm.push(strIndent + 'ld sp, (ntc_ssp)');
		arrAsm.push(strIndent + 'ret');
		arrAsm.push('ntc_ssp:\t\tdw 0');
	}
	arrAsm.push('');
	arrAsm.push('; ============================================================');
	arrAsm.push('; Main Thread');
	arrAsm.push('; ============================================================');
	arrAsm.push('');
	var strDW = blnM68k ? 'dc.l ' : 'dw ';		// a thread word: the 68000's are longs
	var strCW = blnM65 ? '-1' : '';				// after a code word: the 45GS02's rts goes to the word + 1
	arrAsm.push('main_thread:');
	for (intI = 0; intI < arrOut.length; intI++)
	{
		if (objPlat.scrinit && (arrOut[intI].t === 'kw') && (NTC_SCREEN_KEYWORDS.indexOf(arrOut[intI].kw) > -1))
		{
			strName = 'kw_scrinit' + (((strStartMode === 'n') && isModeKw('kw_scrinit')) ? '_n' : '');
			arrAsm.push(strIndent + strDW + strName + strCW + '\t\t; mode 1, ROMs off, clear screen');
			if (strStartMode === 'n')
			{
				objUsedN['kw_scrinit'] = true;
			}
			else
			{
				objUsedT['kw_scrinit'] = true;
			}
			intBytes += 2;
			if ((objOptions.platform === 'zxn') && !blnZxnFs)
			{
				// the Next's text screen is used: its text and font (#E000-#F3FF) are not the program's
				arrReserve.push({ start: 0xE000, size: 0x1400, file: 'platform zxn (the text screen)', line: 0, skip: false, plat: true });
			}
			break;
		}
	}

	if (arrDecl.some(function(objItem_a) { return bssSize(objItem_a) > 0; }))
	{
		arrAsm.push(strIndent + strDW + 'kw_bssinit' + strCW + ', ntc_bss, ntc_bss_size\t\t; the arrays: do they fit, clear them');
		objUsedT['kw_bssinit'] = true;
		intBytes += 6;
	}

	// ByRef in place: an operand that names a by-reference parameter of the procedure being laid
	// out is one the call stub fills (ld (site), hl): the word gets a label, 0 stands there
	var strRefBody = '';
	var intRefSite = 0;
	function refSites(objItem_a)
	{
		var strLabel = '';

		objItem_a.args.forEach(function(strArg_a, intArg_a)
		{
			var arrM = String(strArg_a).match(/^\s*([A-Za-z_]\w*)\s*(?:([+-])\s*(.+?))?\s*$/);

			if (!arrM || (objRefLabel[arrM[1]] === undefined) || (objRefLabel[arrM[1]] !== objBodyProc[strRefBody]))
			{
				return;
			}
			if (strLabel === '')
			{
				intRefSite++;
				strLabel = 'ntc_rf' + intRefSite;
				arrAsm.push(strLabel + ':');
			}
			objRefSites[strRefBody] = objRefSites[strRefBody] || {};
			objRefSites[strRefBody][arrM[1]] = objRefSites[strRefBody][arrM[1]] || [];
			objRefSites[strRefBody][arrM[1]].push({ at: strLabel + ' + ' + (2 * (1 + intArg_a)), off: arrM[2] ? (arrM[2] + ' ' + arrM[3]) : '' });
			objItem_a.args[intArg_a] = '0';
		});
	}

	for (intI = 0; intI < arrOut.length; intI++)
	{
		objItem = arrOut[intI];

		// normal mode: a long run without a branch gets a safe point
		if ((objItem.t === 'kw') || (objItem.t === 'stub'))
		{
			if ((objItem.mode === 'n') && (objItem.t === 'kw') && !isModeKw(objItem.kw) && (objItem.kw !== 'kw_goto'))
			{
				intStraight++;
				if (intStraight >= 32)
				{
					arrAsm.push(strIndent + 'dw kw_irq' + strCW + '\t\t; let interrupts in');
					objUsedT['kw_irq'] = true;
					intBytes += 2;
					intStraight = 0;
				}
			}
			else
			{
				intStraight = 0;
			}
		}
		else if (objItem.t === 'label')
		{
			intStraight = 0;
			if (objBodyProc[objItem.name] !== undefined)
			{
				strRefBody = objItem.name;		// a procedure's body starts: its by-reference parameters' operands are filled by its stub
			}
		}
		if (((objItem.t === 'kw') || (objItem.t === 'stub')) && (strRefBody !== ''))
		{
			refSites(objItem);
		}

		if ((objItem.t === 'kw') && (objItem.kw === 'kw_goto') && (objItem.args[0] !== 'ntc_badlabel'))
		{
			// GOTO: 1 word, jumps to a 2 instruction stub (ld sp, label / ret)
			arrAsm.push(strIndent + strDW + objItem.args[0] + '_go' + strCW);
			if (objGotoStubs[objItem.args[0]] === undefined)
			{
				objGotoStubs[objItem.args[0]] = true;
				arrGotoStubs.push(objItem.args[0]);
			}
			intBytes += 2;
			intKeywords++;
		}
		else if (objItem.t === 'kw')
		{
			strName = objItem.kw + (((objItem.mode === 'n') && isModeKw(objItem.kw)) ? '_n' : '');
			arrAsm.push(strIndent + strDW + [strName + strCW].concat(objItem.args).join(', '));
			if (objItem.kw.substr(0, 3) === 'fn_')
			{
				// asm keyword procedure: its code is with the #asm blocks
			}
			else if (objItem.mode === 'n')
			{
				objUsedN[objItem.kw] = true;
			}
			else
			{
				objUsedT[objItem.kw] = true;
			}
			intBytes += (1 + objItem.args.length) * 2;
			intKeywords++;
		}
		else if (objItem.t === 'stub')
		{
			arrAsm.push(strIndent + strDW + [objItem.name + strCW].concat(objItem.args).join(', '));
			if ((objItem.name === 'kw_turbo_on') || (objItem.name === 'kw_turbo_off'))
			{
				objUsedT[objItem.name] = true;
			}
			intBytes += (1 + objItem.args.length) * 2;
			intKeywords++;
		}
		else if (objItem.t === 'bp')
		{
			arrAsm.push(strIndent + strDW + objItem.name + strCW);
			intBytes += 2;
		}
		else if (objItem.t === 'zw')
		{
			arrGlyphLine = [];
			strText = '';
			for (intJ = 0; intJ < objItem.bytes.length; intJ++)
			{
				if (objItem.bytes[intJ] < 0)
				{
					arrGlyphLine.push('1');
					strText += '\\n';
				}
				else
				{
					arrGlyphLine.push(glyphLabel(objItem.bytes[intJ]));
					strText += String.fromCharCode(objItem.bytes[intJ]);
				}
				if (arrGlyphLine.length === 8)
				{
					arrAsm.push(strIndent + strDW + arrGlyphLine.join(', '));
					arrGlyphLine = [];
				}
			}
			arrGlyphLine.push('0');
			arrAsm.push(strIndent + strDW + arrGlyphLine.join(', ') + '\t\t; "' + strText + '"');
			intBytes += (objItem.bytes.length + 1) * 2;
		}
		else if (objItem.t === 'label')
		{
			if (objItem.rs)
			{
				arrAsm.push(objItem.rs + ':' + strIndent + strDW + '0\t\t; Option CompactCalls: the caller\'s thread position (ntc_pcall' + (objItem.blk ? 'b' : '') + ': the body follows it)');
				intBytes += 2;
				if (objItem.blk)
				{
					arrAsm.push(strIndent + strDW + objItem.blk.blk + '\t\t; the Integer parameters and locals, one block ...');
					arrAsm.push(strIndent + 'db ' + objItem.blk.np + ', ' + objItem.blk.nz + '\t\t; ... this many arguments copied in, this many words cleared');
					intBytes += 4;
				}
			}
			arrAsm.push(objItem.name + ':');
		}
		else if (objItem.t === 'ovl')
		{
			// an overlay class's procedure: its thread goes into the overlay (built at #4000)
			arrAsmMain = arrAsm;
			arrAsm = objOvlAsm[objItem.name];
		}
		else if (objItem.t === 'ovlend')
		{
			arrAsm = arrAsmMain;
		}
		else if (objItem.t === 'comment')
		{
			if (objItem.text.length === 0)
			{
				arrAsm.push('');
				arrAsm.push('; ============================================================');
			}
			else if (/^(sub|function|propget|proplet|propset) /.test(objItem.text))
			{
				arrAsm.push('; ' + objItem.text);
				arrAsm.push('; ============================================================');
				arrAsm.push('');
			}
			else
			{
				arrAsm.push('');
				arrAsm.push(strIndent + '; ' + objItem.text);
			}
		}
	}
	objUsedT['kw_stop'] = true;
	if (blnGosub)
	{
		objUsedT['ntc_gstack'] = true;
	}

	if (intPkMax > 0)
	{
		// ntc_pkin (a stub's way into a class in a page, the page in, SP = the body: dw block, length
		// first): ntc_pkbuf's parameters to the block in one LDIR, then the body. Main memory
		['t', 'n'].forEach(function(str_a)
		{
			if (objPkModes[str_a])
			{
				arrProcStubs.push('ntc_pkin_' + str_a + ':\t\t; parameters into a page: one LDIR');
				arrProcStubs.push('\t\t\tpop de');
				arrProcStubs.push('\t\t\tpop bc');
				arrProcStubs.push('\t\t\tld hl, ntc_pkbuf');
				arrProcStubs.push('\t\t\tldir');
				arrProcStubs.push('\t\t\t' + exitCode(str_a));
			}
		});
		arrProcStubs.push('ntc_pkbuf:\t\tds ' + intPkMax + '\t\t; the biggest set of them');
	}
	if (blnWin)
	{
		arrAsm.push('; (the end of the threads)');		// winLayout: what is above goes to the REU
	}
	if ((arrGotoStubs.length > 0) || (arrFastUse.length > 0) || (arrProcStubs.length > 0))
	{
		arrAsm.push('');
		arrAsm.push('; ============================================================');
		arrAsm.push('; Jump stubs (code, ROMable)');
		arrAsm.push(';   label_go: GOTO label');
		arrAsm.push(';   label_gs: GOSUB label, return point -> label_rs (RAM)');
		arrAsm.push(';   label_rt: RETURN from label');
		arrAsm.push(';   p_name_c: call a procedure, p_name_r: end of it');
		arrAsm.push(';   turbo mode ends with ret, normal mode with jp ntc_xn');
		arrAsm.push('; ============================================================');
		arrAsm.push('');
		for (intI = 0; intI < arrGotoStubs.length; intI++)
		{
			strMode_ = objLabelMode[arrGotoStubs[intI]] || 't';
			if (blnM68k)
			{
				arrAsm.push(arrGotoStubs[intI] + '_go:' + strIndent + 'lea ' + arrGotoStubs[intI] + ', sp');
				arrAsm.push(strIndent + 'rts');
				continue;
			}
			if (blnWin)
			{
				arrAsm.push(arrGotoStubs[intI] + '_go:' + strIndent + 'ldx #<' + arrGotoStubs[intI]);
				arrAsm.push(strIndent + 'ldy #>' + arrGotoStubs[intI]);
				arrAsm.push(strIndent + 'jmp ntc_goxy');
				continue;
			}
			if (blnM65)
			{
				arrAsm.push(arrGotoStubs[intI] + '_go:' + strIndent + 'ldx #<(' + arrGotoStubs[intI] + '-1)');
				arrAsm.push(strIndent + 'txs');
				arrAsm.push(strIndent + 'ldy #>(' + arrGotoStubs[intI] + '-1)');
				arrAsm.push(strIndent + 'tys');
				arrAsm.push(strIndent + 'rts');
				continue;
			}
			arrAsm.push(arrGotoStubs[intI] + '_go:' + strIndent + 'ld sp, ' + arrGotoStubs[intI]);
			arrAsm.push(strIndent + exitCode(strMode_));
		}
		for (intI = 0; intI < arrFastUse.length; intI++)
		{
			strMode_ = objLabelMode[arrFastUse[intI]] || 't';
			if (blnM68k)
			{
				declare(arrFastUse[intI] + '_rs', 'ptr', 0);
				arrAsm.push(arrFastUse[intI] + '_gs:' + strIndent + 'move.l sp, ' + arrFastUse[intI] + '_rs');
				arrAsm.push(strIndent + 'lea ' + arrFastUse[intI] + ', sp');
				arrAsm.push(strIndent + 'rts');
				arrAsm.push(arrFastUse[intI] + '_rt:' + strIndent + 'movea.l ' + arrFastUse[intI] + '_rs, sp');
				arrAsm.push(strIndent + 'rts');
				continue;
			}
			if (blnWin)
			{
				declare(arrFastUse[intI] + '_rs', 'int', 0);
				arrAsm.push(arrFastUse[intI] + '_gs:' + strIndent + 'NTC_POS');
				arrAsm.push(strIndent + 'stx ' + arrFastUse[intI] + '_rs');
				arrAsm.push(strIndent + 'sty ' + arrFastUse[intI] + '_rs+1');
				arrAsm.push(strIndent + 'ldx #<' + arrFastUse[intI]);
				arrAsm.push(strIndent + 'ldy #>' + arrFastUse[intI]);
				arrAsm.push(strIndent + 'jmp ntc_goxy');
				arrAsm.push(arrFastUse[intI] + '_rt:' + strIndent + 'ldx ' + arrFastUse[intI] + '_rs');
				arrAsm.push(strIndent + 'ldy ' + arrFastUse[intI] + '_rs+1');
				arrAsm.push(strIndent + 'jmp ntc_goxy');
				continue;
			}
			if (blnM65)
			{
				declare(arrFastUse[intI] + '_rs', 'int', 0);
				arrAsm.push(arrFastUse[intI] + '_gs:' + strIndent + 'tsx');
				arrAsm.push(strIndent + 'stx ' + arrFastUse[intI] + '_rs');
				arrAsm.push(strIndent + 'tsy');
				arrAsm.push(strIndent + 'sty ' + arrFastUse[intI] + '_rs+1');
				arrAsm.push(strIndent + 'ldx #<(' + arrFastUse[intI] + '-1)');
				arrAsm.push(strIndent + 'txs');
				arrAsm.push(strIndent + 'ldy #>(' + arrFastUse[intI] + '-1)');
				arrAsm.push(strIndent + 'tys');
				arrAsm.push(strIndent + 'rts');
				arrAsm.push(arrFastUse[intI] + '_rt:' + strIndent + 'ldx ' + arrFastUse[intI] + '_rs');
				arrAsm.push(strIndent + 'txs');
				arrAsm.push(strIndent + 'ldy ' + arrFastUse[intI] + '_rs+1');
				arrAsm.push(strIndent + 'tys');
				arrAsm.push(strIndent + 'rts');
				continue;
			}
			declare(arrFastUse[intI] + '_rs', 'int', 0);
			arrAsm.push(arrFastUse[intI] + '_gs:' + strIndent + 'ld (' + arrFastUse[intI] + '_rs), sp');
			arrAsm.push(strIndent + 'ld sp, ' + arrFastUse[intI]);
			arrAsm.push(strIndent + exitCode(strMode_));
			arrAsm.push(arrFastUse[intI] + '_rt:' + strIndent + 'ld sp, (' + arrFastUse[intI] + '_rs)');
			arrAsm.push(strIndent + exitCode(strMode_));
		}
		if (arrProcStubs.length > 0)
		{
			arrAsm.push('');
			arrAsm.push(refSiteCode(arrProcStubs).join('\n'));
		}
	}

	// a class in a page keeps its own #asm within its bounds: move its inline blocks and
	// asm keyword bodies out of main memory into the class's overlay thread, where
	// composePages copies and renames them per page like the class's own code. Its own
	// code reaches them with a bare dw (same bank); the lifecycle members stay in main
	for (intI = 0; intI < arrAsmBlocks.length; intI++)
	{
		if (asmInBank(arrAsmBlocks[intI]))
		{
			arrAsmBlocks[intI].inbank = true;
			objOvlAsm[arrAsmBlocks[intI].module] = (objOvlAsm[arrAsmBlocks[intI].module] || []).concat(arrAsmBlocks[intI].lines);
		}
	}

	if (arrAsmBlocks.length > 0)
	{
		var arrMainAsm = [];		// the blocks that stay in main memory (not in-bank)

		for (intI = 0; intI < arrAsmBlocks.length; intI++)
		{
			// library routines a block uses by name are linked wherever the block lands
			for (intJ = 0; intJ < arrAsmBlocks[intI].lines.length; intJ++)
			{
				(arrAsmBlocks[intI].lines[intJ].substr(0, codePart(arrAsmBlocks[intI].lines[intJ])).match(/[A-Za-z_]\w*/g) || []).forEach(function(strWord_a)
				{
					if ((objLibSections[strWord_a] !== undefined) && (strWord_a !== arrAsmBlocks[intI].name))
					{
						objUsedT[strWord_a] = true;
					}
					else if (objLibLabelSection[strWord_a] !== undefined)
					{
						objUsedT[objLibLabelSection[strWord_a]] = true;
					}
				});
			}
			if (!arrAsmBlocks[intI].inbank)
			{
				arrMainAsm.push(arrAsmBlocks[intI].lines.join('\n'));
			}
		}
		if (arrMainAsm.length > 0)
		{
			arrAsm.push('');
			arrAsm.push('; ============================================================');
			arrAsm.push('; Inline assembly (#asm ... #endasm)');
			arrAsm.push('; ============================================================');
			arrAsm.push('');
			for (intI = 0; intI < arrMainAsm.length; intI++)
			{
				arrAsm.push(arrMainAsm[intI]);
				arrAsm.push('');
			}
		}
	}

	if (arrBreakpoints.length > 0)
	{
		arrAsm.push('');
		arrAsm.push('; ============================================================');
		arrAsm.push('; Breakpoints');
		arrAsm.push('; ============================================================');
		arrAsm.push('');
		for (intI = 0; intI < arrBreakpoints.length; intI++)
		{
			arrAsm.push(arrBreakpoints[intI] + ':' + strIndent + exitCode(objBreakpoints[arrBreakpoints[intI]]));
		}
	}

	arrAsm.push('');
	arrAsm.push('; ============================================================');
	arrAsm.push('; Variables');
	arrAsm.push('; ============================================================');
	arrAsm.push('');
	if (blnM68k)
	{
		// the 68000: the variables are in RAM (the RAM block after the ROM, copied at start)
		arrAsm.push('; (68000: in the RAM block at the end, from $FF8000)');
		arrRamOut.push('; variables');
		arrDecl.forEach(function(objItem_a)
		{
			if (objItem_a.kind === 'str')
			{
				arrRamOut.push(strIndent + 'dc.b ' + objItem_a.size + '\t\t\t; capacity');
				arrRamOut.push(objItem_a.label + ':' + strIndent + 'ds.b ' + (objItem_a.size + 1));
				arrRamOut.push(strIndent + 'even');
			}
			else if (objItem_a.kind === 'strfix')
			{
				arrRamOut.push(strIndent + 'dc.b ' + objItem_a.size + '\t\t\t; capacity');
				arrRamOut.push(objItem_a.label + ':' + strIndent + 'dcb.b ' + objItem_a.size + ', 32\t\t; String * ' + objItem_a.size + ' (n spaces)');
				arrRamOut.push(strIndent + 'dc.b 0');
				arrRamOut.push(strIndent + 'even');
			}
			else if (bssSize(objItem_a) > 0)
			{
				arrBss.push(objItem_a);		// after the RAM block, cleared at start
			}
			else if (objItem_a.kind === 'adesc')
			{
				arrRamOut.push(objItem_a.label + ':' + strIndent + 'dc.w ' + objItem_a.words.map(function(w_a) { return '(' + w_a + ')&$FFFF'; }).join(', ') + '\t\t; array as an argument');
			}
			else if ((objItem_a.kind === 'long') || (objItem_a.kind === 'ptr'))
			{
				arrRamOut.push(objItem_a.label + ':' + strIndent + 'dc.l 0');
			}
			else
			{
				arrRamOut.push(objItem_a.label + ':' + strIndent + 'dc.w 0');
			}
		});
		for (intI = 0; intI <= intMaxTemp; intI++)
		{
			arrRamOut.push('tmp' + intI + ':' + strIndent + 'dc.w 0');
		}
		for (intI = 0; intI <= intMaxSTemp; intI++)
		{
			arrRamOut.push(strIndent + 'dc.b ' + intStrMax + '\t\t\t; capacity');
			arrRamOut.push('stmp' + intI + ':' + strIndent + 'ds.b ' + (intStrMax + 1));
			arrRamOut.push(strIndent + 'even');
		}
		for (intI = 0; intI <= intMaxLTemp; intI++)
		{
			arrRamOut.push('ltmp' + intI + ':' + strIndent + 'dc.l 0');
		}
		intMaxTemp = -1;		// (done: the Z80 loops below write nothing)
		intMaxSTemp = -1;
		intMaxLTemp = -1;
	}
	for (intI = 0; intI < (blnM68k ? 0 : arrDecl.length); intI++)
	{
		objItem = arrDecl[intI];
		if ((objPagedLabel[objItem.label] !== undefined) && (objOvlVars[objPagedLabel[objItem.label]] !== undefined))
		{
			if (objPkOf[objItem.label] !== undefined)
			{
				// a procedure's packed parameters: the whole block, in order, at the first one reached
				if (objPkBlocks[objPkOf[objItem.label]].done !== true)
				{
					objPkBlocks[objPkOf[objItem.label]].done = true;
					objPkBlocks[objPkOf[objItem.label]].labels.forEach(function(str_a, int_a)
					{
						objOvlVars[objPagedLabel[objItem.label]].push({ label: str_a, kind: (objPkBlocks[objPkOf[objItem.label]].sizes[int_a] === 4) ? 'long' : 'int', size: 0 });
					});
				}
				continue;
			}
			objOvlVars[objPagedLabel[objItem.label]].push(objItem);		// in the overlay's page
			continue;
		}
		if (objItem.kind === 'str')
		{
			arrAsm.push(strIndent + 'db ' + objItem.size + '\t\t\t; capacity');
			arrAsm.push(objItem.label + ':' + strIndent + 'ds ' + (objItem.size + 1));
		}
		else if (objItem.kind === 'strfix')
		{
			arrAsm.push(strIndent + 'db ' + objItem.size + '\t\t\t; capacity');
			arrAsm.push(objItem.label + ':' + strIndent + 'ds ' + objItem.size + ', 32\t\t; String * ' + objItem.size + ' (n spaces)');
			arrAsm.push(strIndent + 'db 0');
		}
		else if (bssSize(objItem) > 0)
		{
			arrBss.push(objItem);		// after the program, not in its file
		}
		else if (objItem.kind === 'adesc')
		{
			arrAsm.push(objItem.label + ':' + strIndent + 'dw ' + objItem.words.join(', ') + '\t\t; array as an argument');
		}
		else if (objItem.kind === 'long')
		{
			arrAsm.push(objItem.label + ':' + strIndent + 'dw 0, 0');
		}
		else if (objParamBlockOf[objItem.label] !== undefined)
		{
			// a procedure's run of Integer parameters: one block (its stub copies them with ldi), put
			// out whole at the first of its words the list reaches, the others equ into it
			strName = objParamBlockOf[objItem.label];
			if (objParamBlocks[strName].done !== true)
			{
				objParamBlocks[strName].done = true;
				arrAsm.push(strName + ':' + strIndent + 'dw ' + objParamBlocks[strName].map(function() { return '0'; }).join(', ') + '\t\t; parameters, one block');
				objParamBlocks[strName].forEach(function(str_a, int_a)
				{
					if (int_a > 0) { arrAsm.push(str_a + '\t\tequ ' + strName + ' + ' + (int_a * 2)); }
				});
			}
		}
		else
		{
			arrAsm.push(objItem.label + ':' + strIndent + 'dw 0');
		}
	}
	for (intI = 0; intI <= intMaxTemp; intI++)
	{
		arrAsm.push('tmp' + intI + ':' + strIndent + 'dw 0');
	}
	for (intI = 0; intI <= intMaxSTemp; intI++)
	{
		arrAsm.push(strIndent + 'db ' + intStrMax + '\t\t\t; capacity');
		arrAsm.push('stmp' + intI + ':' + strIndent + 'ds ' + (intStrMax + 1));
	}
	for (intI = 0; intI <= intMaxLTemp; intI++)
	{
		arrAsm.push('ltmp' + intI + ':' + strIndent + 'dw 0, 0');
	}

	if (arrLits.length > 0)
	{
		arrAsm.push('');
		arrAsm.push('; numbers passed by address (read only)');
		if (blnM68k)
		{
			arrAsm.push(strIndent + 'even');
			arrAsm.push('ntc_aptab:\t\tdc.l 0' + arrLits.filter(function(str_a) { return /^ap_/.test(str_a); }).map(function(str_a) { return ', ' + objLits[str_a]; }).join('') + '\t\t; AddressOf: the procedures CallAddr runs, by number');
		}
		for (intI = 0; intI < arrLits.length; intI++)
		{
			if (blnM68k && /^llit_/.test(arrLits[intI]))
			{
				arrAsm.push(arrLits[intI] + ':' + strIndent + 'dc.l ' + String(objLits[arrLits[intI]]).split(',').map(function(str_a, i_a) { return (parseInt(str_a, 10) & 0xFFFF) * (i_a ? 65536 : 1); }).reduce(function(a_a, b_a) { return (a_a + b_a) | 0; }, 0));
			}
			else if (blnM68k && /^ap_/.test(arrLits[intI]))
			{
				// AddressOf on the 68000: a ROM address is 24 bits, an Integer 16 - the value is
				// the procedure's number in ntc_aptab (from 1), which CallAddr looks up
				arrAsm.push(arrLits[intI] + ':' + strIndent + 'dc.w ' + (arrLits.slice(0, intI).filter(function(str_a) { return /^ap_/.test(str_a); }).length + 1) + '\t\t; AddressOf ' + objLits[arrLits[intI]]);
			}
			else if (blnM68k && /^vp_/.test(arrLits[intI]))
			{
				arrAsm.push(arrLits[intI] + ':' + strIndent + 'dc.w (' + objLits[arrLits[intI]] + ')&$FFFF\t; VarPtr: the address, 16 bits (RAM from $FF8000)');
			}
			else
			{
				arrAsm.push(arrLits[intI] + ':' + strIndent + (blnM68k ? 'dc.w ' : 'dw ') + objLits[arrLits[intI]]);
			}
		}
	}

	arrGlyphCodes = [];
	for (strKey in objGlyphs)
	{
		if (objGlyphs.hasOwnProperty(strKey))
		{
			arrGlyphCodes.push(parseInt(strKey, 10));
		}
	}
	if (arrGlyphCodes.length > 0)
	{
		arrGlyphCodes.sort(function(intA_a, intB_a)
		{
			return intA_a - intB_a;
		});
		arrAsm.push('');
		arrAsm.push('; ============================================================');
		arrAsm.push('; ZOSCII glyphs - each points at its 8 byte bitmap in ntc_font');
		arrAsm.push('; ============================================================');
		arrAsm.push('');
		for (intI = 0; intI < arrGlyphCodes.length; intI++)
		{
			arrAsm.push(glyphLabel(arrGlyphCodes[intI]) + strIndent + 'equ ntc_font + ' + ((arrGlyphCodes[intI] - 32) * 8) + '\t\t; ' + dbText([arrGlyphCodes[intI]]).substr(3));
		}
	}

	if (arrStrings.length > 0)
	{
		arrAsm.push('');
		arrAsm.push('; ============================================================');
		arrAsm.push('; Strings');
		arrAsm.push('; ============================================================');
		arrAsm.push('');
		for (intI = 0; intI < arrStrings.length; intI++)
		{
			arrAsm.push(arrStrings[intI].label + ':' + strIndent + (blnM68k ? dbText(textToBytes(arrStrings[intI].text).concat([0])).replace(/(^|\t)db /g, '$1dc.b ') : dbText(textToBytes(arrStrings[intI].text).concat([0]))));
		}
		if (blnM68k)
		{
			arrAsm.push(strIndent + 'even');
		}
	}

	arrAsm.push('');
	arrAsm.push('; ============================================================');
	arrAsm.push('; Keyword library (' + ((objOptions.library === 'none') ? 'not included' : objOptions.library) + ')');
	arrAsm.push('; ============================================================');
	arrAsm.push('');
	var intRomAt = -1;		// Library: ROM - where the jump block goes (made when the program is complete)
	blnRomDrop = false;		// (set when its start code goes last, for the arrays to start on)
	if (objOptions.library === 'rom')
	{
		intRomAt = arrAsm.length;
		arrAsm.push('');
		// sections marked @ramonly aren't in the ROM: the program has the ones it uses (the
		// ROM's routines and variables they use come through the jump block, as the program's)
		strLibAsm = linkLibrary(objUsedT, objUsedN, irqNeeded(), true);
		(function()
		{
			// the screen code turns the keyword ROM off around its reads and writes (ntcRomHook)
			var strSec = '';
			strLibAsm = strLibAsm.split('\n').map(function(strLine_a)
			{
				var arrH = strLine_a.match(/^;##\s+(\S+)/);
				var arrL = strLine_a.match(/^([A-Za-z_]\w*):/);

				if (arrH) { strSec = arrH[1]; }
				return arrL ? ntcRomHook(objOptions.platform, strSec, arrL[1], strLine_a) : strLine_a;
			}).join('\n');
		})();
		if (strLibAsm.replace(/\s/g, '').length > 0)
		{
			arrAsm.push('; (not in the ROM - the library sections this program uses that the ROM leaves out)');
			arrAsm.push(strLibAsm);
		}
	}
	else if (objOptions.library !== 'none')
	{
		if (arrOvlOrder.length > 0)
		{
			objUsedT['ntc_ovl'] = true;		// the overlay call stubs use it
		}
		if (blnM68k)
		{
			objUsedT['ntc_md_vectors'] = true;		// the platform's vectors, header and start code
		}
		if (blnM65)
		{
			objUsedT[blnWin ? 'ntc_c64_stub' : 'ntc_m65_stub'] = true;		// the PRG's BASIC line, the platform's start code
			if (blnWin)
			{
				objUsedT['kw_wnext'] = true;		// the window: the end of every piece, the branches,
				objUsedT['ntc_jmp'] = true;			// the multiply the 6502 has no hardware for
				objUsedT['ntc_mulsw'] = true;
				if (arrLots.length > 0)
				{
					objUsedT['ntc_lots'] = true;	// Option Lot: entering and leaving a lot, its workspace
				}
			}
		}
		strLibAsm = linkLibrary(objUsedT, objUsedN, irqNeeded());
		if (blnM68k)
		{
			// the 68000: the vectors section goes first (at 0); each section's ;@ram ... ;@rom
			// lines go to the RAM block; every section starts on an even address
			(function()
			{
				var arrVec = [];
				var arrRom = [];
				var blnVec = false;
				var blnRam = false;

				strLibAsm.split('\n').forEach(function(strL_a)
				{
					if (/^;##\s+/.test(strL_a))
					{
						blnVec = /^;##\s+ntc_md_vectors\b/.test(strL_a);
						blnRam = false;
						if (!blnVec)
						{
							arrRom.push(strIndent + 'even');
						}
					}
					if (/^\s*;@ram\s*$/.test(strL_a))
					{
						blnRam = true;
						arrRamOut.push(strIndent + 'even');
						return;
					}
					if (/^\s*;@rom\s*$/.test(strL_a))
					{
						blnRam = false;
						return;
					}
					(blnVec ? arrVec : (blnRam ? arrRamOut : arrRom)).push(strL_a);
				});
				arrAsm = arrAsm.map(function(strL_a) { return (strL_a === '@@MDVECTORS@@') ? arrVec.join('\n') : strL_a; });
				strLibAsm = arrRom.join('\n');
			})();
		}
		if (String(objPlat.head || '').length > 0)
		{
			// (20261125-1) ;@head: the platform's file header, before the org
			arrAsm = arrAsm.map(function(strL_a)
			{
				return (strL_a === '@@HEAD@@') ? ((objLibSections[objPlat.head] || { lines: ['; (;@head: no section of that name)'] }).lines.join('\n')) : strL_a;
			});
		}
		if (String(objPlat.boot || '').length > 0)
		{
			// (20261125-1) ;@boot: the platform's start code, in the start code's place for it
			arrAsm = arrAsm.map(function(strL_a)
			{
				return (strL_a === '@@BOOT@@') ? ('; ---- the platform\'s start code (;@boot ' + objPlat.boot + ')\n' + ((objLibSections[objPlat.boot] || { lines: ['; (no section of that name)'] }).lines.join('\n')) + '\n; ---- (its end)') : strL_a;
			});
		}
		if (blnM65)
		{
			// the 45GS02: the stub section (the BASIC line, at $2001) and the start code go first
			(function()
			{
				var arrStub = [];
				var arrRest = [];
				var blnStub = false;

				strLibAsm.split('\n').forEach(function(strL_a)
				{
					if (/^;##\s+/.test(strL_a))
					{
						// (the start code too: it must be in low memory, below the ROMs BASIC 65 has
						// mapped in when it starts the program, until it has mapped them out)
						blnStub = /^;##\s+ntc_(m65|c64)_(stub|boot)\b/.test(strL_a);
					}
					(blnStub ? arrStub : arrRest).push(strL_a);
				});
				arrAsm = arrAsm.map(function(strL_a) { return (strL_a === '@@M65STUB@@') ? arrStub.join('\n') : strL_a; });
				strLibAsm = arrRest.join('\n');
			})();
		}
		arrAsm.push(strLibAsm);
	}

	arrErrors.sort(function(objA_a, objB_a)
	{
		if (objA_a.file !== objB_a.file)
		{
			return (objA_a.file < objB_a.file) ? -1 : 1;
		}
		return objA_a.line - objB_a.line;
	});

	// cross reference: every label the compiler made, what it is, where it comes from.
	// Made fresh on every compile - #asm should use {name} so it never goes stale.
	var arrXref = [];
	var objXrefSeen = {};
	var objGenerated = {};
	function xrefAdd(strLabel_a, strKind_a, strName_a, strFile_a, intLine_a)
	{
		if ((strLabel_a === undefined) || (objXrefSeen[strLabel_a] !== undefined))
		{
			return;
		}
		objXrefSeen[strLabel_a] = true;
		objGenerated[strLabel_a] = true;
		arrXref.push({ label: strLabel_a, kind: strKind_a, name: strName_a, file: strFile_a || '', line: intLine_a || 0 });
	}
	for (strKey in objLabelNames)
	{
		if (objLabelNames.hasOwnProperty(strKey) && (objDecl[objLabelNames[strKey]] !== undefined))
		{
			objItem = objEl[strKey] || {};
			xrefAdd(objLabelNames[strKey], objDecl[objLabelNames[strKey]].kind, objItem.id || strKey, objItem.file, objItem.line);
		}
	}
	for (strKey in objDecl)
	{
		if (objDecl.hasOwnProperty(strKey) && !/^(tmp|stmp|ltmp)\d+$/.test(strKey))
		{
			xrefAdd(strKey, objDecl[strKey].kind, /_rs$/.test(strKey) ? 'return point' : (/_a\d+(_\d+)?$/.test(strKey) ? 'ByRef address' : (/^ad_/.test(strKey) ? 'array as an argument' : (/_data$/.test(strKey) ? 'dynamic array data' : ''))), '', 0);
		}
	}
	for (strKey in objEl)
	{
		if (objEl.hasOwnProperty(strKey) && (objEl[strKey].etype === 'proc'))
		{
			objItem = objEl[strKey];
			strName = procBase(objItem);
			if (objItem.asmkw)
			{
				continue;		// listed with the #asm blocks (fn_name)
			}
			if (objProcModes[objItem.full] !== undefined)
			{
				if (objProcModes[objItem.full].t || !objProcModes[objItem.full].n || (procLabel(objItem, 'n') === strName))
				{
					xrefAdd(strName, 'proc', objItem.id, objItem.file, objItem.line);
					xrefAdd(strName + '_c', 'call stub', objItem.id, objItem.file, objItem.line);
					xrefAdd(strName + '_r', 'return stub', objItem.id, objItem.file, objItem.line);
				}
				if (objProcModes[objItem.full].n && (procLabel(objItem, 'n') !== strName))
				{
					xrefAdd(strName + '_n', 'proc (normal)', objItem.id, objItem.file, objItem.line);
					xrefAdd(strName + '_n_c', 'call stub (normal)', objItem.id, objItem.file, objItem.line);
					xrefAdd(strName + '_n_r', 'return stub (normal)', objItem.id, objItem.file, objItem.line);
				}
			}
		}
	}
	for (strKey in objLabels)
	{
		if (objLabels.hasOwnProperty(strKey))
		{
			xrefAdd(strKey, 'label', strKey.replace(/^(ln|lbl)_/, ''), '', objLabels[strKey]);
		}
	}
	for (intI = 0; intI < arrAsmBlocks.length; intI++)
	{
		xrefAdd(arrAsmBlocks[intI].name, '#asm', '', arrAsmBlocks[intI].file, arrAsmBlocks[intI].line);
	}
	arrXref.sort(function(objA_a, objB_a)
	{
		return (objA_a.label < objB_a.label) ? -1 : ((objA_a.label > objB_a.label) ? 1 : 0);
	});
	// a generated label written by hand in #asm goes stale when the BASIC changes
	for (intI = 0; intI < arrAsmBlocks.length; intI++)
	{
		for (intJ = 0; intJ < arrAsmBlocks[intI].orig.length; intJ++)
		{
			(arrAsmBlocks[intI].orig[intJ].substr(0, codePart(arrAsmBlocks[intI].orig[intJ])).replace(/\{[^{}]*\}/g, '').match(/[A-Za-z_]\w*/g) || []).forEach(function(strWord_a)
			{
				var objFound = null;
				var intK = 0;

				if (objGenerated[strWord_a] === true)
				{
					for (intK = 0; intK < arrXref.length; intK++)
					{
						if (arrXref[intK].label === strWord_a)
						{
							objFound = arrXref[intK];
						}
					}
					strFile = arrAsmBlocks[intI].file;
					intLine = arrAsmBlocks[intI].line + 1 + intJ;
					warning('#asm uses the generated label ' + strWord_a + ((objFound && objFound.name) ? (' - write {' + objFound.name.replace(/^.*\./, '') + '} so it follows the BASIC') : ' - it can change when the BASIC changes'));
				}
			});
		}
	}
	var strMap = ['; NTC cross reference - label, what it is, BASIC name, file line', ';'].concat(arrXref.map(function(objX_a)
	{
		return objX_a.label + new Array(Math.max(2, 28 - objX_a.label.length)).join(' ') + objX_a.kind + new Array(Math.max(2, 22 - objX_a.kind.length)).join(' ') + objX_a.name + ((objX_a.file || objX_a.line) ? ('  (' + (objX_a.file ? (objX_a.file + ' ') : '') + (objX_a.line ? objX_a.line : '') + ')') : '');
	})).join('\n');

	var arrProcList = [];
	var arrMatch = null;
	for (intI = 0; intI < objParse.procs.length; intI++)
	{
		arrMatch = String(objParse.procs[intI].src || '').match(/\b(?:sub|function|property\s+(?:get|let|set))\s+([A-Za-z_]\w*)/i);
		arrProcList.push({ file: objParse.procs[intI].file, line: objParse.procs[intI].line, name: arrMatch ? arrMatch[1] : objParse.procs[intI].id, kind: objParse.procs[intI].kind, scope: objParse.procs[intI].scope, used: (objProcModes[objParse.procs[intI].full] !== undefined) });
	}

	var objPageOut = (arrPageOrder.length > 0) ? composePages() : null;
	if (objPageOut !== null)
	{
		arrAsm.push('');
		arrAsm.push('; pages (Option Page / Option Class Overlay): the RAM page each is loaded in (0 = not loaded),');
		arrAsm.push('; the end of its code and the size of its page variables, its file and its name');
		arrPageOrder.forEach(function(strId_a)
		{
			arrAsm.push(objPages[strId_a].blk + ':\tdw ' + ((objOptions.platform === 'zxn') ? (objPages[strId_a].loaded || 0) : 0) + ', ovl_' + strId_a + '_end, ovl_' + strId_a + '_vsize' + (objPages[strId_a].loaded ? ((objOptions.platform === 'zxn') ? '\t; Loaded: in RAM page ' + objPages[strId_a].loaded + ' from the start' : '\t; Loaded ' + objPages[strId_a].loaded + ': its file goes into RAM page ' + objPages[strId_a].loaded + ' (ntc_pgfix)') : ''));
			arrAsm.push(strIndent + 'db "' + objPages[strId_a].file + '", 0, "' + ((objPages[strId_a].name !== objPages[strId_a].file) ? objPages[strId_a].name : '') + '", 0\t; its file, its name (for the messages)');
		});
		if ((objOptions.platform !== 'zxn') && arrPageOrder.some(function(strId_a) { return objPages[strId_a].loaded; }))
		{
			arrAsm.push('ntc_pgfix:\t\t\t\t; Option Page "FILE" Loaded n: each such page\'s block and its own RAM page, 0 ends');
			arrAsm.push(strIndent + 'dw ' + arrPageOrder.filter(function(strId_a) { return objPages[strId_a].loaded; }).map(function(strId_a) { return objPages[strId_a].blk + ', ' + objPages[strId_a].loaded; }).concat(['0']).join(', '));
		}
		if (objPageOut.tables.length > 0)
		{
			arrAsm.push('; classes in more than one page: for each procedure, its copies (the home first): page, body');
			arrAsm = arrAsm.concat(objPageOut.tables);
			objUsedT['ntc_ovl'] = true;
		}
	}
	// The paging window is no longer auto-reserved. A page is not a reservation: declaring
	// page/overlay classes does not by itself carve a hole in main memory. If a program needs
	// the window built round (CPC double-buffer, a cpm/cpcmin overlay area executed in place),
	// it says so explicitly with Option Page <startbank>, <addr>, <size> (startbank >= 1, which
	// pushes the reserve above) or an Option Reserve. Option Page 0, <addr>, <size> declares the
	// window as page 0 - usable, no hole.
	if ((blnMemoryUsed || (arrOvlOrder.length > 0)) && (objMemory.scheme === 'small'))
	{
		arrAsm.push('');
		arrAsm.push('ntc_rsvtab:\t\t\t\t; Option Memory Reserved / Paged starts (the Memory class\'s heap stops at them), 0 ends');
		arrAsm.push(strIndent + 'dw ' + arrReserve.concat(arrPaged).map(function(objRes_a) { return String(objRes_a.start); }).concat(['0']).join(', '));		// (the platform's own Reserved ranges too)
		arrAsm.push('ntc_avtab:\t\t\t\t; Option Memory Available: start, end pairs (lowest first), 0 ends - the heap is the first that ends above the program');
		arrAsm.push(strIndent + 'dw ' + arrAvailable.slice().sort(function(a_a, b_a) { return a_a.start - b_a.start; }).map(function(objA_a) { return objA_a.start + ', ' + ((objA_a.start + objA_a.size) & 0xFFFF); }).concat(['0']).join(', '));
	}
	arrAsm.push('');
	if (takenPages().length > 0)
	{
		// mem_start marks these pages taken (C) in its table, so AllocPage and AllocBank never hand them out
		arrAsm.push('ntc_pgloaded:\tdb ' + takenPages().length + '\t\t; the pages taken from the start (Loaded n, Option SaveNex, Option Memory Reserve Pages' + ((objOptions.platform === 'zxn') ? ', the program\'s own: ' + zxnAutoPages().map(function(objA_a) { return objA_a.p; }).join(' ') : '') + '): how many, then the pages');
		arrAsm.push(strIndent + 'dw ' + takenPages().join(', '));
		if (objOptions.platform === 'zxn')
		{
			// a page named by the program that is one of the program's own
			arrPageOrder.filter(function(strId_a) { return objPages[strId_a].loaded; }).map(function(strId_a) { return { p: objPages[strId_a].loaded, what: 'Option Page "' + objPages[strId_a].name + '" Loaded ' + objPages[strId_a].loaded, file: objPages[strId_a].srcfile, line: objPages[strId_a].line }; })
				.concat(arrSaveNex.map(function(objS_a) { return objS_a.pages.map(function(intP_a) { return { p: intP_a, what: 'Option SaveNex "' + objS_a.file + '": page ' + intP_a, file: objS_a.src, line: objS_a.line }; }); }).reduce(function(a_a, b_a) { return a_a.concat(b_a); }, []))
				.forEach(function(objN_a)
			{
				zxnAutoPages().forEach(function(objA_a)
				{
					if (objA_a.p === objN_a.p) { arrErrors.push({ file: objN_a.file, line: objN_a.line, msg: objN_a.what + ' is taken: ' + objA_a.why }); }
				});
				if (arrReservePages.indexOf(objN_a.p) >= 0) { arrErrors.push({ file: objN_a.file, line: objN_a.line, msg: objN_a.what + ' is one of Option Memory Reserve Pages\'' }); }
			});
		}
	}
	if (blnM68k)
	{
		// the 68000: the ROM ends here; the RAM block (variables, the library's) is assembled
		// at $FF8000 and follows the ROM in the file (vasm -Fbin -coalesced): the start code
		// copies it from ntc_romend to ntc_ram
		// ;@ram ... ;@rom in #asm blocks: their lines go to the RAM block too (a block's own RAM)
		(function()
		{
			var arrKeep = [];
			var blnRam = false;

			arrAsm.join('\n').split('\n').forEach(function(strL_a)
			{
				if (/^\s*;@ram\b/.test(strL_a)) { blnRam = true; arrRamOut.push(strIndent + 'even'); return; }
				if (/^\s*;@rom\b/.test(strL_a)) { blnRam = false; return; }
				(blnRam ? arrRamOut : arrKeep).push(strL_a);
			});
			arrAsm = arrKeep;
		})();
		arrAsm.push(strIndent + (blnX86 ? 'align 4, db 0' : 'even'));		// x86: the boot code takes the image from a 4 byte edge
		arrAsm.push('ntc_romend:\t\t\t; the end of the ROM: the RAM block\'s first image follows');
		arrAsm.push(strIndent + 'org ' + String(objPlat.ramorg || '$FF8000') + '\t\t; (;@ramorg: where this platform\'s variables are - 16 bit addresses, sign extended)');
		arrAsm.push('ntc_ram:');
		arrAsm = arrAsm.concat(arrRamOut);
		arrAsm.push(strIndent + 'even');
		arrAsm.push('ntc_ramend:');
	}
	arrAsm.push('ntc_end:\t\t\t\t; the end of the program (and of its file)');
	arrAsm.push('; arrays: after the program, not in its file - kw_bssinit checks they fit and clears them');
	arrAsm.push('@@BSS@@');
	intBss = 0;
	arrBss.forEach(function(objItem_a)
	{
		arrAsm.push(objItem_a.label + '\t\tequ ntc_bss + ' + intBss + '\t\t; ' + bssSize(objItem_a) + ' bytes');
		intBss += blnM68k ? ((bssSize(objItem_a) + 1) & ~1) : bssSize(objItem_a);		// (the 68000: each on an even address)
	});
	arrAsm.push('ntc_bss_size\tequ ' + intBss);
	arrAsm.push('ntc_free\tequ ntc_bss + ntc_bss_size\t; the first free byte (heap, Memory tables)');
	arrAsm.push('@@MEMTAB@@');
	if (platIs('cyborgos'))
	{
		// a slot's TPA ends at #EF00: the hypervisor's stub (the BDOS entry, the BIOS table, the
		// console state) is above it - a program whose arrays reach it tramples its own slot
		arrAsm.push(strIndent + 'ASSERT ntc_free <= #EF00, "the program and its arrays must end below #EF00 (CyborgOS: the slot\'s stub is #EF00-#FFFF)"');
	}
	if (arrReserve.length > 0)
	{
		arrAsm.push('; Option Reserve: the program and its arrays (ntc_start .. ntc_free) must stay out of these');
		arrReserve.forEach(function(objRes_a)
		{
			var strEnd = hex4(objRes_a.start + objRes_a.size - 1);

			// built round the range (a hole after the org): only the arrays are checked, the
			// program's own parts were placed round it
			arrAsm.push(strIndent + 'ASSERT (ntc_free <= ' + objRes_a.start + ') || (' + ((objRes_a.start > orgNum()) ? 'ntc_bss' : 'ntc_start') + ' >= ' + (objRes_a.start + objRes_a.size) + '), "the program (or its arrays) reaches into ' + (objRes_a.plat ? 'the platform\'s reserved ' + hex4(objRes_a.start) + '-' + strEnd + ' (' + objRes_a.file + ': Option Memory Available frees it)' : 'Option Memory Reserved ' + hex4(objRes_a.start) + '-' + strEnd + ' (' + objRes_a.file + ' line ' + objRes_a.line + ')') + '"');
		});
	}
	if (arrPaged.length > 0)
	{
		arrAsm.push('; Option Memory Paged: the arrays (data) must stay out of these');
		arrPaged.forEach(function(objP_a)
		{
			arrAsm.push(strIndent + 'ASSERT (ntc_free <= ntc_bss) || (ntc_free <= ' + objP_a.start + ') || (ntc_bss >= ' + (objP_a.start + objP_a.size) + '), "the arrays reach into Option Memory Paged ' + hex4(objP_a.start) + '-' + hex4(objP_a.start + objP_a.size - 1) + ' (' + objP_a.file + ' line ' + objP_a.line + ')"');
		});
	}
	if (String(objOptions.amsdos || '').length > 0)
	{
		// an AMSDOS file (128 byte header): RUN"name loads it at the org and starts it
		// (cpm: NAME.CYB, a CyborgOS program - AMSDOS reads a file without a header as text)
		arrAsm.push(strIndent + 'SAVEAMSDOS "' + String(objOptions.amsdos).toUpperCase().replace(/[^A-Z0-9]/g, '').substr(0, 8) + (cpmLike() ? '.CYB' : '.BIN') + '", ntc_start, ntc_end - ntc_start, ntc_start');
	}
	if (objPlat.dotfile && objPlat.ramtop)
	{
		// a dot command: the program and its arrays end below the platform's top (the Small Model
		// #4000, the 8K's end; the Large Model #FF80, under the real stack)
		arrAsm.push(strIndent + 'ASSERT ntc_free <= ' + objPlat.ramtop + ', "' + objOptions.platform + ': the program and its arrays must end by ' + objPlat.ramtop + ' (' + (objPlat.dotorg ? 'the 32K at ' + objPlat.dotorg + ', less the stack' : 'the 8K at #2000: a bigger command is the Large Model, zxndotl') + ')"');
	}
	// the pages run in the window #4000-#7FFF: with it declared Paged the program's code may sit
	// there (page 0; holeLayout keeps the data, the stubs and the library out), only the arrays
	// are left to check; otherwise the whole program and its arrays stay out of it (or it is
	// Reserved: NTC_WINHOLE)
	function windowAssert(strWhat_a)
	{
		if (arrPaged.some(function(objP_a) { return (objP_a.start <= 0x4000) && (objP_a.start + objP_a.size >= 0x8000); }))
		{
			return 'ASSERT (ntc_free <= ntc_bss) || (ntc_free <= #4000) || (ntc_bss >= #8000), "' + strWhat_a + ': the arrays must stay out of #4000-#7FFF (Option Memory Paged: the window the pages run in)"';
		}
		return 'ASSERT (ntc_free <= #4000) || (ntc_start >= #8000) || NTC_WINHOLE, "' + strWhat_a + ': the program and its arrays must stay out of #4000-#7FFF (the window they run in) - declare it: Option Memory Paged 1, &H4000, &H4000 (code may sit under it; Option Memory Safe ranges for what must stay in sight)"';
	}
	var strLen = '';
	var arrZxnPageBanks = [];
	if ((arrOvlOrder.length > 0) && (String(objOptions.platform).toLowerCase() === 'zxn'))
	{
		// the Next: each page (Loaded n) assembled at #4000 straight into the NEX file's bank for
		// RAM page n (zxnPageBank: bank 20 + n), its page variables cleared there; NextZXOS loads it with the program
		arrAsm.push(strIndent + windowAssert('pages'));
		arrPageOrder.forEach(function(strId_a)
		{
			var objKind = objPages[strId_a];
			var intBank = zxnPageBank(objKind.loaded);

			arrAsm.push('');
			arrAsm.push('; ============================================================');
			arrAsm.push('; Page ' + objKind.name + ' (Loaded ' + objKind.loaded + '): ' + objKind.classes.join(', ') + ' - threads built to run at #4000,');
			arrAsm.push('; in the NEX file\'s Next bank ' + intBank + ' (RAM page ' + objKind.loaded + '); their variables are in the program, but for');
			arrAsm.push('; Private Paged ones (after the code, cleared here)');
			arrAsm.push('; ============================================================');
			arrAsm.push(strIndent + 'MMU 2 3, ' + (intBank * 2));
			arrAsm.push(strIndent + 'ORG #4000');
			arrAsm.push('ovl_' + objKind.id + '_start:');
			arrAsm = arrAsm.concat(objPageOut.pages[strId_a]);
			arrAsm.push('ovl_' + objKind.id + '_end:\t\t; the end of its code; page variables follow');
			arrAsm = arrAsm.concat(objPageOut.vars[strId_a]);
			arrAsm.push(strIndent + 'IF ovl_' + objKind.id + '_vsize > 0');
			arrAsm.push(strIndent + 'ds ovl_' + objKind.id + '_vsize, 0');
			arrAsm.push(strIndent + 'ENDIF');
			arrAsm.push(strIndent + 'ASSERT ovl_' + objKind.id + '_end + ovl_' + objKind.id + '_vsize <= #8000, "page ' + objKind.name + ' (' + objKind.classes.join(', ') + ') is more than 16K (code and page variables)"');
			arrAsm = arrAsm.concat(objPageOut.display[strId_a]);
			arrZxnPageBanks.push(intBank);
		});
		arrAsm.push(strIndent + 'MMU 2 3, 18\t\t; (the program\'s own pages back for what follows)');
	}
	if (String(objOptions.platform).toLowerCase() === 'zxn')
	{
		zxnBoot(arrAsm, strIndent, arrZxnPageBanks);
	}
	if ((arrOvlOrder.length > 0) && (String(objOptions.platform).toLowerCase() !== 'zxn'))
	{
		arrAsm.push(strIndent + windowAssert('overlay classes'));
		arrPageOrder.forEach(function(strId_a)
		{
			var objKind = objPages[strId_a];

			arrAsm.push('');
			arrAsm.push('; ============================================================');
			arrAsm.push('; Page ' + objKind.name + ' -> ' + objKind.file + ': ' + objKind.classes.join(', ') + ' - threads built to run at #4000');
			arrAsm.push('; (a RAM page, or the overlay area); their variables are in the program, but for');
			arrAsm.push('; Private Paged ones (after the code). Written as its own file.');
			arrAsm.push('; ============================================================');
			// an AMSDOS build: a binary file with an AMSDOS header (AMSDOS takes a file without
			// one for ASCII text, and CAS IN DIRECT won't load it); else the plain bytes
			if ((String(objOptions.amsdos || '').length === 0) && !plainPageFiles())
			{
				// written here with its AMSDOS header: binary (type 2), loads at #4000
				strLen = '(ovl_' + objKind.id + '_end - ovl_' + objKind.id + '_start)';
				arrAsm.push(strIndent + 'OUTPUT "' + objKind.file + '"');
				arrAsm.push(strIndent + 'ORG #4000 - 128\t\t; the AMSDOS header');
				arrAsm.push(strIndent + 'ds 18');
				arrAsm.push(strIndent + 'db 2\t\t\t; binary');
				arrAsm.push(strIndent + 'dw 0, #4000\t\t; (block length), load address');
				arrAsm.push(strIndent + 'db 0');
				arrAsm.push(strIndent + 'dw ' + strLen + ', #4000\t; length, run address');
				arrAsm.push(strIndent + 'ds 36');
				arrAsm.push(strIndent + 'dw ' + strLen + '\t; the real length (3 bytes)');
				arrAsm.push(strIndent + 'db 0');
				arrAsm.push(strIndent + 'dw 2 + #40 + #40 + 2 * ((' + strLen + ' & 255) + (' + strLen + ' >> 8))\t; checksum of bytes 0-66');
				arrAsm.push(strIndent + 'ds 59');
			}
			if (plainPageFiles())
			{
				arrAsm.push(strIndent + 'OUTPUT "' + objKind.file + '"');		// CP/M: the plain bytes
			}
			arrAsm.push(strIndent + 'ORG #4000');
			arrAsm.push('ovl_' + objKind.id + '_start:');
			arrAsm = arrAsm.concat(objPageOut.pages[strId_a]);
			arrAsm.push('ovl_' + objKind.id + '_end:\t\t; the end of its file; page variables (cleared on loading) follow');
			arrAsm = arrAsm.concat(objPageOut.vars[strId_a]);
			arrAsm.push(strIndent + 'ASSERT ovl_' + objKind.id + '_end + ovl_' + objKind.id + '_vsize <= #8000, "page ' + objKind.name + ' (' + objKind.classes.join(', ') + ') is more than 16K (code and page variables)"');
			arrAsm = arrAsm.concat(objPageOut.display[strId_a]);
			if ((String(objOptions.amsdos || '').length === 0) || plainPageFiles())
			{
				arrAsm.push(strIndent + 'OUTEND');
			}
			else
			{
				arrAsm.push(strIndent + 'SAVEAMSDOS "' + objKind.file + '", ovl_' + objKind.id + '_start, ovl_' + objKind.id + '_end - ovl_' + objKind.id + '_start, #4000');
			}
		});
	}

	if (intRomAt >= 0)
	{
		var arrRj = ntcRomJumpBlock(objOptions.platform, arrAsm, (objPageOut !== null), (arrRomEnable !== null), arrErrors);
		var intProbeAt = arrRj.indexOf('@@PROBE@@');
		var intEndAt = arrAsm.indexOf('ntc_end:\t\t\t\t; the end of the program (and of its file)');
		if ((intProbeAt >= 0) && (intEndAt >= 0))
		{
			// the start code last, so the arrays can start on it once it has run (see ntcRomJumpBlock)
			arrAsm[intRomAt] = arrRj.slice(0, intProbeAt).join('\n');
			arrAsm.splice(intEndAt, 0, ['', '; the start code (Library: ROM): run once, then the arrays go over it', 'ntc_rj_drop:'].concat(arrRj.slice(intProbeAt + 1), ['ntc_rj_dropend:']).join('\n'));
			blnRomDrop = true;
		}
		else
		{
			arrAsm[intRomAt] = arrRj.filter(function(str_a) { return str_a !== '@@PROBE@@'; }).join('\n');
		}
	}

	// a VarPtr's address (vp_ name: dw name) whose variable isn't there - it was in a routine
	// nothing calls, left out with its variables - left out too (else: a label not found)
	(function()
	{
		var objDef = {};
		var strAll = arrAsm.join('\n');

		strAll.split('\n').forEach(function(str_a)
		{
			var arrM = str_a.match(/^([A-Za-z_]\w*)(?::|\s+equ\b)/i);

			if (arrM) { objDef[arrM[1]] = true; }
		});
		arrAsm = arrAsm.map(function(str_a)
		{
			var arrM = (typeof str_a === 'string') ? str_a.match(/^vp_\w+:\s+dw\s+([A-Za-z_]\w*)\s*$/) : null;

			return (arrM && !objDef[arrM[1]]) ? '; (' + str_a.replace(/\s+/g, ' ') + ': its variable is in a routine left out)' : str_a;
		});
	})();

	var arrLayout = [];
	if (objPageOut !== null)
	{
		// the build stamp: a hash of the whole program (same source, same stamp)
		(function()
		{
			var strAll = arrAsm.join('\n');
			var intHash = 0xFFFF;		// CRC-16 (CCITT) of the program's text
			var intI = 0;
			var intB = 0;

			for (intI = 0; intI < strAll.length; intI++)
			{
				intHash ^= (strAll.charCodeAt(intI) & 0xFF) << 8;
				for (intB = 0; intB < 8; intB++)
				{
					intHash = (intHash & 0x8000) ? (((intHash << 1) ^ 0x1021) & 0xFFFF) : ((intHash << 1) & 0xFFFF);
				}
			}
			arrAsm.push('');
			arrAsm.push('NTC_STAMP\tequ #' + ('000' + intHash.toString(16).toUpperCase()).substr(-4) + '\t\t; the build stamp: the first word of every page file');
		})();
		// the layout: what is in each page (sizes counted from the threads; the assembler's
		// DISPLAY lines give the exact ones), and the classes in main RAM that pages call
		objPageOut.layout.forEach(function(objPage_a)
		{
			arrLayout.push('Page ' + objPage_a.page + ' (' + objPage_a.file + '): ' + objPage_a.classes.map(function(objClass_a)
			{
				return objClass_a.module + ' ' + objClass_a.bytes + (objClass_a.copy ? ' (copy)' : (objClass_a.home ? ' (home)' : ''));
			}).join(', ') + (objPage_a.vars ? '; paged variables ' + objPage_a.vars : '') + '; about ' + Math.max(0, 16384 - objPage_a.bytes) + ' bytes free');
		});
		(function()
		{
			var objMain = {};

			arrScanProcCalls.forEach(function(objCall_a)
			{
				var objFrom = objEl[objCall_a.from];
				var objTo = objEl[objCall_a.to];

				if (objFrom && objTo && objClassPages[objFrom.module] && !objClassPages[objTo.module] && !objTo.asmkw && (objTo.module !== strFirstModule) && (objParse.procs.some(function(objP_a) { return objP_a.full === objTo.full; })))
				{
					objMain[objTo.module] = true;
				}
			});
			if (Object.keys(objMain).length > 0)
			{
				arrLayout.push('Main RAM, called from pages: ' + Object.keys(objMain).join(', '));
			}
		})();
	}
	// the memory map as declared (the assembler prints where things went: the NTC memory: lines)
	if ((arrReserve.length > 0) || (arrPaged.length > 0) || (arrSafeAreas.length > 0))
	{
		arrLayout.push('Memory map: ' + arrReserve.map(function(objR_a) { return 'Reserved' + (objR_a.skip ? ' (Skip)' : '') + ' ' + hex4(objR_a.start) + '-' + hex4(objR_a.start + objR_a.size - 1) + (objR_a.plat ? ' (' + objR_a.file + ')' : (objR_a.buffer ? ' (Option Buffer)' : '')); })
			.concat(arrPaged.map(function(objP_a) { return 'Paged ' + hex4(objP_a.start) + '-' + hex4(objP_a.start + objP_a.size - 1) + ((objPageWindow && (objPageWindow.start === objP_a.start)) ? (((objOptions.platform === 'zxn') && (objPageWindow.startbank >= 2)) ? ' from Next bank ' : ' from bank ') + objPageWindow.startbank : ''); }))
			.concat(arrSafeAreas.map(function(objA_a) { return 'Safe ' + hex4(objA_a.start) + '-' + hex4(objA_a.start + objA_a.size - 1); })).join(', '));
		if (Object.keys(objPinned).length > 0)
		{
			arrLayout.push('Must stay in sight of the pages - safe memory (called from a page, or at any time): ' + Object.keys(objPinned).filter(function(str_a) { return !/_n$/.test(str_a); }).join(', '));
		}
	}

	if (objPlat.rom && ((objOptions.library === 'rom') || (arrReserve.length > 0) || (arrPaged.length > 0) || (Object.keys(objClassPages || {}).length > 0)))
	{
		arrErrors.push({ file: '', line: 0, msg: 'a cartridge ROM (' + objOptions.platform + '): no Library: ROM, Option Reserve, Option Page or overlay classes' });
	}
	// messages name the files the user gave (a JS file, not its VB5 text)
	[arrErrors, arrWarnings, arrXref].forEach(function(arrList_a)
	{
		arrList_a.forEach(function(objE_a) { if (objE_a.file && (objOrigName[objE_a.file] !== undefined)) { objE_a.file = objOrigName[objE_a.file]; } });
	});
	return {
		asm: objPlat.rom ? romLayout(holeLayout(linkTidy(arrAsm.join('\n')) + romTail())) : armText(x86Text(winLayout(m65Numbers((blnHighCode ? highLayout : holeLayout)(linkTidy(blnX86 ? arrAsm.join('\n').replace(/\(([^()\n]*)\)&\$FFFF/g, '($1)') : (blnArm ? arrAsm.join('\n').replace(/\(([^()\n]*)\)&\$FFFF/g, function(str_a, strX_a) { return /^\s*[-$\d]/.test(strX_a) ? '(' + strX_a + ')' : '(' + strX_a + ')-ntc_ram'; }) : arrAsm.join('\n')))))))),
		libasm: strLibAsm,
		vbfiles: arrFiles,
		layout: arrLayout,
		errors: arrErrors,
		warnings: arrWarnings,
		xref: arrXref,
		map: strMap,
		procs: arrProcList,
		stats: {
			threadbytes: intBytes,
			keywords: intKeywords,
			variables: arrDecl.length,
			temps: intMaxTemp + 1,
			stemps: intMaxSTemp + 1,
			normal: blnNormalUsed,
			start: strStartMode
		}
	};
}

// ============================================================
// ntcRomAsm - the keyword library as a CPC ROM (Library: ROM). The whole library for
// the platform (both modes) goes into an upper ROM at #C000 with a standard background ROM
// header; its variables go to fixed RAM (initialised ones copied from the ROM by its patcher,
// the rest cleared). A program built with library 'rom' keeps a jump block of the library
// labels it uses, each "label: jp <number>", and at its start finds the ROM and calls the
// ROM's patcher with the block: the numbers become the ROM's addresses. Numbers come from
// the registry (src/asm/ntc_rom_<platform>.txt): permanent, append only - so a ROM can be
// rebuilt and changed inside as much as needed, and programs built before keep working.
// Variables and constants keep fixed addresses / values (the registry records them).
//   strPlatform_a: cpcfw (cpcmin, cpc later)
//   strReg_a: the registry text ('' = none yet)
// Returns { asm, errors, symbols: [ { name, kind } ] (in registry order, new ones last) }
// ============================================================
// library labels the compiler's own code uses (besides every section's name and what the
// platform classes' #asm blocks name): what a ROM must export
var NTC_ROM_RUNTIME = ['kw_absv', 'kw_aget', 'kw_aget8', 'kw_bssinit', 'kw_callp', 'kw_callv', 'kw_stop', 'kw_irq', 'kw_turbo_off', 'kw_turbo_on',
	'mem_a1', 'mem_go', 'mem_res', 'mem_sel', 'ntc_csp', 'ntc_font', 'ntc_irqv', 'ntc_isl', 'ntc_isl_tick', 'ntc_isln', 'ntc_islshn', 'ntc_next', 'ntc_ovl_body',
	'ntc_ovl_enter', 'ntc_ovl_enterc', 'ntc_ovl_ret', 'ntc_ovl_kload', 'ntc_ovl_kloaded', 'ntc_ovl_kpage', 'ntc_ovl_kunload', 'ntc_ovl_kwin', 'ntc_ovl_kwback', 'ntc_ovl_lalloc', 'ntc_ovl_lc',
	'ntc_ovl_lfree', 'ntc_plat_irqon', 'ntc_xn', 'ovl_kres', 'ovl_lblk', 'ntc_nmode', 'ntc_isldue', 'ntc_hookpend', 'ntc_hookon', 'ntc_hookset', 'ntc_hook',
	'ntc_ip', 'ntc_ticks', 'ntc_mode', 'ntc_ivar', 'ntc_v_free', 'ntc_v_start', 'ntc_v_stamp', 'ntc_v_romen', 'ntc_v_rom', 'ntc_v_romold', 'ntc_rampt',
	'ntc_plat_exit', 'ntc_plat_memtop', 'ntc_fwcall', 'ntc_smode', 'ntc_gsp', 'ntc_gstack_top', 'gfx_begin', 'gfx_end'];
var NTC_ROM_DATA = 0x8800;		// the ROM's initialised variables (and its RAM code): #8800 - #93FF
var NTC_ROM_BSS = 0x9400;		// the rest of its variables (cleared): #9400 - #A5EF
var NTC_ROM_END = 0xA5F0;		// (#A5F0: the cpcfw fast ticker block)
var NTC_ROM_MAXSET = 8;			// the most ROMs in a keyword ROM set

// ============================================================
// ntcPrep - the flavour preprocessor: every file as VB5 text for the one parser and compiler.
// input_a: one text or [{ name, text }] (as ntcCompile); objOptions_a.flavour: the default
// for files that don't say (a file's first line "Option Flavour JS" / "//# Option Flavour JS"
// wins; a .js name means js; else vb5). Returns { files: [{ name, text, lines, orig }], errors }:
// lines = the source line of each VB line (messages), orig = the name the user gave.
// The flavours come from a factory (ntcFlavours): one function each, (file, options) ->
// { text, lines, cls, errors }; vb5 passes the text through.
// ============================================================
function ntcFlavours()
{
	return {
		vb5: function(objFile_a)
		{
			// the Option Flavour line itself is the preprocessor's: blanked (the lines stay put)
			return { text: String(objFile_a.text).replace(/^(\s*)(?:'#\s*)?option\s+flavour\b.*$/im, '$1'), errors: [] };
		},
		js: (typeof ntcFlavourJs === 'function') ? ntcFlavourJs : undefined,
		php: (typeof ntcFlavourPhp === 'function') ? ntcFlavourPhp : undefined,
		locomotive: (typeof ntcFlavourLoco === 'function') ? ntcFlavourLoco : undefined,
		natural: (typeof ntcFlavourNatural === 'function') ? ntcFlavourNatural : undefined
	};
}

function ntcPrep(input_a, objOptions_a)
{
	var objOptions = objOptions_a || {};
	var arrIn = (typeof input_a === 'string') ? [{ name: '', text: input_a }] : input_a;
	var objFlavours = ntcFlavours();
	var arrFiles = [];
	var arrErrors = [];
	var arrWarnings = [];

	arrIn.forEach(function(objFile_a)
	{
		var strText = String(objFile_a.text || '');
		var arrFirst = strText.match(/^\s*(?:\d+\s+)?(?:\/\/#\s*|'#\s*|rem\s*#\s*)?option\s+flavour\s+(\w+)/i);
		var strFlavour = arrFirst ? arrFirst[1].toLowerCase() : (/\.js$/i.test(objFile_a.name || '') ? 'js' : (/\.php$/i.test(objFile_a.name || '') ? 'php' : (/\.loc$/i.test(objFile_a.name || '') ? 'locomotive' : (/\.nat$/i.test(objFile_a.name || '') ? 'natural' : String(objOptions.flavour || 'vb5').toLowerCase()))));
		var fnFlavour = objFlavours[strFlavour];
		var objR = null;
		var strStem = String(objFile_a.name || 'main').replace(/\.[^.\/\\]*$/, '');

		if (!objFile_a.name)
		{
			objFile_a = { name: (strFlavour === 'js') ? 'main.js' : ((strFlavour === 'php') ? 'main.php' : 'main.bas'), text: strText, platform: objFile_a.platform };		// one text: main.bas / main.js / main.php
		}

		if (typeof fnFlavour !== 'function')
		{
			arrErrors.push({ file: objFile_a.name, line: 1, msg: 'no such flavour: ' + strFlavour + ' (' + Object.keys(objFlavours).filter(function(k_a) { return typeof objFlavours[k_a] === 'function'; }).join(', ') + ')' });
			return;
		}
		if (strFlavour === 'vb5' && typeof objFlavours.natural === 'function' && /^[ \t]*#natural\b/im.test(strText))
		{
			// a plain file with #natural ... #endnatural parts: those through the Natural flavour, the
			// rest as it is (the file keeps its name: a class stays a class)
			objR = objFlavours.natural(objFile_a, { naturalBlocks: true, files: arrIn });
			arrErrors = arrErrors.concat(objR.errors);
			arrFiles.push({ name: objFile_a.name, text: objR.text, lines: objR.lines, orig: objFile_a.name, flavour: 'natural', platform: objFile_a.platform });
			return;
		}
		if (strFlavour === 'vb5')
		{
			objR = fnFlavour(objFile_a, objOptions);
			arrFiles.push({ name: objFile_a.name, text: objR.text, platform: objFile_a.platform });
			return;
		}
		objR = (strFlavour === 'natural') ? fnFlavour(objFile_a, { files: arrIn }) : fnFlavour(objFile_a, objOptions);		// (Natural: the project's classes are its words)
		arrErrors = arrErrors.concat(objR.errors);
		arrWarnings = arrWarnings.concat(objR.warnings || []);
		arrFiles.push({ name: strStem + (objR.cls ? '.cls' : '.bas'), text: objR.text, lines: objR.lines, orig: objFile_a.name, flavour: strFlavour, platform: objFile_a.platform });
	});
	return { files: arrFiles, errors: arrErrors, warnings: arrWarnings };
}

// the ROM's file name (8 letters): NTCFW, NTCMIN, NTCCPC
function ntcRomFile(strPlatform_a)
{
	return (strPlatform_a === 'cpc') ? 'NTCCPC' : ('NTC' + strPlatform_a.toUpperCase().replace('CPC', ''));
}

// ============================================================
// ntcRomDisc(files) - a ROMDISC: read-only files kept in ROMs, the CPC FileSystem's volume R
// (asm/ntc_lib.asm section ntc_romdisc reads it). files: [{ name: 'LEVEL1.DAT', bytes: [...] }]
// (8.3 names). Returns { roms: [16512 byte arrays: an AMSDOS header + 16K], files: ['NTCDISC.ROM',
// 'NTCDISC2.ROM' ...], errors: [] }. Each ROM: a background ROM header at #C000 (its init does
// nothing), names "NTC DISC" ..., then "NTC", 2, "ROMDISC", 0, dw stamp, db place, db ROMs, dw
// directory; padded to #C040. ROM 0's directory at #C040: 18 byte entries (name 8 + extension 3,
// spaces after; flags - bit 0 compressed, none are yet; ROM; address; length, 3 bytes), the last
// with flags #80. The files' bytes follow one after another, on in the next ROM from #C040
// ============================================================
function ntcRomDisc(arrFiles_a)
{
	var arrErrors = [];
	var arrNames = [];
	var intDirLen = (arrFiles_a.length + 1) * 18;
	var arrStream = [];
	var arrRoms = [];
	var intI = 0;
	var intJ = 0;
	var intStamp = 0xFFFF;
	var intRom = 0;
	var intAddr = 0;

	function name83(str_a)
	{
		var arrM = String(str_a).toUpperCase().match(/^([A-Z0-9_\-$!#%&@^~{}]{1,8})(?:\.([A-Z0-9_\-$!#%&@^~{}]{1,3}))?$/);

		if (!arrM) { return null; }
		return (arrM[1] + '        ').substr(0, 8) + ((arrM[2] || '') + '   ').substr(0, 3);
	}
	function crc(int_a)
	{
		intStamp ^= (int_a & 0xFF) << 8;
		for (var intB = 0; intB < 8; intB++) { intStamp = (intStamp & 0x8000) ? (((intStamp << 1) ^ 0x1021) & 0xFFFF) : ((intStamp << 1) & 0xFFFF); }
	}
	for (intI = 0; intI < arrFiles_a.length; intI++)
	{
		var str83 = name83(arrFiles_a[intI].name);

		if (str83 === null) { arrErrors.push('ROMDISC: not an 8.3 name: ' + arrFiles_a[intI].name); continue; }
		if (arrNames.indexOf(str83) >= 0) { arrErrors.push('ROMDISC: two files called ' + arrFiles_a[intI].name); continue; }
		arrNames.push(str83);
	}
	if ((arrErrors.length > 0) || (0xC040 + intDirLen > 0x10000))
	{
		if (arrErrors.length === 0) { arrErrors.push('ROMDISC: too many files for the directory'); }
		return { roms: [], files: [], errors: arrErrors };
	}
	// where each file starts: its ROM and address
	var arrPlace = [];
	intRom = 0;
	intAddr = 0xC040 + intDirLen;
	for (intI = 0; intI < arrFiles_a.length; intI++)
	{
		var arrB = arrFiles_a[intI].bytes;

		if (intAddr > 0xFFFF) { intRom++; intAddr = 0xC040; }
		arrPlace.push({ rom: intRom, addr: intAddr, len: arrB.length });
		for (intJ = 0; intJ < arrB.length; intJ++)
		{
			arrStream.push({ rom: intRom, addr: intAddr, v: arrB[intJ] & 0xFF });
			crc(arrB[intJ]);
			intAddr++;
			if (intAddr > 0xFFFF) { intRom++; intAddr = 0xC040; }
		}
	}
	arrNames.forEach(function(str_a) { for (var intK = 0; intK < 11; intK++) { crc(str_a.charCodeAt(intK)); } });
	var intCount = 1;			// the ROMs used (the last file's last byte)
	arrPlace.forEach(function(objP_a) { if (objP_a.len > 0) { intCount = Math.max(intCount, objP_a.rom + 1); } });
	if (arrStream.length > 0) { intCount = Math.max(intCount, arrStream[arrStream.length - 1].rom + 1); }
	if (intCount > 8)
	{
		return { roms: [], files: [], errors: ['ROMDISC: more than 8 ROMs (128K)'] };
	}
	for (intI = 0; intI < intCount; intI++)
	{
		var arrR = [];
		var strNm = (intI === 0) ? 'NTC DISC' : 'NTC DISC' + (intI + 1);
		var intP = 0;

		for (intJ = 0; intJ < 0x4000; intJ++) { arrR.push(0); }
		arrR[0] = 1;			// a background ROM
		arrR[1] = 1;
		arrR[4] = 0x09;			// names at #C009
		arrR[5] = 0xC0;
		arrR[6] = 0xC3;			// jp init
		intP = 9;
		for (intJ = 0; intJ < strNm.length; intJ++) { arrR[intP++] = strNm.charCodeAt(intJ) | ((intJ === strNm.length - 1) ? 0x80 : 0); }
		arrR[intP++] = 0;
		'NTC'.split('').forEach(function(str_a) { arrR[intP++] = str_a.charCodeAt(0); });
		arrR[intP++] = 2;
		'ROMDISC'.split('').forEach(function(str_a) { arrR[intP++] = str_a.charCodeAt(0); });
		arrR[intP++] = 0;
		arrR[intP++] = intStamp & 0xFF;
		arrR[intP++] = intStamp >> 8;
		arrR[intP++] = intI;
		arrR[intP++] = intCount;
		arrR[intP++] = (intI === 0) ? 0x40 : 0;		// the directory (ROM 0: #C040)
		arrR[intP++] = (intI === 0) ? 0xC0 : 0;
		arrR[7] = (0xC000 + intP) & 0xFF;			// init: scf / ret
		arrR[8] = (0xC000 + intP) >> 8;
		arrR[intP++] = 0x37;
		arrR[intP++] = 0xC9;
		arrRoms.push(arrR);
	}
	// the directory
	for (intI = 0; intI <= arrNames.length; intI++)
	{
		var intE = 0x40 + intI * 18;

		if (intI === arrNames.length)
		{
			arrRoms[0][intE + 11] = 0x80;			// the end
			break;
		}
		for (intJ = 0; intJ < 11; intJ++) { arrRoms[0][intE + intJ] = arrNames[intI].charCodeAt(intJ); }
		arrRoms[0][intE + 11] = 0;
		arrRoms[0][intE + 12] = arrPlace[intI].rom;
		arrRoms[0][intE + 13] = arrPlace[intI].addr & 0xFF;
		arrRoms[0][intE + 14] = (arrPlace[intI].addr >> 8) & 0xFF;
		arrRoms[0][intE + 15] = arrPlace[intI].len & 0xFF;
		arrRoms[0][intE + 16] = (arrPlace[intI].len >> 8) & 0xFF;
		arrRoms[0][intE + 17] = (arrPlace[intI].len >> 16) & 0xFF;
	}
	arrStream.forEach(function(objB_a) { arrRoms[objB_a.rom][objB_a.addr - 0xC000] = objB_a.v; });
	// each with an AMSDOS header (binary, #C000, 16K), as the keyword ROMs
	var arrFilesOut = [];
	var arrOut = arrRoms.map(function(arrR_a, intI_a)
	{
		var strFile = 'NTCDISC' + ((intI_a > 0) ? String(intI_a + 1) : '');
		var arrH = [];
		var strN = (strFile + '        ').substr(0, 8) + 'ROM';
		var intSum = 0;

		for (var intK = 0; intK < 128; intK++) { arrH.push(0); }
		for (intK = 0; intK < 11; intK++) { arrH[1 + intK] = strN.charCodeAt(intK); }
		arrH[18] = 2;
		arrH[21] = 0x00; arrH[22] = 0xC0;
		arrH[24] = 0x00; arrH[25] = 0x40;
		arrH[26] = 0x00; arrH[27] = 0xC0;
		arrH[64] = 0x00; arrH[65] = 0x40; arrH[66] = 0;
		for (intK = 0; intK < 67; intK++) { intSum += arrH[intK]; }
		arrH[67] = intSum & 0xFF;
		arrH[68] = (intSum >> 8) & 0xFF;
		arrFilesOut.push(strFile + '.ROM');
		return arrH.concat(arrR_a);
	});
	return { roms: arrOut, files: arrFilesOut, errors: [] };
}

function ntcRomRegistry(strReg_a)
{
	var objReg = { list: [], byName: {}, order: [] };

	String(strReg_a || '').split(/\r?\n/).forEach(function(strLine_a)
	{
		var arrMatch = strLine_a.match(/^\s*(\d+|-)\s+(code|data|bss|const|gone)\s+([A-Za-z_]\w*)\s*(\S*)/);
		var objEntry = null;

		if (arrMatch)
		{
			objEntry = { num: (arrMatch[1] === '-') ? null : parseInt(arrMatch[1], 10), kind: arrMatch[2], name: arrMatch[3], value: arrMatch[4] ? parseInt(arrMatch[4].replace(/^#/, ''), 16) : null, order: objReg.order.length };
			if (objEntry.num !== null)
			{
				objReg.list[objEntry.num] = objEntry;
			}
			objReg.order.push(objEntry);
			objReg.byName[objEntry.name] = objEntry;
		}
	});
	return objReg;
}

function ntcRomAsm(strPlatform_a, strReg_a, objOpt_a)
{
	// DEPRECATED 20261208 - ROM library targets: the ROM builder (test/genrom.js calls this) is switched
	// off. The code below is as it was. To bring it back: take the next line out.
	if (!(objOpt_a && objOpt_a.deprecatedOk)) { throw new Error('ntcRomAsm: deprecated (20261208) - the ROM library targets are retired; the last ROMs are in deprecated/rom'); }
	// END DEPRECATED 20261208 - ROM library targets
	var objOpt = objOpt_a || {};
	var objPlace = objOpt.place || {};		// section name -> ROM of the set (0 = the main ROM; only @far sections move)
	var blnMeasure = (objOpt.measure === true);	// sizes only: one ROM with no 16K limit, markers around the @far sections
	var arrChunks = [];		// the code sections, in order: { name, far, start, end } (lines of arrCode)
	var arrRamChunks = [];	// the sections that run from RAM: { name, start, end } (lines of arrInit)
	var arrErrors = [];
	var objReg = ntcRomRegistry(strReg_a);
	var objRes = ntcCompile('Print\n', { platform: strPlatform_a, library: 'allmodes', sourcecomments: false });
	var arrSections = [];
	var objSec = null;
	var objDefined = {};
	var objKeep = {};
	var blnChanged = true;
	var Z80_WORDS = {};
	var arrCode = [];
	var arrInit = [];
	var arrBss = [];
	var arrConst = [];
	var objItems = {};		// label -> { kind, lines }
	var arrOrderNew = [];
	var arrOut = [];
	var arrSyms = [];
	var strIndent = '\t\t\t';
	var intNum = 0;
	var intRun = 0;
	var intIdx = 0;
	var strHex = '';

	'a b c d e h l af bc de hl ix iy sp ixh ixl iyh iyl i r nz z nc po pe p m high low not and or xor mod shl shr'.split(' ').forEach(function(str_a) { Z80_WORDS[str_a] = true; });
	if ((strPlatform_a !== 'cpcfw') && (strPlatform_a !== 'cpc') && (strPlatform_a !== 'cpcmin'))
	{
		arrErrors.push({ file: '', line: 0, msg: 'Library ROM: the CPC platforms only (not ' + strPlatform_a + ')' });
		return { asm: '', errors: arrErrors, symbols: [] };
	}
	objRes.errors.forEach(function(objErr_a)
	{
		if (!/^not in library/.test(objErr_a.msg))
		{
			arrErrors.push(objErr_a);
		}
	});

	// the sections: header ;## name deps ..., then lines
	String(objRes.libasm).split('\n').forEach(function(strLine_a)
	{
		var arrMatch = strLine_a.match(/^;##\s+(\S+)/);

		if (arrMatch)
		{
			objSec = { name: arrMatch[1], header: strLine_a, lines: [] };
			arrSections.push(objSec);
			return;
		}
		if (objSec !== null)
		{
			objSec.lines.push(strLine_a);
		}
	});
	// @ramonly sections stay out of the ROM (a program has its own copy); what they name of
	// the ROM's is exported (registry entries) for that copy
	var arrRamOnlyUses = [];
	arrSections = arrSections.filter(function(objSec_a)
	{
		if (!/\s@ramonly\b/.test(objSec_a.header))
		{
			return true;
		}
		objSec_a.lines.forEach(function(str_a) { arrRamOnlyUses = arrRamOnlyUses.concat(str_a.replace(/"[^"]*"|'[^']*'/g, '').replace(/;.*$/, '').match(/[A-Za-z_]\w*/g) || []); });
		if (objSec_a.name === 'ntc_gfx')
		{
			arrRamOnlyUses.push('ntc_urom_off', 'ntc_urom_on');		// (its ROM hooks: ntcRomHook)
		}
		return false;
	});
	// one Interrupt-hook window for both: ntc_xnh (it is a superset of ntc_xn)
	arrSections = arrSections.filter(function(objSec_a) { return !((objSec_a.name === 'ntc_xn') && !/\(normal mode copy\)/.test(objSec_a.header) && (objSec_a.lines.join('\n').indexOf('ntc_hookpend') < 0)); });

	// IF NTC_ROMLIB ... [ELSE ...] ENDIF in the platform files: the ROM's version kept (without
	// the IF), the RAM version dropped; IFDEF NTC_ZXN ... [ELSE ...] ENDIF (the Next's part: no
	// ROM there; the MSX's, a Next dot command's the same): the ELSE part kept; other IFs pass through
	arrSections.forEach(function(objSec_a)
	{
		var arrStack = [];
		var arrKept = [];

		function keeping()
		{
			return arrStack.every(function(objF_a) { return !objF_a.romlib || objF_a.keep; });
		}
		objSec_a.lines.forEach(function(strLine_a)
		{
			var strCode = strLine_a.replace(/;.*$/, '');

			if (/^\s*IF\s+NTC_ROMLIB\b/i.test(strCode))
			{
				arrStack.push({ romlib: true, keep: true });
				return;
			}
			if (/^\s*IFDEF\s+NTC_(ZXN|ISLC|PGLOADED|MSXDOS|ZXNDOT|ZXNDOTL|EP128|ZEAL)\b/i.test(strCode))		// (20261125-1: EP128 - the Enterprise's parts; 20261208-1: ZEAL - the Zeal's)
			{
				arrStack.push({ romlib: true, keep: false });
				return;
			}
			if (/^\s*IFNDEF\s+NTC_ZXN\b/i.test(strCode))
			{
				arrStack.push({ romlib: true, keep: true });		// (the CPC's part kept, the Next's ELSE dropped)
				return;
			}
			if (/^\s*IF(N?DEF|N?USED)?\b/i.test(strCode))
			{
				arrStack.push({ romlib: false });
			}
			else if (/^\s*ELSE\b/i.test(strCode) && (arrStack.length > 0) && arrStack[arrStack.length - 1].romlib)
			{
				arrStack[arrStack.length - 1].keep = !arrStack[arrStack.length - 1].keep;
				return;
			}
			else if (/^\s*ENDIF\b/i.test(strCode) && (arrStack.length > 0))
			{
				if (arrStack.pop().romlib)
				{
					return;
				}
			}
			if (keeping())
			{
				arrKept.push(strLine_a);
			}
		});
		objSec_a.lines = arrKept;
	});

	// the program's symbols the library uses become variables the program's start sets (or
	// fixed values for the ROM)
	function adapt(strLine_a)
	{
		var str = strLine_a;

		str = str.replace(/^(\s+)ld\s+(hl|de),\s*ntc_free\s*\+\s*256\b/i, '$1ld $2, (ntc_v_free)\n$1inc ' + '$2'.charAt(0));
		str = str.replace(/^(\s+ld\s+(?:hl|de)\s*,\s*)ntc_free\b/i, '$1(ntc_v_free)');
		str = str.replace(/^(\s+ld\s+(?:hl|de)\s*,\s*)ntc_start\b/i, '$1(ntc_v_start)');
		str = str.replace(/^(\s+ld\s+(?:hl|de)\s*,\s*)NTC_STAMP\b/i, '$1(ntc_v_stamp)');
		if (/^\s*ASSERT\b.*\bntc_free\b/i.test(str))
		{
			str = '\t\t\t; (ROM: the program checks it)';
		}
		return str;
	}
	arrSections.forEach(function(objSec_a)
	{
		var arrOut2 = [];
		var intSkip = 0;
		var intRomEn = 0;

		objSec_a.lines.forEach(function(strLine_a)
		{
			var strCode = strLine_a.replace(/;.*$/, '');

			if (/^\s*IF\s+NTC_STRMAX\s*<\s*255/i.test(strCode))
			{
				intSkip = 1;
				return;
			}
			if (/^\s*IF\s+MEM_BANKS\s*>\s*0/i.test(strCode))
			{
				intSkip = 2;		// true in the ROM (64 banks): the block stays, without IF / ENDIF
				return;
			}
			if (/^\s*IF\s+NTC_ROMENABLE\b/i.test(strCode))
			{
				intRomEn++;
				arrOut2.push(strIndent + 'ld a, (ntc_v_romen)\t; (ROM: Option RomEnable, set by the program)');
				arrOut2.push(strIndent + 'or a');
				arrOut2.push(strIndent + 'jr z, ' + objSec_a.name + '_nre' + intRomEn);
				intSkip = 3;
				return;
			}
			if (/^\s*ENDIF\b/i.test(strCode) && (intSkip > 0))
			{
				if (intSkip === 3)
				{
					arrOut2.push(objSec_a.name + '_nre' + intRomEn + ':');
				}
				intSkip = 0;
				return;
			}
			if (intSkip === 1)
			{
				return;
			}
			arrOut2 = arrOut2.concat(adapt(strLine_a).split('\n'));
		});
		objSec_a.lines = arrOut2;
	});
	// cpcfw: the fast ticker event calls into this ROM (ROM select = its number), and Top stays
	// below the ROM's RAM
	arrSections.forEach(function(objSec_a)
	{
		if (objSec_a.name === 'ntc_plat_irq')
		{
			objSec_a.lines = objSec_a.lines.map(function(str_a)
			{
				if (/^\s+ld\s+c\s*,\s*#FF\b/i.test(str_a))
				{
					return strIndent + 'ld a, (ntc_v_rom)\t; (ROM: the event runs in this ROM)\n' + strIndent + 'ld c, a';
				}
				if (/^\s+ld\s+\(ntc_fwtop\)\s*,\s*hl/i.test(str_a))
				{
					return strIndent + '; (ROM: Top stays below the ROM\'s RAM)';
				}
				return str_a;
			}).join('\n').split('\n');
		}
		if (objSec_a.name === 'ntc_plat_data')
		{
			objSec_a.lines = objSec_a.lines.map(function(str_a) { return str_a.replace(/^(ntc_fwtop:\s+dw\s+)(?:#A600|NTC_FWTOP)\b/i, '$1NTC_ROMDATA'); });
		}
	});

	// sections that use a label nothing defines (a platform's unused parts) are left out,
	// and so on until all is defined
	function labelsOf(objSec_a)
	{
		var arrLabels = [];

		objSec_a.lines.forEach(function(str_a)
		{
			var arrMatch = str_a.match(/^([A-Za-z_]\w*)(?::|\s+equ\b|\s+(?:db|dw|ds|defb|defw|defs)\b)/i);

			if (arrMatch)
			{
				arrLabels.push(arrMatch[1]);
			}
		});
		return arrLabels;
	}
	function usesOf(objSec_a)
	{
		var arrUses = [];

		objSec_a.lines.forEach(function(str_a)
		{
			var strCode = str_a.replace(/"[^"]*"|'[^']*'/g, '""').replace(/;.*$/, '').replace(/^[A-Za-z_]\w*:?/, '');
			var arrParts = strCode.replace(/^\s+/, '').split(/\s+/);

			if ((arrParts.length < 2) || /^(equ)$/i.test(arrParts[0]))
			{
				arrParts = (strCode.match(/\bequ\b(.*)$/i) || ['', ''])[1].match(/[A-Za-z_]\w*/g) || [];
			}
			else
			{
				arrParts = arrParts.slice(1).join(' ').match(/[A-Za-z_]\w*/g) || [];
			}
			arrParts.forEach(function(strWord_a)
			{
				if ((Z80_WORDS[strWord_a.toLowerCase()] === undefined) && !/^#?[0-9A-Fa-f]+h?$/.test(strWord_a))
				{
					arrUses.push(strWord_a);
				}
			});
		});
		return arrUses;
	}
	arrSections.forEach(function(objSec_a) { objKeep[objSec_a.header + '|' + arrSections.indexOf(objSec_a)] = true; objSec_a.keep = true; });
	while (blnChanged)
	{
		blnChanged = false;
		objDefined = { NTC_M3: 1, NTC_PGFIX: 1, ntc_pgfix: 1, NTC_ROMDATA: 1, NTC_ROMBSS: 1, NTC_STRMAX: 1, NTC_MEMBANKS: 1, NTC_WINHOLE: 1, NTC_WINPAGED: 1, NTC_INTS: 1, ntc_end: 1, NTC_BUFSIZE: 1, NTC_PLATRSV: 1, NTC_ISLN: 1, ntc_memtab: 1, ntc_v_free: 1, ntc_v_start: 1, ntc_v_stamp: 1, ntc_v_romen: 1, ntc_v_rom: 1, ntc_v_romold: 1, ntc_rx_cur: 1, ntc_rx_bc: 1 };
		for (var intD = 0; intD < NTC_ROM_MAXSET; intD++) { objDefined['ntc_rx_s' + intD] = 1; }
		arrSections.forEach(function(objSec_a)
		{
			if (objSec_a.keep)
			{
				labelsOf(objSec_a).forEach(function(str_a) { objDefined[str_a] = 1; });
			}
		});
		arrSections.forEach(function(objSec_a)
		{
			if (objSec_a.keep && usesOf(objSec_a).some(function(str_a) { return objDefined[str_a] === undefined; }))
			{
				objSec_a.keep = false;
				blnChanged = true;
			}
		});
	}
	arrSections = arrSections.filter(function(objSec_a) { return objSec_a.keep; });

	// split: code (the ROM), initialised variables (RAM, copied from the ROM), the rest (RAM,
	// cleared), constants. A label with data after it is a variable; unlabelled data between
	// instructions is code (inline opcodes). The Graphics section runs from RAM: it reads the
	// screen, which the upper ROM hides
	var blnPrevData = false;
	arrSections.forEach(function(objSec_a)
	{
		var objItem = null;
		var arrPending = [];		// labels on their own lines: the next line decides
		var arrPrefix = [];			// unlabelled data after a buffer (ds): the next variable's (a capacity byte)
		var blnRam = (objSec_a.name === 'ntc_gfx') || /\s@romram\b/.test(objSec_a.header);

		// a run: variables one after another in the source - kept together, in order. @data
		// sections straight after each other (ntc_data's split) stay one run: the registry
		// keeps the order their variables had as one section
		var blnDataSec = /\s@data\b/.test(objSec_a.header);
		if (!(blnDataSec && blnPrevData))
		{
			intRun++;
		}
		blnPrevData = blnDataSec || (objSec_a.name === 'ntc_data');
		var arrTo = blnRam ? arrInit : arrCode;		// the code that runs from RAM goes into the image

		function prefixBack()
		{
			// no variable followed: the lines stay with the one before
			arrPrefix.forEach(function(str_a) { objItem.lines.push(str_a); objItem.ds = false; });
			arrPrefix = [];
		}
		function alias(str_a, objOf_a)
		{
			objItem.lines.push(str_a + ':');		// another name in the same variable
			objItems[str_a] = { kind: 'alias', of: objOf_a };
		}
		var intChunkStart = arrCode.length;
		var intRamStart = arrInit.length;
		arrTo.push(objSec_a.header + (blnRam ? '  (ROM: runs from RAM)' : ''));
		objSec_a.lines.forEach(function(strLine_a)
		{
			var strCode = strLine_a.replace(/"[^"]*"/g, '""').replace(/;.*$/, '');
			var arrLabel = strCode.match(/^([A-Za-z_]\w*):?(\s+(.*))?$/);
			var strBody = arrLabel ? (arrLabel[3] || '') : strCode.replace(/^\s+/, '');
			var blnData = /^(db|dw|ds|defb|defw|defs|dm|byte|word)\b/i.test(strBody);
			var blnDs = /^(ds|defs)\b/i.test(strBody);
			var strLabel = arrLabel ? arrLabel[1] : null;

			if (strCode.replace(/\s+/g, '').length === 0)
			{
				return;		// comments and blank lines stay out of the ROM text
			}
			if (strLabel && /^equ\b/i.test(strBody))
			{
				if (objItem !== null) { prefixBack(); }
				arrConst.push(strLine_a);
				objItems[strLabel] = { kind: 'const' };
				objItem = null;
				intRun++;
				return;
			}
			if (strLabel && (strBody.length === 0))
			{
				arrPending.push(strLabel);
				return;
			}
			if (blnData && (strLabel || (arrPending.length > 0)))
			{
				var strMain = strLabel || arrPending.pop();
				var arrBefore = arrPrefix;

				arrPrefix = [];
				if ((objItem !== null) && strLabel && (arrPending.length > 0))
				{
					// labels alone between two variables: the end of the first (ntc_pgstk_top)
					prefixBack();
					arrPending.forEach(function(str_a) { alias(str_a, objItem); });
					arrPending = [];
				}
				objItem = { label: strMain, lines: arrBefore.slice(0), ds: blnDs && (arrBefore.length === 0), run: intRun, idx: intIdx++ };
				arrPending.forEach(function(str_a) { alias(str_a, objItem); });
				objItem.lines.push(strLabel ? strLine_a : (strMain + ':' + strLine_a));
				objItems[strMain] = objItem;
				arrPending = [];
				return;
			}
			if (blnData && (objItem !== null) && (arrPending.length === 0))
			{
				if (objItem.ds && !blnDs)
				{
					arrPrefix.push(strLine_a);		// after a buffer: wait and see
					return;
				}
				prefixBack();
				objItem.lines.push(strLine_a);
				objItem.ds = objItem.ds && blnDs;
				return;
			}
			if (blnData && blnDataSec && (objItem === null) && (arrPending.length === 0))
			{
				arrPrefix.push(strLine_a);		// a @data section's first, unlabelled data: the next variable's (a capacity byte)
				return;
			}
			if (objItem !== null)
			{
				prefixBack();
			}
			objItem = null;
			intRun++;
			arrPending.forEach(function(str_a)
			{
				arrTo.push(ntcRomHook(strPlatform_a, objSec_a.name, str_a, str_a + ':'));
				objItems[str_a] = { kind: 'code' };
			});
			arrPending = [];
			if (strLabel)
			{
				objItems[strLabel] = { kind: 'code' };
			}
			arrTo.push(ntcRomHook(strPlatform_a, objSec_a.name, strLabel, strLine_a));
		});
		if (objItem !== null)
		{
			// labels at the end of a section after a variable: its end (ntc_gstack_top)
			prefixBack();
			arrPending.forEach(function(str_a) { alias(str_a, objItem); });
			arrPending = [];
		}
		arrPending.forEach(function(str_a)
		{
			arrTo.push(str_a + ':');
			objItems[str_a] = { kind: 'code' };
		});
		if (!blnRam)
		{
			arrChunks.push({ name: objSec_a.name, far: /\s@far\b/.test(objSec_a.header), start: intChunkStart, end: arrCode.length,
				deps: objSec_a.header.replace(/^;##\s+\S+/, '').split(/\s+/).filter(function(str_a) { return /^[A-Za-z_]\w*$/.test(str_a); }) });
		}
		else
		{
			arrRamChunks.push({ name: objSec_a.name, start: intRamStart, end: arrInit.length });
		}
	});
	// which sections each section's code names (genrom.js keeps @far sections that use each other together)
	(function()
	{
		var objOwner = {};
		arrChunks.forEach(function(objC_a)
		{
			arrCode.slice(objC_a.start, objC_a.end).join('\n').split('\n').forEach(function(str_a)
			{
				var arrM = str_a.match(/^([A-Za-z_]\w*):?(?:\s|$)/);
				if (arrM) { objOwner[arrM[1]] = objC_a.name; }
			});
		});
		arrChunks.forEach(function(objC_a)
		{
			var objU = {};
			(arrCode.slice(objC_a.start, objC_a.end).join('\n').replace(/;.*$/gm, '').match(/[A-Za-z_]\w*/g) || []).forEach(function(str_a)
			{
				if (objOwner[str_a] && (objOwner[str_a] !== objC_a.name)) { objU[objOwner[str_a]] = true; }
			});
			objC_a.uses = Object.keys(objU);
		});
	})();
	// a keyword ROM set: which ROM each section's code is in (the main ROM unless placed)
	var intRoms = 1;
	arrChunks.forEach(function(objC_a)
	{
		objC_a.rom = (objC_a.far && objPlace[objC_a.name]) ? objPlace[objC_a.name] : 0;
		intRoms = Math.max(intRoms, objC_a.rom + 1);
	});
	if (intRoms > NTC_ROM_MAXSET)
	{
		arrErrors.push({ file: '', line: 0, msg: 'Library ROM: a set of more than ' + NTC_ROM_MAXSET + ' ROMs' });
	}
	// the ROM's own variables for the set: ntc_rx_cur = the ROM in now, ntc_rx_s0 ... = each
	// ROM's slot (as B = #DF, C = slot: out (c), c selects it), filled by ntc_rom_patch
	var arrRxVars = [['ntc_rx_cur', 'dw 0', 'the ROM of the set selected now (C = its slot, B = #DF)'], ['ntc_rx_bc', 'dw 0', 'a far call: BC kept here']];
	for (var intS = 0; intS < NTC_ROM_MAXSET; intS++)
	{
		arrRxVars.push(['ntc_rx_s' + intS, 'dw 0', 'ROM ' + intS + ' of the set: its slot (B = #DF, C = slot)']);
	}
	intRun++;
	arrRxVars.forEach(function(arrV_a)
	{
		objItems[arrV_a[0]] = { label: arrV_a[0], lines: [arrV_a[0] + ':\t' + arrV_a[1] + '\t\t\t; ' + arrV_a[2]], ds: false, run: intRun, idx: intIdx++ };
	});
	// the values the program's start sets (its own symbols the library needs)
	[['ntc_v_free', 'dw 0', 'the first free byte (the program\'s ntc_free)'], ['ntc_v_start', 'dw 0', 'the program\'s start (ntc_start)'],
		['ntc_v_stamp', 'dw 0', 'the build stamp of its page files (NTC_STAMP)'], ['ntc_v_romen', 'db 0', 'Option RomEnable (NTC_ROMENABLE)'],
		['ntc_v_rom', 'db 0', 'this ROM\'s number'], ['ntc_v_romold', 'db 0', 'the ROM selection before the program']].forEach(function(arrV_a)
	{
		objItems[arrV_a[0]] = { label: arrV_a[0], lines: [arrV_a[0] + ':\t' + arrV_a[1] + '\t\t\t; ' + arrV_a[2]], ds: false, run: ++intRun, idx: intIdx++ };
	});
	if (strPlatform_a === 'cpcfw')
	{
		// the code in RAM switches the upper ROM off while it reads the screen (the firmware's
		// own calls, so its interrupts keep the state)
		arrInit.push('ntc_urom_off:');
		arrInit.push(strIndent + 'push af\n' + strIndent + 'push bc\n' + strIndent + 'push de\n' + strIndent + 'push hl');
		arrInit.push(strIndent + 'call #B903\t\t; KL U ROM DISABLE');
		arrInit.push(strIndent + 'pop hl\n' + strIndent + 'pop de\n' + strIndent + 'pop bc\n' + strIndent + 'pop af\n' + strIndent + 'ret');
		arrInit.push('ntc_urom_on:');
		arrInit.push(strIndent + 'push af\n' + strIndent + 'push bc\n' + strIndent + 'push de\n' + strIndent + 'push hl');
		arrInit.push(strIndent + 'call #B900\t\t; KL U ROM ENABLE');
		arrInit.push(strIndent + 'pop hl\n' + strIndent + 'pop de\n' + strIndent + 'pop bc\n' + strIndent + 'pop af\n' + strIndent + 'ret');
	}
	else
	{
		// cpc, cpcmin: the gate array directly (NTC's interrupt handler turns the ROM on for
		// its calls while ntc_uroff is 1)
		arrInit.push('ntc_urom_off:');
		arrInit.push(strIndent + 'push af\n' + strIndent + 'push bc');
		arrInit.push(strIndent + 'ld a, 1\n' + strIndent + 'ld (ntc_uroff), a');
		arrInit.push(strIndent + 'ld a, (ntc_smode)\n' + strIndent + 'or #8C\t\t\t\t; both ROMs off');
		arrInit.push(strIndent + 'ld b, #7F\n' + strIndent + 'out (c), a');
		arrInit.push(strIndent + 'pop bc\n' + strIndent + 'pop af\n' + strIndent + 'ret');
		arrInit.push('ntc_urom_on:');
		arrInit.push(strIndent + 'push af\n' + strIndent + 'push bc');
		arrInit.push(strIndent + 'ld a, (ntc_smode)\n' + strIndent + 'or #84\t\t\t\t; the upper ROM (this one) on');
		arrInit.push(strIndent + 'ld b, #7F\n' + strIndent + 'out (c), a');
		arrInit.push(strIndent + 'xor a\n' + strIndent + 'ld (ntc_uroff), a');
		arrInit.push(strIndent + 'pop bc\n' + strIndent + 'pop af\n' + strIndent + 'ret');
	}
	objItems.ntc_urom_off = { kind: 'code' };
	objItems.ntc_urom_on = { kind: 'code' };

	// ---- a set of more than one ROM: the code that crosses from one ROM to another goes through
	// RAM (always in sight, whichever ROM is selected). A far call: xc_<label> (10 bytes each) keeps
	// BC, puts the label in BC and jumps to ntc_rx_c<rom>, which keeps the ROM in now on the stack,
	// selects the label's ROM (ntc_rx_sel), calls it, selects the first ROM again and returns -
	// registers and flags pass both ways. Only real stack code may cross (@far sections, and what
	// calls them on the real stack): a call becomes a far call, a jp / jr a far call and ret.
	// A program's jump block reaches a routine in another ROM through its xc_ (the index has it).
	var objLabelRom = {};		// code label -> its ROM (RAM code: 'ram')
	var objXc = {};				// labels that need an xc_ stub
	var arrCross = [];			// what was rewritten in sections that are not @far (genrom.js lists it)
	var intTramp = 0;
	function codeLabelsOf(arrLines_a)
	{
		var arrL = [];

		arrLines_a.join('\n').split('\n').forEach(function(str_a)
		{
			var arrM = str_a.match(/^([A-Za-z_]\w*):?(?:\s|$)/);

			if (arrM && !/^\s*[A-Za-z_]\w*:?\s+equ\b/i.test(str_a))
			{
				arrL.push(arrM[1]);
			}
		});
		return arrL;
	}
	arrChunks.forEach(function(objC_a)
	{
		codeLabelsOf(arrCode.slice(objC_a.start, objC_a.end)).forEach(function(str_a) { objLabelRom[str_a] = objC_a.rom; });
	});
	codeLabelsOf(arrInit).forEach(function(str_a) { objLabelRom[str_a] = 'ram'; });
	function crossRewrite(arrLines_a, intRom_a, strWhere_a, blnFar_a)
	{
		var arrNew = [];
		var arrTr = [];

		arrLines_a.join('\n').split('\n').forEach(function(strLine_a)
		{
			var strCode = strLine_a.replace(/"[^"]*"|'[^']*'/g, '""').replace(/;.*$/, '');
			var arrM = strCode.match(/^([A-Za-z_]\w*:?)?(\s+)([A-Za-z]+)\b\s*(.*?)\s*$/);
			var strPre = '';
			var strOp = '';
			var arrArgs = [];
			var strT = '';
			var strCc = '';

			if (!arrM)
			{
				arrNew.push(strLine_a);
				return;
			}
			strPre = arrM[1] || '';
			strOp = arrM[3].toLowerCase();
			arrArgs = arrM[4].length ? arrM[4].split(',').map(function(str_a) { return str_a.replace(/^\s+|\s+$/g, ''); }) : [];
			if (/^(call|jp|jr|djnz)$/.test(strOp) && (arrArgs.length > 0))
			{
				strT = arrArgs[arrArgs.length - 1];
				strCc = (arrArgs.length > 1) ? arrArgs[0] : '';
				if (/^[A-Za-z_]\w*$/.test(strT) && (typeof objLabelRom[strT] === 'number') && (objLabelRom[strT] !== intRom_a))
				{
					objXc[strT] = true;
					if (!blnFar_a)
					{
						arrCross.push(strWhere_a + ': ' + strLine_a.replace(/^\s+/, ''));
					}
					if (strOp === 'djnz')
					{
						arrErrors.push({ file: '', line: 0, msg: 'Library ROM set: djnz to another ROM (' + strWhere_a + ': ' + strT + ')' });
					}
					else if (strOp === 'call')
					{
						arrNew.push(strPre + '\t\t\tcall ' + (strCc ? strCc + ', ' : '') + 'xc_' + strT + '\t; (far: ROM ' + objLabelRom[strT] + ')');
					}
					else if (!strCc)
					{
						arrNew.push(strPre + '\t\t\tcall xc_' + strT + '\t; (far: ROM ' + objLabelRom[strT] + ', was ' + strOp + ')');
						arrNew.push('\t\t\tret');
					}
					else
					{
						arrNew.push(strPre + '\t\t\tjp ' + strCc + ', ntc_xt_' + intTramp + '\t; (far: ROM ' + objLabelRom[strT] + ', was ' + strOp + ')');
						arrTr.push('ntc_xt_' + intTramp + ':');
						arrTr.push('\t\t\tcall xc_' + strT);
						arrTr.push('\t\t\tret');
						intTramp++;
					}
					return;
				}
			}
			if (!/^(db|dw|ds|defb|defw|defs|dm|byte|word|equ)$/.test(strOp))
			{
				(arrM[4].match(/[A-Za-z_]\w*/g) || []).forEach(function(strW_a)
				{
					if ((typeof objLabelRom[strW_a] === 'number') && (objLabelRom[strW_a] !== intRom_a))
					{
						arrErrors.push({ file: '', line: 0, msg: 'Library ROM set: ' + strWhere_a + ' names ' + strW_a + ' in another ROM other than by call / jp (' + strLine_a.replace(/^\s+/, '') + ')' });
					}
				});
			}
			arrNew.push(strLine_a);
		});
		return arrNew.concat(arrTr);
	}
	if (intRoms > 1)
	{
		// (the code sections follow one another in arrCode: each is rewritten in its place)
		var arrCodeNew = [];

		arrChunks.forEach(function(objC_a)
		{
			var arrBody = crossRewrite(arrCode.slice(objC_a.start, objC_a.end), objC_a.rom, objC_a.name, objC_a.far);

			objC_a.start = arrCodeNew.length;
			arrCodeNew = arrCodeNew.concat(arrBody);
			objC_a.end = arrCodeNew.length;
		});
		arrCode = arrCodeNew;
		// code run from RAM is reached from the main ROM, so it names the main ROM's code
		// directly - except a RAM section that a far section uses (ntc_membank): there any ROM may be
		// in, so all its ROM code is reached by far calls
		var objFarUses = {};
		arrChunks.forEach(function(objC_a)
		{
			if (objC_a.rom > 0)
			{
				(arrCode.slice(objC_a.start, objC_a.end).join('\n').replace(/;.*$/gm, '').match(/[A-Za-z_]\w*/g) || []).forEach(function(str_a) { objFarUses[str_a] = true; });
			}
		});
		var arrInitNew = [];
		var intIat = 0;
		arrRamChunks.forEach(function(objR_a)
		{
			var arrR = arrInit.slice(objR_a.start, objR_a.end);
			var blnFarReached = codeLabelsOf(arrR).some(function(str_a) { return objFarUses[str_a] === true; });

			arrInitNew = arrInitNew.concat(arrInit.slice(intIat, objR_a.start));
			arrInitNew = arrInitNew.concat(blnFarReached ? crossRewrite(arrR, -1, objR_a.name, true) : crossRewrite(arrR, 0, objR_a.name, false));
			intIat = objR_a.end;
		});
		arrInit = arrInitNew.concat(arrInit.slice(intIat));
	}

	// the data items in registry order (known ones), then the new ones in source order
	var arrData = [];
	Object.keys(objItems).forEach(function(strName_a)
	{
		var objItem = objItems[strName_a];

		if (objItem.lines)
		{
			objItem.kind = objItem.ds ? 'bss' : 'data';
			arrData.push(strName_a);
		}
	});
	Object.keys(objItems).forEach(function(strName_a)
	{
		if (objItems[strName_a].kind === 'alias')
		{
			objItems[strName_a] = { kind: objItems[strName_a].of.kind };		// a name inside a variable: a variable too
		}
	});
	// what programs may name: every section's name, what the compiler's code and the platform
	// classes use, and the normal mode copies of those (label_n). Only these get registry
	// entries; the rest of the ROM's labels are its own and may change freely
	var objExport = {};
	arrSections.forEach(function(objSec_a) { objExport[objSec_a.name] = true; });
	NTC_ROM_RUNTIME.forEach(function(str_a) { objExport[str_a] = true; });
	arrRamOnlyUses.forEach(function(str_a) { objExport[str_a] = true; });
	if (typeof NTC_PLATFORM_CLASSES !== 'undefined')
	{
		Object.keys(NTC_PLATFORM_CLASSES[strPlatform_a] || {}).forEach(function(strFile_a)
		{
			(String(NTC_PLATFORM_CLASSES[strPlatform_a][strFile_a]).match(/[A-Za-z_]\w*/g) || []).forEach(function(str_a) { objExport[str_a] = true; });
		});
	}
	function exported(strName_a)
	{
		return (objExport[strName_a] === true) || ((strName_a.substr(-2) === '_n') && (objExport[strName_a.substr(0, strName_a.length - 2)] === true)) || (objReg.byName[strName_a] !== undefined);
	}
	// code: numbered (known numbers kept, new ones appended); variables and constants: by name
	intNum = objReg.list.length;
	objReg.list.forEach(function(objEntry_a)
	{
		if (objEntry_a)
		{
			arrSyms.push({ num: objEntry_a.num, name: objEntry_a.name, kind: ((objItems[objEntry_a.name] !== undefined) && (objItems[objEntry_a.name].kind === 'code')) ? 'code' : 'gone', known: true });
		}
	});
	Object.keys(objItems).forEach(function(strName_a)
	{
		if ((objItems[strName_a].kind === 'code') && exported(strName_a) && (objReg.byName[strName_a] === undefined))
		{
			arrSyms.push({ num: intNum++, name: strName_a, kind: 'code', known: false });
		}
	});
	var arrVars = [];
	objReg.order.forEach(function(objEntry_a)
	{
		if (objEntry_a.num === null)
		{
			arrVars.push({ name: objEntry_a.name, kind: (objItems[objEntry_a.name] !== undefined) ? objItems[objEntry_a.name].kind : 'gone', known: true });
		}
	});
	Object.keys(objItems).forEach(function(strName_a)
	{
		var strKind = objItems[strName_a].kind;

		if (((strKind === 'data') || (strKind === 'bss') || (strKind === 'const')) && exported(strName_a) && (objReg.byName[strName_a] === undefined))
		{
			arrVars.push({ name: strName_a, kind: strKind, known: false });
		}
	});
	// the data items: exported ones first (registry order, new ones appended), then the ROM's own
	// (a run moves as a whole: code may count on one variable following another, as
	// ntc_plat_mode's copy into ntc_sbpc ... ntc_sshift does)
	var objRunRank = {};
	function rank(str_a)
	{
		var objE = objReg.byName[str_a];

		if (objE) { return objE.order; }
		return exported(str_a) ? 100000 : 200000;
	}
	arrData.forEach(function(str_a)
	{
		var intR = objItems[str_a].run;

		objRunRank[intR] = (objRunRank[intR] === undefined) ? rank(str_a) : Math.min(objRunRank[intR], rank(str_a));
	});
	arrData.sort(function(strA_a, strB_a)
	{
		var objA = objItems[strA_a];
		var objB = objItems[strB_a];

		return (objRunRank[objA.run] - objRunRank[objB.run]) || (objA.run - objB.run) || (objA.idx - objB.idx);
	});

	function hex4(int_a)
	{
		return '#' + ('000' + (int_a & 0xFFFF).toString(16).toUpperCase()).substr(-4);
	}
	// a set: every routine a program may name that is outside the main ROM gets its xc_ (the
	// index points there), then the far call code (RAM)
	if (intRoms > 1)
	{
		arrSyms.forEach(function(objSym_a)
		{
			if ((objSym_a.kind === 'code') && (typeof objLabelRom[objSym_a.name] === 'number') && (objLabelRom[objSym_a.name] > 0))
			{
				objXc[objSym_a.name] = true;
			}
		});
		var objRomsUsed = {};
		arrInit.push('; ---- far calls between the ROMs of the set (see ntcRomAsm)');
		Object.keys(objXc).sort().forEach(function(str_a)
		{
			objRomsUsed[objLabelRom[str_a]] = true;
			arrInit.push('xc_' + str_a + ':\tld (ntc_rx_bc), bc\t; ' + str_a + ' (ROM ' + objLabelRom[str_a] + ')');
			arrInit.push(strIndent + 'ld bc, ' + str_a);
			arrInit.push(strIndent + 'jp ntc_rx_c' + objLabelRom[str_a]);
		});
		Object.keys(objRomsUsed).forEach(function(strK_a)
		{
			arrInit.push('ntc_rx_c' + strK_a + ':\t\t\t\t; a far call into ROM ' + strK_a + ': BC = where (the caller\'s BC in ntc_rx_bc)');
			arrInit.push(strIndent + 'ld (ntc_rx_jt + 1), bc');
			arrInit.push(strIndent + 'ld bc, (ntc_rx_cur)');
			arrInit.push(strIndent + 'push bc\t\t\t\t; the ROM in now');
			arrInit.push(strIndent + 'ld bc, (ntc_rx_s' + strK_a + ')');
			arrInit.push(strIndent + 'call ntc_rx_sel');
			arrInit.push(strIndent + 'ld bc, (ntc_rx_bc)');
			arrInit.push(strIndent + 'call ntc_rx_jt');
			arrInit.push(strIndent + 'ld (ntc_rx_bc), bc');
			arrInit.push(strIndent + 'pop bc');
			arrInit.push(strIndent + 'call ntc_rx_sel\t\t; that ROM again');
			arrInit.push(strIndent + 'ld bc, (ntc_rx_bc)');
			arrInit.push(strIndent + 'ret');
		});
		arrInit.push('ntc_rx_jt:\t\tjp 0\t\t\t; (the target, written by ntc_rx_c<rom>)');
		if (strPlatform_a === 'cpcfw')
		{
			// through the firmware (KL ROM SELECT), so its own record of the ROM in - which its
			// interrupt events put back after their far calls - stays right
			arrInit.push('ntc_rx_sel:\t\t\t\t; C = a slot: that ROM in (ntc_rx_cur first). Keeps AF, DE, HL, IX, IY and the interrupt state');
			arrInit.push(strIndent + 'ld (ntc_rx_cur), bc');
			arrInit.push(strIndent + 'push af\n' + strIndent + 'push de\n' + strIndent + 'push hl');
			arrInit.push(strIndent + 'ld a, i\t\t\t\t; P/V = interrupts on');
			arrInit.push(strIndent + 'push af');
			arrInit.push(strIndent + 'call #B90F\t\t; KL ROM SELECT (it lets interrupts in)');
			arrInit.push(strIndent + 'pop af');
			arrInit.push(strIndent + 'di');
			arrInit.push(strIndent + 'jp po, ntc_rx_sdi');
			arrInit.push(strIndent + 'ei');
			arrInit.push('ntc_rx_sdi:');
			arrInit.push(strIndent + 'pop hl\n' + strIndent + 'pop de\n' + strIndent + 'pop af');
			arrInit.push(strIndent + 'ret');
		}
		else
		{
			arrInit.push('ntc_rx_sel:\t\t\t\t; C = a slot: that ROM in (ntc_rx_cur first, for the interrupt handler). Keeps AF, DE, HL');
			arrInit.push(strIndent + 'ld b, #DF');
			arrInit.push(strIndent + 'ld (ntc_rx_cur), bc');
			arrInit.push(strIndent + 'out (c), c');
			arrInit.push(strIndent + 'ret');
		}
	}
	// the set's stamp: the ROMs of one build find each other by it
	var intSet = 0xFFFF;
	(function()
	{
		var strAll = arrCode.join('\n') + arrInit.join('\n') + JSON.stringify(objPlace);
		for (var intI = 0; intI < strAll.length; intI++)
		{
			intSet ^= (strAll.charCodeAt(intI) & 0xFF) << 8;
			for (var intB = 0; intB < 8; intB++) { intSet = (intSet & 0x8000) ? (((intSet << 1) ^ 0x1021) & 0xFFFF) : ((intSet << 1) & 0xFFFF); }
		}
	})();
	function amsdosHeader(strFile_a)
	{
		var strRomName = (strFile_a + '        ').substr(0, 8);
		var intSum = 2 + 0xC0 + 0x40 + 0xC0 + 0x40;
		var arrH = [];

		for (var intI = 0; intI < 8; intI++) { intSum += strRomName.charCodeAt(intI); }
		intSum += 0x52 + 0x4F + 0x4D;
		arrH.push(strIndent + 'ORG #C000 - 128\t\t; an AMSDOS header (WinAPE and ROM tools take it): binary, #C000, 16K');
		arrH.push(strIndent + 'db 0, "' + strRomName + '", "ROM"\t; user 0, the file name');
		arrH.push(strIndent + 'ds 6');
		arrH.push(strIndent + 'db 2');
		arrH.push(strIndent + 'dw 0, #C000');
		arrH.push(strIndent + 'db 0');
		arrH.push(strIndent + 'dw #4000, #C000');
		arrH.push(strIndent + 'ds 36');
		arrH.push(strIndent + 'dw #4000');
		arrH.push(strIndent + 'db 0');
		arrH.push(strIndent + 'dw ' + hex4(intSum) + '\t\t\t; checksum of bytes 0-66');
		arrH.push(strIndent + 'ds 59');
		return arrH;
	}
	function codeOf(intRom_a)
	{
		var arrC = [];

		arrChunks.forEach(function(objC_a, intI_a)
		{
			if (blnMeasure || (objC_a.rom === intRom_a))
			{
				if (blnMeasure && objC_a.far) { arrC.push('ntc_rom_ms' + intI_a + ':'); }
				arrC = arrC.concat(arrCode.slice(objC_a.start, objC_a.end));
				if (blnMeasure && objC_a.far) { arrC.push('ntc_rom_me' + intI_a + ':'); }
			}
		});
		return arrC;
	}
	// the ROM
	arrOut.push('; ============================================================');
	arrOut.push('; NTC BASIC keyword library ROM - ' + strPlatform_a + ' (generated by ntcRomAsm, ntc_compiler.js)');
	arrOut.push('; A background ROM: standard header, no BASIC commands (yet). Programs built with');
	arrOut.push('; Library: ROM find it at their start and call ntc_rom_patch with their jump block.');
	arrOut.push('; ============================================================');
	arrOut.push('NTC_ROMDATA\tequ ' + hex4(NTC_ROM_DATA) + '\t\t; its initialised variables (and RAM code), copied by ntc_rom_patch');
	arrOut.push('NTC_ROMBSS\tequ ' + hex4(NTC_ROM_BSS) + '\t\t; its other variables, cleared');
	arrOut.push('NTC_STRMAX\tequ 255\t\t\t; strings up to 255 characters (programs built for the ROM use 255)');
	arrOut.push('NTC_MEMBANKS\tequ 64\t\t\t; the Memory class: up to 4MB');
	arrOut.push('NTC_WINHOLE\tequ 0\t\t\t; (a program built round the window: seen at run time, its free RAM above #8000)');
	arrOut.push('NTC_WINPAGED\tequ 0\t\t\t; (the ROM: no code under the window)');
	arrOut.push('NTC_INTS\tequ 1\t\t\t; (the ROM: the safe points let interrupts in)');
	arrOut.push('NTC_ROMLIB\tequ 1\t\t\t; this is the keyword ROM');
	arrOut.push('NTC_BUFSIZE\tequ 2048\t\t; its buffer (ntc_buf)');
	arrOut.push('NTC_PLATRSV\tequ 0');
	arrOut.push('NTC_M3\t\tequ 0\t\t\t; (the ROM: no Mode 3)');
	arrOut.push('NTC_ISLN\tequ 16\t\t; (the ROM serves up to 16 interrupt classes)');
	arrOut.push('NTC_ROM_N\tequ ' + arrSyms.length + '\t\t\t; numbers in the index');
	arrOut.push('NTC_ROM_COUNT\tequ ' + intRoms + '\t\t\t; ROMs in the set (' + ntcRomFile(strPlatform_a) + '.ROM' + ((intRoms > 1) ? ' ... ' + ntcRomFile(strPlatform_a) + intRoms + '.ROM' : '') + ')');
	arrOut.push('NTC_ROM_SET\tequ ' + hex4(intSet) + '\t\t; the set\'s stamp (its ROMs find each other by it)');
	arrOut.push(arrConst.join('\n'));
	arrOut.push(strIndent + 'OUTPUT "' + ntcRomFile(strPlatform_a) + '.ROM"');
	strHex = '#4000';
	arrOut = arrOut.concat(amsdosHeader(ntcRomFile(strPlatform_a)));
	arrOut.push(strIndent + 'ORG ' + (blnMeasure ? '#4000\t\t\t; (measuring: no 16K limit)' : '#C000'));
	arrOut.push('ntc_rom_start:');
	arrOut.push(strIndent + 'db 1\t\t\t\t; a background ROM');
	arrOut.push(strIndent + 'db 1, 0, 0\t\t\t; mark, version, modification');
	arrOut.push(strIndent + 'dw ntc_rom_names');
	arrOut.push(strIndent + 'jp ntc_rom_init\t\t; (and one jp per BASIC command, later)');
	arrOut.push('ntc_rom_names:');
	var strNm = 'NTC ' + strPlatform_a.toUpperCase();
	arrOut.push(strIndent + 'db "' + strNm.substr(0, strNm.length - 1) + '", "' + strNm.substr(-1) + '" + #80\t; the ROM\'s name (one per platform: they can all be fitted)');
	arrOut.push(strIndent + 'db 0\t\t\t\t; (no BASIC commands yet)');
	arrOut.push('ntc_rom_block:\t\t\t\t; NTC\'s part: the program\'s start code reads it');
	arrOut.push(strIndent + 'db "NTC", 2\t\t\t; mark, format of this block');
	arrOut.push(strIndent + 'db "' + strPlatform_a.toUpperCase() + '", 0\t\t; the platform it is for');
	arrOut.push(strIndent + 'dw NTC_ROM_SET\t\t; the set\'s stamp');
	arrOut.push(strIndent + 'db 0, NTC_ROM_COUNT\t\t; this ROM\'s place in the set (0 = the main one), ROMs in the set');
	arrOut.push(strIndent + 'dw ntc_rom_patch\t\t; HL = jump block, BC = entries, A = this ROM\'s slot, DE = the set\'s slots');
	arrOut.push(strIndent + 'dw ntc_rom_index, NTC_ROM_N');
	arrOut.push('; the firmware starts background ROMs at power on: nothing to do (no RAM claimed)');
	arrOut.push('ntc_rom_init:');
	arrOut.push(strIndent + 'scf');
	arrOut.push(strIndent + 'ret');
	arrOut.push('; ntc_rom_patch - (call, from the program, this ROM selected) HL = the program\'s jump');
	arrOut.push('; block (3 bytes each: jp <number>), BC = its entries, A = this ROM\'s slot, DE = the');
	arrOut.push('; slots of the set\'s ROMs (NTC_ROM_COUNT bytes, the main one first). Sets up the ROM\'s');
	arrOut.push('; RAM (initialised variables copied, the rest cleared, the slots), then each number becomes');
	arrOut.push('; its address (a routine in another ROM of the set: its far call). NC = done. C = a number');
	arrOut.push('; this ROM hasn\'t got: DE = it.');
	arrOut.push('ntc_rom_patch:');
	arrOut.push(strIndent + 'push hl');
	arrOut.push(strIndent + 'push bc');
	arrOut.push(strIndent + 'push af');
	arrOut.push(strIndent + 'push de');
	arrOut.push(strIndent + 'ld hl, ntc_rom_img');
	arrOut.push(strIndent + 'ld de, NTC_ROMDATA');
	arrOut.push(strIndent + 'ld bc, ntc_rom_imgend - ntc_rom_img');
	arrOut.push(strIndent + 'ldir');
	arrOut.push(strIndent + 'ld hl, NTC_ROMBSS');
	arrOut.push(strIndent + 'ld de, NTC_ROMBSS + 1');
	arrOut.push(strIndent + 'ld bc, ntc_rom_bssend - NTC_ROMBSS - 1');
	arrOut.push(strIndent + 'ld (hl), 0');
	arrOut.push(strIndent + 'ldir');
	arrOut.push(strIndent + 'pop de\t\t\t\t; the slots: ntc_rx_s0 ... as #DF00 + slot');
	arrOut.push(strIndent + 'ld hl, ntc_rx_s0');
	arrOut.push(strIndent + 'ld b, NTC_ROM_COUNT');
	arrOut.push('ntc_rp_sl:');
	arrOut.push(strIndent + 'ld a, (de)');
	arrOut.push(strIndent + 'inc de');
	arrOut.push(strIndent + 'ld (hl), a');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld (hl), #DF');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'djnz ntc_rp_sl');
	arrOut.push(strIndent + 'ld hl, (ntc_rx_s0)');
	arrOut.push(strIndent + 'ld (ntc_rx_cur), hl\t\t; the main ROM is in');
	arrOut.push(strIndent + 'pop af');
	arrOut.push(strIndent + 'ld (ntc_v_rom), a');
	arrOut.push(strIndent + 'pop bc');
	arrOut.push(strIndent + 'pop hl');
	arrOut.push('ntc_rp_lp:');
	arrOut.push(strIndent + 'ld a, b');
	arrOut.push(strIndent + 'or c');
	arrOut.push(strIndent + 'ret z\t\t\t\t; all done (NC)');
	arrOut.push(strIndent + 'inc hl\t\t\t\t; past the jp');
	arrOut.push(strIndent + 'ld e, (hl)');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld d, (hl)\t\t\t; DE = the number, HL at its high byte');
	arrOut.push(strIndent + 'push hl');
	arrOut.push(strIndent + 'push bc');
	arrOut.push(strIndent + 'ld hl, NTC_ROM_N - 1');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'sbc hl, de');
	arrOut.push(strIndent + 'jr c, ntc_rp_bad\t\t; beyond this ROM\'s numbers');
	arrOut.push(strIndent + 'ld hl, ntc_rom_index');
	arrOut.push(strIndent + 'add hl, de');
	arrOut.push(strIndent + 'add hl, de');
	arrOut.push(strIndent + 'ld e, (hl)');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld d, (hl)\t\t\t; DE = its address');
	arrOut.push(strIndent + 'ld a, d');
	arrOut.push(strIndent + 'or e');
	arrOut.push(strIndent + 'jr z, ntc_rp_bad\t\t; 0: no longer in this ROM');
	arrOut.push(strIndent + 'pop bc');
	arrOut.push(strIndent + 'pop hl');
	arrOut.push(strIndent + 'ld (hl), d');
	arrOut.push(strIndent + 'dec hl');
	arrOut.push(strIndent + 'ld (hl), e');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'inc hl\t\t\t\t; the next entry');
	arrOut.push(strIndent + 'dec bc');
	arrOut.push(strIndent + 'jr ntc_rp_lp');
	arrOut.push('ntc_rp_bad:');
	arrOut.push(strIndent + 'pop bc');
	arrOut.push(strIndent + 'pop hl');
	arrOut.push(strIndent + 'ld d, (hl)\t\t\t; DE = the number it hasn\'t got');
	arrOut.push(strIndent + 'dec hl');
	arrOut.push(strIndent + 'ld e, (hl)');
	arrOut.push(strIndent + 'scf');
	arrOut.push(strIndent + 'ret');
	arrOut.push('; the index: number -> address (0: no longer in this ROM)');
	arrOut.push('ntc_rom_index:');
	arrSyms.sort(function(objA_a, objB_a) { return objA_a.num - objB_a.num; }).forEach(function(objSym_a)
	{
		var blnFarSym = (intRoms > 1) && (objSym_a.kind !== 'gone') && (typeof objLabelRom[objSym_a.name] === 'number') && (objLabelRom[objSym_a.name] > 0);
		arrOut.push(strIndent + 'dw ' + ((objSym_a.kind === 'gone') ? '0' : ((blnFarSym ? 'xc_' : '') + objSym_a.name)) + '\t\t; ' + objSym_a.num + ((objSym_a.kind === 'gone') ? ' (no longer here)' : (blnFarSym ? ' (ROM ' + objLabelRom[objSym_a.name] + ', a far call)' : '')));
	});
	arrOut.push('; ---- the library (code)');
	arrOut = arrOut.concat(codeOf(0));
	arrOut.push('; ---- initialised variables and the code that runs from RAM: assembled for NTC_ROMDATA, copied there');
	arrOut.push('ntc_rom_img:');
	arrOut.push(strIndent + 'DISP NTC_ROMDATA');
	arrData.forEach(function(strName_a)
	{
		if (objItems[strName_a].kind === 'data')
		{
			arrOut = arrOut.concat(objItems[strName_a].lines);
		}
	});
	arrOut.push('; ---- code that runs from RAM (addresses may change between ROMs: programs reach it through their jump block)');
	arrOut = arrOut.concat(arrInit);
	arrOut.push('ntc_rom_imgend_r:');
	arrOut.push('\t\t\tENT');
	arrOut.push('ntc_rom_imgend:');
	arrOut.push(strIndent + 'ASSERT ntc_rom_imgend_r <= NTC_ROMBSS, "the ROM\'s initialised variables reach #9400"');
	if (blnMeasure)
	{
		arrOut.push('ntc_rom_mend:');
		arrOut.push(strIndent + 'OUTEND');
	}
	else
	{
		arrOut.push(strIndent + 'ASSERT $ <= #10000, "the ROM is more than 16K"');
		arrOut.push(strIndent + 'ds #10000 - $, 0\t\t; to 16K');
		arrOut.push(strIndent + 'OUTEND');
	}
	// the other ROMs of the set: a header (a background ROM whose init does nothing), the block the
	// program's start code looks for, then their code
	for (var intK = 1; !blnMeasure && (intK < intRoms); intK++)
	{
		var strFileK = ntcRomFile(strPlatform_a) + (intK + 1);
		var strNmK = 'NTC ' + strPlatform_a.toUpperCase() + (intK + 1);
		arrOut.push('; ============================================================');
		arrOut.push('; ROM ' + intK + ' of the set: ' + strFileK + '.ROM');
		arrOut.push('; ============================================================');
		arrOut.push(strIndent + 'OUTPUT "' + strFileK + '.ROM"');
		arrOut = arrOut.concat(amsdosHeader(strFileK));
		arrOut.push(strIndent + 'ORG #C000');
		arrOut.push('ntc_rom' + intK + '_start:');
		arrOut.push(strIndent + 'db 1\t\t\t\t; a background ROM');
		arrOut.push(strIndent + 'db 1, 0, 0');
		arrOut.push(strIndent + 'dw ntc_rom' + intK + '_names');
		arrOut.push(strIndent + 'jp ntc_rom' + intK + '_init');
		arrOut.push('ntc_rom' + intK + '_names:');
		arrOut.push(strIndent + 'db "' + strNmK.substr(0, strNmK.length - 1) + '", "' + strNmK.substr(-1) + '" + #80');
		arrOut.push(strIndent + 'db 0');
		arrOut.push('ntc_rom' + intK + '_block:');
		arrOut.push(strIndent + 'db "NTC", 2');
		arrOut.push(strIndent + 'db "' + strPlatform_a.toUpperCase() + '", 0');
		arrOut.push(strIndent + 'dw NTC_ROM_SET');
		arrOut.push(strIndent + 'db ' + intK + ', NTC_ROM_COUNT');
		arrOut.push('ntc_rom' + intK + '_init:');
		arrOut.push(strIndent + 'scf');
		arrOut.push(strIndent + 'ret');
		arrOut = arrOut.concat(codeOf(intK));
		arrOut.push('ntc_rom' + intK + '_end:');
		arrOut.push(strIndent + 'ASSERT $ <= #10000, "ROM ' + intK + ' of the set is more than 16K"');
		arrOut.push(strIndent + 'ds #10000 - $, 0');
		arrOut.push(strIndent + 'OUTEND');
	}
	arrOut.push('; ---- the other variables: RAM from NTC_ROMBSS, not in the ROM');
	arrOut.push(strIndent + 'ORG NTC_ROMBSS');
	arrData.forEach(function(strName_a)
	{
		if (objItems[strName_a].kind === 'bss')
		{
			arrOut = arrOut.concat(objItems[strName_a].lines);
		}
	});
	arrOut.push('ntc_rom_bssend:');
	arrOut.push(strIndent + 'ASSERT ntc_rom_bssend <= ' + hex4(NTC_ROM_END) + ', "the ROM\'s variables reach #A5F0"');
	// known variables and constants must not move: the registry has their addresses / values
	arrVars.forEach(function(objSym_a)
	{
		var objEntry = objReg.byName[objSym_a.name];

		if (objEntry && (objEntry.value !== null) && ((objSym_a.kind === 'data') || (objSym_a.kind === 'bss') || (objSym_a.kind === 'const')))
		{
			arrOut.push(strIndent + 'ASSERT (' + objSym_a.name + ' & #FFFF) == ' + hex4(objEntry.value) + ', "' + objSym_a.name + ' moved: variables and constants keep their place (a new size or value needs a new name)"');
		}
	});
	return { asm: arrOut.join('\n') + '\n', errors: arrErrors, symbols: arrSyms, vars: arrVars, roms: intRoms, cross: arrCross,
		chunks: arrChunks.map(function(objC_a, intI_a) { return { name: objC_a.name, far: objC_a.far, rom: objC_a.rom, idx: intI_a, deps: objC_a.deps.concat(objC_a.uses || []) }; }) };
}

// ROM build: the code that runs from RAM switches the upper ROM off while it reads the
// screen (cpcfw: around gfx_begin / gfx_end, and the screen copies)
function ntcRomHook(strPlatform_a, strSection_a, strLabel_a, strLine_a)
{
	if ((strSection_a !== 'ntc_gfx') || !strLabel_a)
	{
		return strLine_a;
	}
	if ((strLabel_a === 'gfx_begin') || (strLabel_a === 'gfx_end'))
	{
		return strLine_a + '\n\t\t\tcall ' + ((strLabel_a === 'gfx_begin') ? 'ntc_urom_off' : 'ntc_urom_on') + '\t; (ROM: the upper ROM hides the screen)';
	}
	if ((strLabel_a === 'gfx_double') || (strLabel_a === 'gfx_copyrows') || (strLabel_a === 'gfx_line'))
	{
		return strLabel_a + ':\t\t\t\t; (ROM: the upper ROM off around it)\n\t\t\tcall ntc_urom_off\n\t\t\tcall ' + strLabel_a + '_r\n\t\t\tjp ntc_urom_on\n' + strLine_a.replace(new RegExp('^' + strLabel_a + '\\b'), strLabel_a + '_r');
	}
	return strLine_a;
}

// ============================================================
// Library: ROM - the program's side. In place of the library: a jump block of the ROM
// routines the program names ("label: jp <number>", numbers from the registry), the ROM's
// variables and constants as equ (their fixed addresses), and the start code that finds the
// ROM (KL ROM SELECT on each slot, its header, the "NTC" block and platform after its names),
// calls the ROM's patcher with the jump block (each number becomes the ROM's address), and
// gives the ROM the program's own values (ntc_free ...). End comes back through ntc_rj_exit,
// which puts the caller's ROM selection back.
//   arrAsm_a: the program's text (everything but the library); arrErrors_a: errors go here
// Returns the lines that go where the library would be
// ============================================================
function ntcRomJumpBlock(strPlatform_a, arrAsm_a, blnStamp_a, blnRomEnable_a, arrErrors_a)
{
	var strIndent = '\t\t\t';
	var strReg = (typeof NTC_ROM_REG !== 'undefined') ? NTC_ROM_REG[strPlatform_a] : undefined;
	var objReg = null;
	var objDefined = {};
	var objUsed = {};
	var arrCode = [];
	var arrVars = [];
	var arrMissing = [];
	var arrOut = [];

	if (strReg === undefined)
	{
		arrErrors_a.push({ file: '', line: 0, msg: 'Library: ROM - there is no keyword library ROM for ' + strPlatform_a + ' (the CPC platforms have one: cpc, cpcmin, cpcfw)' });
		return [];
	}
	objReg = ntcRomRegistry(strReg);
	var arrCpm = [];		// IF NTC_CPMGFX blocks (CP/M only: 0 on these platforms): true while in the CP/M part
	arrAsm_a.forEach(function(strText_a)
	{
		String(strText_a).split('\n').forEach(function(strLine_a)
		{
			if (/^\s+IF\s+NTC_CPMGFX\b/i.test(strLine_a)) { arrCpm.push(true); return; }
			if ((arrCpm.length > 0) && /^\s+ELSE\b/i.test(strLine_a)) { arrCpm[arrCpm.length - 1] = false; return; }
			if ((arrCpm.length > 0) && /^\s+ENDIF\b/i.test(strLine_a)) { arrCpm.pop(); return; }
			if (arrCpm.indexOf(true) >= 0)
			{
				return;
			}
			var strCode = strLine_a.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''").replace(/;.*$/, '');
			var arrDef = strCode.match(/^([A-Za-z_]\w*)(:|\s+equ\b|\s*=)/i);
			var arrWords = strCode.replace(/^([A-Za-z_]\w*):?/, '').match(/[A-Za-z_]\w*/g) || [];

			if (arrDef)
			{
				objDefined[arrDef[1]] = true;
			}
			arrWords.forEach(function(str_a) { objUsed[str_a] = true; });
		});
	});
	// the start code's own
	['ntc_v_free', 'ntc_v_start', 'ntc_v_stamp', 'ntc_v_romen', 'ntc_v_romold'].forEach(function(str_a) { objUsed[str_a] = true; });
	['ntc_bss', 'ntc_memtab'].forEach(function(str_a) { objDefined[str_a] = true; });		// (written in after this, by holeLayout)
	Object.keys(objUsed).sort().forEach(function(strName_a)
	{
		var objEntry = objReg.byName[strName_a];

		if (objDefined[strName_a])
		{
			return;
		}
		if (objEntry === undefined)
		{
			if (/^(kw|ntc|mem|ovl|gfx|fs|lst)_/.test(strName_a) && !/^ntc_rj_/.test(strName_a))
			{
				arrMissing.push(strName_a);
			}
			return;
		}
		if (objEntry.kind === 'gone')
		{
			arrMissing.push(strName_a);
		}
		else if (objEntry.kind === 'code')
		{
			arrCode.push(objEntry);
		}
		else
		{
			arrVars.push(objEntry);
		}
	});
	if (arrMissing.length > 0)
	{
		arrErrors_a.push({ file: '', line: 0, msg: 'Library: ROM - the ' + strPlatform_a + ' ROM has no ' + arrMissing.join(', ') + ' (build with the library in RAM)' });
	}
	arrCode.sort(function(objA_a, objB_a) { return objA_a.num - objB_a.num; });

	function hex4(int_a)
	{
		return '#' + ('000' + (int_a & 0xFFFF).toString(16).toUpperCase()).substr(-4);
	}
	arrOut.push('; Library: ROM - the keyword library is in the ROM NTC ' + strPlatform_a.toUpperCase() + ' (' + ntcRomFile(strPlatform_a) + '.ROM).');
	arrOut.push('; Its routines: this jump block, the numbers made into addresses by the ROM at the start.');
	arrOut.push('; Its variables and constants: fixed addresses (RAM #8800 - #A5EF is the ROM\'s).');
	arrOut.push('ntc_rj_block:');
	arrCode.forEach(function(objE_a)
	{
		arrOut.push(objE_a.name + ':' + ((objE_a.name.length < 8) ? '\t' : '') + '\tjp ' + objE_a.num);
	});
	arrOut.push('NTC_RJ_N\tequ ' + arrCode.length + '\t\t; entries');
	arrVars.forEach(function(objE_a)
	{
		arrOut.push(objE_a.name + '\tequ ' + hex4(objE_a.value) + '\t\t; ROM ' + objE_a.kind);
	});
	arrOut.push(strIndent + 'ASSERT ntc_free <= #8800, "Library: ROM - the program and its arrays must end below #8800 (the ROM\'s RAM)"');
	arrOut.push('');
	arrOut.push('; the start: find the ROM set in slots 0 - 31 (its main ROM, then the others with the same');
	arrOut.push('; stamp), have the main one patch the jump block. NC = ready; C = not there / too old');
	arrOut.push('; (the message is shown, the caller\'s ROM selection is back)');
	arrOut.push('ntc_rj_find:');
	arrOut.push(strIndent + 'ld c, 0');
	arrOut.push(strIndent + 'call #B90F\t\t; KL ROM SELECT: B / C = the caller\'s state and selection');
	arrOut.push(strIndent + 'ld (ntc_rj_old), bc');
	arrOut.push(strIndent + 'xor a');
	arrOut.push(strIndent + 'ld (ntc_rj_want), a');
	arrOut.push(strIndent + 'call ntc_rj_scan\t\t; the main ROM');
	arrOut.push(strIndent + 'jp c, ntc_rj_nf');
	arrOut.push(strIndent + 'ld (ntc_rj_slots), a');
	arrOut.push(strIndent + 'ld e, (hl)');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld d, (hl)\t\t\t; its patcher');
	arrOut.push(strIndent + 'ld (ntc_rj_call + 1), de');
	arrOut.push(strIndent + 'ld a, 1');
	arrOut.push('ntc_rj_more:\t\t\t\t; the other ROMs of the set');
	arrOut.push(strIndent + 'ld (ntc_rj_want), a');
	arrOut.push(strIndent + 'ld hl, ntc_rj_n');
	arrOut.push(strIndent + 'cp (hl)');
	arrOut.push(strIndent + 'jr nc, ntc_rj_all');
	arrOut.push(strIndent + 'call ntc_rj_scan');
	arrOut.push(strIndent + 'jp c, ntc_rj_part');
	arrOut.push(strIndent + 'ld b, a');
	arrOut.push(strIndent + 'ld a, (ntc_rj_want)');
	arrOut.push(strIndent + 'ld e, a');
	arrOut.push(strIndent + 'ld d, 0');
	arrOut.push(strIndent + 'ld hl, ntc_rj_slots');
	arrOut.push(strIndent + 'add hl, de');
	arrOut.push(strIndent + 'ld (hl), b');
	arrOut.push(strIndent + 'inc a');
	arrOut.push(strIndent + 'jr ntc_rj_more');
	arrOut.push('ntc_rj_all:');
	arrOut.push(strIndent + 'ld a, (ntc_rj_slots)');
	arrOut.push(strIndent + 'ld c, a');
	arrOut.push(strIndent + 'call #B90F\t\t; KL ROM SELECT: the main ROM');
	arrOut.push(strIndent + 'di\t\t\t\t\t; (KL ROM SELECT lets interrupts in)');
	arrOut.push(strIndent + 'ld a, (ntc_rj_slots)\t; its slot');
	arrOut.push(strIndent + 'ld hl, ntc_rj_block');
	arrOut.push(strIndent + 'ld bc, NTC_RJ_N');
	arrOut.push(strIndent + 'ld de, ntc_rj_slots');
	arrOut.push('ntc_rj_call:');
	arrOut.push(strIndent + 'call 0\t\t\t\t; HL = jump block, BC = entries, A = slot, DE = slots; C: DE = a number it hasn\'t got');
	arrOut.push(strIndent + 'jp c, ntc_rj_lacks');
	// the ROM's Memory class takes its tables from ntc_v_free up: with the arrays put after an
	// Option Reserve range over the window, that is the end of the program below it
	arrOut.push(strIndent + 'IF (ntc_bss >= 32768) && (ntc_bssfrom <= 16384)\t; fwdref-ok');
	arrOut.push(strIndent + 'ld hl, ntc_bssfrom\t\t; (the end of the program - or this start code, which tables may go over)');
	arrOut.push(strIndent + 'ELSE');
	arrOut.push(strIndent + 'ld hl, ntc_free');
	arrOut.push(strIndent + 'ENDIF');
	arrOut.push(strIndent + 'ld (ntc_v_free), hl');
	arrOut.push(strIndent + 'ld hl, ntc_start');
	arrOut.push(strIndent + 'ld (ntc_v_start), hl');
	arrOut.push(strIndent + 'ld hl, ' + (blnStamp_a ? 'NTC_STAMP' : '0'));
	arrOut.push(strIndent + 'ld (ntc_v_stamp), hl');
	arrOut.push(strIndent + 'ld a, ' + (blnRomEnable_a ? 1 : 0));
	arrOut.push(strIndent + 'ld (ntc_v_romen), a');
	arrOut.push(strIndent + 'ld a, (ntc_rj_old)');
	arrOut.push(strIndent + 'ld (ntc_v_romold), a');
	arrOut.push(strIndent + 'or a\t\t\t\t; NC: ready');
	arrOut.push(strIndent + 'ret');
	arrOut.push('; ntc_rj_scan - a ROM of the set: ROM ntc_rj_want (0 = the main one, any stamp; the others');
	arrOut.push('; with the main one\'s stamp). NC: A = its slot, HL = past its block\'s count byte (the main');
	arrOut.push('; one: at its patcher), it is selected. C: not there');
	arrOut.push('ntc_rj_scan:');
	arrOut.push(strIndent + 'ld c, 0');
	arrOut.push('ntc_rj_next:');
	arrOut.push(strIndent + 'push bc');
	arrOut.push(strIndent + 'call #B90F\t\t; KL ROM SELECT: ROM C');
	arrOut.push(strIndent + 'pop bc');
	arrOut.push(strIndent + 'ld a, (#C000)');
	arrOut.push(strIndent + 'cp 1\t\t\t\t; a background ROM?');
	arrOut.push(strIndent + 'jr nz, ntc_rj_skip');
	arrOut.push(strIndent + 'ld hl, (#C004)\t\t; its names');
	arrOut.push(strIndent + 'ld a, h');
	arrOut.push(strIndent + 'cp #C0');
	arrOut.push(strIndent + 'jr c, ntc_rj_skip');
	arrOut.push('ntc_rj_name:');
	arrOut.push(strIndent + 'ld a, (hl)');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'jr nz, ntc_rj_name\t\t; to the 0 after the names');
	arrOut.push(strIndent + 'ld de, ntc_rj_sig');
	arrOut.push(strIndent + 'ld b, ntc_rj_sige - ntc_rj_sig');
	arrOut.push('ntc_rj_cmp:');
	arrOut.push(strIndent + 'ld a, (de)');
	arrOut.push(strIndent + 'cp (hl)');
	arrOut.push(strIndent + 'jr nz, ntc_rj_skip');
	arrOut.push(strIndent + 'inc de');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'djnz ntc_rj_cmp');
	arrOut.push(strIndent + 'ld e, (hl)');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld d, (hl)\t\t\t; DE = its set\'s stamp');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld a, (ntc_rj_want)');
	arrOut.push(strIndent + 'cp (hl)\t\t\t\t; its place in the set');
	arrOut.push(strIndent + 'jr nz, ntc_rj_skip');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'jr z, ntc_rj_got');
	arrOut.push(strIndent + 'push hl');
	arrOut.push(strIndent + 'ld hl, (ntc_rj_set)');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'sbc hl, de');
	arrOut.push(strIndent + 'pop hl');
	arrOut.push(strIndent + 'jr nz, ntc_rj_skip\t\t; another build\'s');
	arrOut.push('ntc_rj_got:');
	arrOut.push(strIndent + 'ld (ntc_rj_set), de');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld a, (hl)');
	arrOut.push(strIndent + 'ld (ntc_rj_n), a\t\t; ROMs in the set');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'ld a, c');
	arrOut.push(strIndent + 'or a\t\t\t\t; NC');
	arrOut.push(strIndent + 'ret');
	arrOut.push('ntc_rj_skip:');
	arrOut.push(strIndent + 'inc c');
	arrOut.push(strIndent + 'ld a, c');
	arrOut.push(strIndent + 'cp 32');
	arrOut.push(strIndent + 'jr c, ntc_rj_next');
	arrOut.push(strIndent + 'scf\t\t\t\t\t; C: not there');
	arrOut.push(strIndent + 'ret');
	arrOut.push('ntc_rj_nf:');
	arrOut.push(strIndent + 'ld hl, ntc_rj_tnf');
	arrOut.push(strIndent + 'jr ntc_rj_fail');
	arrOut.push('ntc_rj_part:\t\t\t\t; a ROM of the set is missing: its number (1 = the main one)');
	arrOut.push(strIndent + 'ld a, (ntc_rj_want)');
	arrOut.push(strIndent + 'inc a');
	arrOut.push(strIndent + 'ld e, a');
	arrOut.push(strIndent + 'ld d, 0');
	arrOut.push(strIndent + 'ld (ntc_rj_num), de');
	arrOut.push(strIndent + 'ld hl, ntc_rj_tpt');
	arrOut.push(strIndent + 'jr ntc_rj_fnum');
	arrOut.push('ntc_rj_lacks:');
	arrOut.push(strIndent + 'ld (ntc_rj_num), de');
	arrOut.push(strIndent + 'ld hl, ntc_rj_tlk');
	arrOut.push('ntc_rj_fnum:');
	arrOut.push(strIndent + 'ld a, 1');
	arrOut.push(strIndent + 'ld (ntc_rj_pn), a\t\t; the number after the message');
	arrOut.push('ntc_rj_fail:');
	arrOut.push(strIndent + 'push hl');
	arrOut.push(strIndent + 'ld bc, (ntc_rj_old)');
	arrOut.push(strIndent + 'call #B918\t\t; KL ROM DESELECT: the caller\'s selection again');
	arrOut.push(strIndent + 'pop hl');
	arrOut.push(strIndent + 'call ntc_rj_puts');
	arrOut.push(strIndent + 'ld a, (ntc_rj_pn)');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'jr z, ntc_rj_nl');
	arrOut.push(strIndent + 'ld a, (ntc_rj_num + 1)');
	arrOut.push(strIndent + 'call ntc_rj_hex');
	arrOut.push(strIndent + 'ld a, (ntc_rj_num)');
	arrOut.push(strIndent + 'call ntc_rj_hex');
	arrOut.push('ntc_rj_nl:');
	arrOut.push(strIndent + 'ld hl, ntc_rj_tnl');
	arrOut.push(strIndent + 'call ntc_rj_puts');
	arrOut.push(strIndent + 'ei');
	arrOut.push(strIndent + 'call #BB06\t\t; KM WAIT CHAR: a key first (a RUN" program\'s return resets the machine)');
	arrOut.push(strIndent + 'di');
	arrOut.push(strIndent + 'scf');
	arrOut.push(strIndent + 'ret');
	arrOut.push('ntc_rj_puts:\t\t\t\t; HL = text, 0 ends; DE = its start');
	arrOut.push(strIndent + 'ld d, h');
	arrOut.push(strIndent + 'ld e, l');
	arrOut.push('ntc_rj_pl:');
	arrOut.push(strIndent + 'ld a, (hl)');
	arrOut.push(strIndent + 'or a');
	arrOut.push(strIndent + 'ret z');
	arrOut.push(strIndent + 'call #BB5A\t\t; TXT OUTPUT');
	arrOut.push(strIndent + 'inc hl');
	arrOut.push(strIndent + 'jr ntc_rj_pl');
	arrOut.push('ntc_rj_hex:');
	arrOut.push(strIndent + 'push af');
	arrOut.push(strIndent + 'rrca');
	arrOut.push(strIndent + 'rrca');
	arrOut.push(strIndent + 'rrca');
	arrOut.push(strIndent + 'rrca');
	arrOut.push(strIndent + 'call ntc_rj_dig');
	arrOut.push(strIndent + 'pop af');
	arrOut.push('ntc_rj_dig:');
	arrOut.push(strIndent + 'and 15');
	arrOut.push(strIndent + 'add a, #90');
	arrOut.push(strIndent + 'daa');
	arrOut.push(strIndent + 'adc a, #40');
	arrOut.push(strIndent + 'daa');
	arrOut.push(strIndent + 'jp #BB5A');
	arrOut.push('; End: the caller\'s ROM selection again, then back to the caller');
	arrOut.push('ntc_rj_exit:');
	arrOut.push(strIndent + 'ld bc, (ntc_rj_old)');
	arrOut.push(strIndent + 'call #B918\t\t; KL ROM DESELECT');
	arrOut.push(strIndent + 'ret');
	arrOut.push('ntc_rj_old:\t\tdw 0\t\t\t; the caller\'s ROM selection (C) and state (B)');
	arrOut.push('ntc_rj_num:\t\tdw 0');
	arrOut.push('ntc_rj_pn:\t\tdb 0\t\t\t; 1 = a number goes after the message');
	arrOut.push('ntc_rj_want:\tdb 0\t\t\t; the ROM of the set looked for');
	arrOut.push('ntc_rj_n:\t\tdb 1\t\t\t; ROMs in the set');
	arrOut.push('ntc_rj_set:\t\tdw 0\t\t\t; the set\'s stamp');
	arrOut.push('ntc_rj_slots:\tds ' + NTC_ROM_MAXSET + '\t\t\t; each ROM\'s slot, the main one first');
	arrOut.push('ntc_rj_sig:\t\tdb "NTC", 2, "' + strPlatform_a.toUpperCase() + '", 0\t; the ROMs\' NTC block');
	arrOut.push('ntc_rj_sige:');
	arrOut.push('ntc_rj_tnf:\t\tdb "ROM NTC ' + strPlatform_a.toUpperCase() + ' (' + ntcRomFile(strPlatform_a) + '.ROM) not found", 0');
	arrOut.push('ntc_rj_tlk:\t\tdb "ROM NTC ' + strPlatform_a.toUpperCase() + ' too old: no routine #", 0');
	arrOut.push('ntc_rj_tpt:\t\tdb "ROM ' + ntcRomFile(strPlatform_a) + '<n>.ROM not found: n = #", 0');
	arrOut.push('ntc_rj_tnl:\t\tdb 13, 10, "Press a key", 13, 10, 0');
	// the start code (find, patch, messages) runs once: it goes last in the program, and the
	// arrays (and Memory's tables) start on it - kw_bssinit clears them after it has run, as
	// PRIMAL drops its relocation table. End's ntc_rj_exit and ntc_rj_old stay in front of it
	var intProbe = arrOut.indexOf('; the start: find the ROM set in slots 0 - 31 (its main ROM, then the others with the same');
	var intExit = arrOut.indexOf('; End: the caller\'s ROM selection again, then back to the caller');
	var intOld = arrOut.indexOf('ntc_rj_old:\t\tdw 0\t\t\t; the caller\'s ROM selection (C) and state (B)');
	var arrKeep = arrOut.slice(intExit, intOld + 1);
	var arrProbe = arrOut.slice(intProbe, intExit).concat(arrOut.slice(intOld + 1));
	return arrOut.slice(0, intProbe).concat(arrKeep, ['@@PROBE@@'], arrProbe);
}
