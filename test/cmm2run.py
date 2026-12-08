#!/usr/bin/env python3
# cmm2run.py - run a Colour Maximite 2 program (.app, test/cmm2build.js) on an emulated Cortex-M7,
# for NTC's cmm2 platform
# (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
#
#   python3 cmm2run.py GAME.app [--secs=N] [--keys=text] [--held=codes] [--mods=bits] [--mips=N]
#                      [--anykey] [--until=TEXT] [--pixels] [--trace]
#
# It runs the program's ARM code on the Unicorn CPU emulator (pip install unicorn) with a
# stand-in for the firmware. It loads the file the way the
# firmware's loader does (the header checked, the CRC, the image moved by its relocations, what
# follows it zeroed), and gives it the table of services with these behind it:
#   con_putc, con_puts   what the program prints: this script's output (13 dropped, 10 a new line)
#   con_getc             the next character of --keys (\n = Enter), or none
#   micros, delay_us     a clock that goes by the instructions run (--mips a microsecond, default
#                        100) and by the waits asked for
#   video_wait           the clock on to the next 1/60 s
#   keys_held            the codes of --held=code,code,... (MMBasic's: 122 = z) and --mods=bits
#   poll                 0 (1 - Ctrl-C - with --keys text that has \x03 in it, when it is reached)
#   leave                the program's end
#   gfx_font             an 8 x 12 font; basic_eval: MM.HRES 800, MM.VRES 600 (100 x 50 characters)
#   gfx_target           a page of 800 x 600, a byte a pixel; --pixels prints at the end how many
#                        of its bytes are not 0
#   basic_cmd            CLS and PRINT @(x,y); are shown as {CLS} and {AT x,y}; anything else as {text}
# Any other service is reported and gives -1.
# The image is loaded at $60000000, not at the $D1800000 it is linked for: the emulated CPU has no
# MPU set up to let code run up there, and it makes every run use the relocations.
# It stops when the program ends, when --secs of real time have gone (default 60), or on a fault
# (reported with the registers), or when what it printed has --until=TEXT in it. --anykey presses a key when what was printed ends with
# "Press a key". --trace prints each service called.

import struct
import sys
import time
import zlib

try:
	from unicorn import Uc, UcError, UC_ARCH_ARM, UC_MODE_THUMB, UC_MODE_MCLASS, UC_HOOK_CODE, UC_HOOK_BLOCK, UC_HOOK_MEM_UNMAPPED
	from unicorn.arm_const import *
except ImportError:
	sys.exit('cmm2run.py needs the Unicorn CPU emulator: pip install unicorn')

LOAD = 0x60000000			# where the image goes
AREA = 0x00800000			# the program's 8 MB: image, what is zeroed, heap, stack
TABLE = 0x20000000			# the services' table, the start block, the stubs
STUBS = TABLE + 0x1000
RET = TABLE + 0x2000		# where the entry returns to
NAMES = ['version', 'size', 'con_putc', 'con_puts', 'con_getc', 'micros', 'delay_us', 'datetime', 'file_open', 'file_close',
	'file_read', 'file_write', 'file_seek', 'file_tell', 'file_size', 'file_sync', 'file_remove', 'file_rename', 'dir_make',
	'dir_open', 'dir_read', 'dir_close', 'poll', 'leave', 'cpu_hz', 'alloc', 'release', 'opl_new', 'opl_write', 'opl_generate',
	'opl_free', 'video_mode', 'video_palette', 'video_wait', 'keys_held', 'audio_start', 'audio_stop', 'audio_lock',
	'audio_unlock', 'music_play', 'music_stop', 'music_volume', 'music_pause', 'music_playing', 'music_rate', 'mouse',
	'mouse_set', 'con_screen', 'break_take', 'file_stat', 'video_scaled', 'frame_hook', 'dma2d_copy', 'dma2d_busy',
	'pin_setup', 'pin_read', 'pin_write', 'adc_read', 'pwm_set', 'pwm_stop', 'i2c_open', 'i2c_close', 'i2c_xfer', 'spi_open',
	'spi_close', 'spi_xfer', 'com_open', 'com_close', 'com_write', 'com_read', 'com_avail', 'io_error', 'keys_raw', 'gfx_cls',
	'gfx_pixel', 'gfx_line', 'gfx_box', 'gfx_rbox', 'gfx_circle', 'gfx_triangle', 'gfx_text', 'gfx_font', 'gfx_colour',
	'gfx_read', 'gfx_write', 'gfx_save', 'dir_change', 'dir_current', 'mem_copy', 'mem_fill', 'mem_move', 'libm', 'basic_cmd',
	'gfx_target', 'font_size', 'font_define', 'basic_eval', 'sound_state', 'basic_prep', 'basic_exec', 'image_resize',
	'gamepad', 'com_connected', 'gamepad_axes', 'dma2d_copy_nc', 'file_truncate']
API = 19


def main():
	app = None
	secs = 60.0
	keys = b''
	mips = 100
	trace = False
	anykey = False
	held = []
	mods = 0
	until = None
	pixels = False
	for a in sys.argv[1:]:
		if a.startswith('--secs='):
			secs = float(a[7:])
		elif a.startswith('--keys='):
			keys = a[7:].encode('latin1').decode('unicode_escape').encode('latin1').replace(b'\n', b'\r')
		elif a.startswith('--mips='):
			mips = max(1, int(a[7:]))
		elif a.startswith('--held='):
			held = [int(x) for x in a[7:].split(',') if x][:6]
		elif a.startswith('--mods='):
			mods = int(a[7:])
		elif a.startswith('--until='):
			until = a[8:]
		elif a == '--pixels':
			pixels = True
		elif a == '--anykey':
			anykey = True
		elif a == '--trace':
			trace = True
		else:
			app = a
	if app is None:
		sys.exit('cmm2run.py GAME.app [--secs=N] [--keys=text] [--mips=N] [--anykey] [--trace]')
	d = open(app, 'rb').read()
	if len(d) < 64 or d[:8] != b'CMM2IMG\0':
		sys.exit('%s: not a Colour Maximite 2 program' % app)
	hv, api, kind, flags, _r, base, size, bss, entry, stack, heap, nrel, crc, name = struct.unpack_from('<HHBBHIIIIIIII16s', d, 8)
	image = bytearray(d[64:64 + size])
	rel = d[64 + size:64 + size + nrel * 4]
	if hv != 1 or kind != 1 or len(image) != size or len(rel) != nrel * 4:
		sys.exit('%s: the header and the file do not agree' % app)
	if zlib.crc32(bytes(image) + rel) & 0xFFFFFFFF != crc:
		sys.exit('%s: the CRC is wrong' % app)
	if api > API:
		sys.exit('%s: it needs services version %d' % (app, api))
	if base & 0xFFFF or not (entry & 1):
		sys.exit('%s: the base or the entry is wrong' % app)
	delta = (LOAD - base) & 0xFFFFFFFF
	for i in range(nrel):
		r, = struct.unpack_from('<I', rel, i * 4)
		if r >> 28 != 0 or (r & 0x0FFFFFFF) + 4 > size:
			sys.exit('%s: a relocation the loader would refuse' % app)
		w, = struct.unpack_from('<I', image, r)
		struct.pack_into('<I', image, r, (w + delta) & 0xFFFFFFFF)

	uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
	uc.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M7)
	uc.mem_map(LOAD, AREA)
	uc.mem_write(LOAD, bytes(image))
	uc.mem_map(TABLE, 0x10000)
	# the table: each service a stub (bx lr) of its own, hooked
	tab = struct.pack('<II', API, len(NAMES) * 4)
	for i in range(2, len(NAMES)):
		tab += struct.pack('<I', (STUBS + i * 4) | 1)
		uc.mem_write(STUBS + i * 4, b'\x70\x47\x70\x47')
	uc.mem_write(TABLE, tab)
	heap_at = (LOAD + size + bss + 7) & ~7
	block = TABLE + 0x800
	uc.mem_write(block, struct.pack('<IIIIIIII', TABLE, 0, 0, heap_at, LOAD + AREA - 0x10000 - heap_at, LOAD, 0, 0))
	uc.mem_write(RET, b'\x70\x47')
	PAGE = 0x24000000			# the page gfx_target gives
	uc.mem_map(PAGE, 0x80000)

	st = {'out': [], 'keys': list(keys), 'us': 0, 'ins': 0, 'done': None, 'fault': None}

	def now():
		return st['us'] + st['ins'] // mips

	def cstr(a):
		b = bytearray()
		while len(b) < 4096:
			c = uc.mem_read(a + len(b), 1)[0]
			if c == 0:
				break
			b.append(c)
		return b.decode('latin1')

	def put(c):
		c &= 0xFF
		if c == 13:
			return
		st['out'].append('\n' if c == 10 else ('\b' if c == 8 else (chr(c) if 32 <= c < 127 else '{%02X}' % c)))

	def service(uc_a, addr, sz, user):
		if addr == RET:
			st['done'] = uc.reg_read(UC_ARM_REG_R0)
			uc.emu_stop()
			return
		i = (addr - STUBS) // 4
		if not (2 <= i < len(NAMES)) or addr != STUBS + i * 4:
			return
		n = NAMES[i]
		r0, r1, r2, r3 = (uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3))
		res = 0
		if trace:
			sys.stderr.write('  %s(%X, %X, %X, %X)\n' % (n, r0, r1, r2, r3))
		if n == 'con_putc':
			put(r0)
			if until is not None and until in ''.join(st['out'][-200:]):
				st['done'] = 0
				uc.emu_stop()
		elif n == 'con_puts':
			for c in cstr(r0):
				put(ord(c))
		elif n == 'con_getc':
			res = -1
			if st['keys'] and st['keys'][0] != 3:
				res = st['keys'].pop(0)
			elif anykey and not st['keys'] and ''.join(st['out'][-12:]).rstrip('\n').endswith('Press a key'):
				res = 32
		elif n == 'poll':
			if st['keys'] and st['keys'][0] == 3:
				st['keys'].pop(0)
				res = 1
		elif n == 'micros':
			t = now()
			uc.reg_write(UC_ARM_REG_R1, (t >> 32) & 0xFFFFFFFF)
			res = t & 0xFFFFFFFF
		elif n == 'delay_us':
			st['us'] += r0
		elif n == 'video_wait':
			st['us'] += 16667 - now() % 16667
		elif n == 'leave':
			st['done'] = r0
			uc.emu_stop()
		elif n == 'keys_held':
			uc.mem_write(r0, struct.pack('<7I', *((held + [0] * 6)[:6] + [mods])))
			res = len(held)
		elif n == 'gfx_target':
			uc.mem_write(r0, struct.pack('<5I', PAGE, 800, 600, 800, 8))
		elif n == 'cpu_hz':
			res = 480000000
		elif n == 'gfx_font':
			if r2:
				uc.mem_write(r2, struct.pack('<I', 8))
			if r3:
				uc.mem_write(r3, struct.pack('<I', 12))
		elif n == 'basic_eval':
			e = cstr(r0).strip().upper()
			v = {'MM.HRES': '800', 'MM.VRES': '600'}.get(e)
			if v is None:
				res = -4
			else:
				uc.mem_write(r1, v.encode() + b'\0')
		elif n == 'basic_cmd':
			t = cstr(r0).strip()
			if t.upper() == 'CLS':
				st['out'].append('{CLS}')
			elif t.upper().startswith('PRINT @(') and t.endswith(');'):
				st['out'].append('{AT %s}' % t[8:-2])
			else:
				st['out'].append('{%s}' % t)
		else:
			sys.stderr.write('cmm2run: the service %s is not here (-1)\n' % n)
			res = -1
		uc.reg_write(UC_ARM_REG_R0, res & 0xFFFFFFFF)

	def block_hook(uc_a, addr, sz, user):
		st['ins'] += max(1, sz // 3)

	def fault(uc_a, access, addr, sz, value, user):
		st['fault'] = 'memory at %08X' % addr
		return False

	uc.hook_add(UC_HOOK_CODE, service, begin=TABLE, end=TABLE + 0x10000)
	uc.hook_add(UC_HOOK_BLOCK, block_hook, begin=LOAD, end=LOAD + AREA)
	uc.hook_add(UC_HOOK_MEM_UNMAPPED, fault)
	uc.reg_write(UC_ARM_REG_SP, LOAD + AREA)
	uc.reg_write(UC_ARM_REG_LR, RET | 1)
	uc.reg_write(UC_ARM_REG_R0, block)
	pc = (LOAD + entry) | 1
	end = time.time() + secs
	err = None
	while st['done'] is None and err is None:
		left = end - time.time()
		if left <= 0:
			break
		try:
			uc.emu_start(pc, 0xFFFFFFFE, timeout=int(min(left, 2.0) * 1000000) + 1)
		except UcError as e:
			err = str(e)
		pc = uc.reg_read(UC_ARM_REG_PC) | 1
	sys.stdout.write(''.join(st['out']))
	if not ''.join(st['out']).endswith('\n'):
		sys.stdout.write('\n')
	if err is not None or st['fault'] is not None:
		regs = ' '.join('r%d=%08X' % (i, uc.reg_read(UC_ARM_REG_R0 + i)) for i in range(13))
		print('FAULT %s at pc=%08X (image +%X) sp=%08X lr=%08X\n%s' % (st['fault'] or err, uc.reg_read(UC_ARM_REG_PC),
			(uc.reg_read(UC_ARM_REG_PC) - LOAD) & 0xFFFFFFFF, uc.reg_read(UC_ARM_REG_SP), uc.reg_read(UC_ARM_REG_LR), regs))
		sys.exit(2)
	if st['done'] is None:
		print('TIMEOUT after %g s' % secs)
		sys.exit(3)
	if pixels:
		print('[pixels: %d]' % sum(1 for b in uc.mem_read(PAGE, 800 * 600) if b))
	print('[ended: %d]' % st['done'])


main()
