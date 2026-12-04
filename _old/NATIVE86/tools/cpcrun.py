# tools/cpcrun.py - runs a disc on a CPC 6128 (or a 6128 Plus) in the Caprice32 libretro core (built
# from github.com/libretro/libretro-cap32), with sideways ROMs in the slots it is given: it boots,
# runs the disc's program (the core's autorun), takes screenshots and the sound. (CPC SPEECH's
# copy of the CPC Plus DMA player's tools/plusrun.py, with --model, --rom and --text added.)
# (c) 2026 Cyborg Unicorn Pty Ltd
#   python3 tools/cpcrun.py disc.dsk [--model=6128|6128+] [--rom=slot:file,...] [--frames=N]
#       [--shots=f,f] [--out=prefix] [--wav=file] [--ram=576] [--dump=f,f] [--key=f:code,...]
#       [--text] [--core=path/cap32_libretro.so]
#   --rom: sideways ROMs (16K files) put in those slots (the core has no ROM settings: they are
#     put into its ROM map, found with nm, and the CPC is reset so the firmware sees them)
#   --cart=page:file: a 6128 Plus's cartridge pages from that one on, from the file (16K a page),
#     written over the core's cartridge (pbCartridgePages, found with nm)
#   --poke=offset:file,...: files written into the CPC's RAM before it starts (offset in the
#     core's RAM: 0-&FFFF the main 64K, &10000 + &4000 x n expansion page n, n 0-31)
#   --text: the screen's text at the end (the mode 1 screen read back through the firmware font)
#   --dump: all the RAM saved at those frames (prefix_NNNNN.ram)
#   --key: a key held for 4 frames from that frame (libretro key codes: 13 Return)
import os, sys, struct, zlib, ctypes as C

class retro_game_info(C.Structure):
    _fields_ = [('path', C.c_char_p), ('data', C.c_void_p), ('size', C.c_size_t), ('meta', C.c_char_p)]
class retro_variable(C.Structure):
    _fields_ = [('key', C.c_char_p), ('value', C.c_char_p)]
ENVCB = C.CFUNCTYPE(C.c_bool, C.c_uint, C.c_void_p)
VIDEOCB = C.CFUNCTYPE(None, C.c_void_p, C.c_uint, C.c_uint, C.c_size_t)
AUDIOCB = C.CFUNCTYPE(None, C.c_int16, C.c_int16)
AUDIOBATCHCB = C.CFUNCTYPE(C.c_size_t, C.c_void_p, C.c_size_t)
POLLCB = C.CFUNCTYPE(None)
INPUTCB = C.CFUNCTYPE(C.c_int16, C.c_uint, C.c_uint, C.c_uint, C.c_uint)
KBCB = C.CFUNCTYPE(None, C.c_bool, C.c_uint, C.c_uint32, C.c_uint16)
LOGCB = C.CFUNCTYPE(None, C.c_int, C.c_char_p, C.c_void_p, C.c_void_p, C.c_void_p, C.c_void_p)

class Plus:
    def __init__(self, disc, core, opts):
        self.opts = dict((k.encode(), C.create_string_buffer(v.encode())) for k, v in opts.items())
        self.lib = C.CDLL(core)
        self.fmt = 0; self.frame = None; self.w = self.h = self.pitch = 0
        self.pcm = bytearray()
        d = os.path.dirname(os.path.abspath(disc))
        self.dirbuf = C.create_string_buffer(d.encode())
        self.sysbuf = C.create_string_buffer(os.path.dirname(os.path.abspath(core)).encode())
        self._log = LOGCB(lambda *a: None)
        self._cbs = [ENVCB(self.env), VIDEOCB(self.video), AUDIOCB(self.sample), AUDIOBATCHCB(self.batch), POLLCB(lambda: None), INPUTCB(self.inp)]
        self.keys = set(); self.kb = None; self.down = set()
        self.lib.retro_set_environment(self._cbs[0])
        self.lib.retro_set_video_refresh(self._cbs[1])
        self.lib.retro_set_audio_sample(self._cbs[2])
        self.lib.retro_set_audio_sample_batch(self._cbs[3])
        self.lib.retro_set_input_poll(self._cbs[4])
        self.lib.retro_set_input_state(self._cbs[5])
        self.lib.retro_init()
        self._path = os.path.abspath(disc).encode()
        if not self.lib.retro_load_game(C.byref(retro_game_info(self._path, None, 0, None))):
            raise RuntimeError('the core did not load ' + disc)
        self.lib.retro_get_memory_data.restype = C.c_void_p
        self.lib.retro_get_memory_size.restype = C.c_size_t
    def env(self, cmd, data):
        cmd &= 0xffff
        if cmd in (9, 31):      # GET_SYSTEM_DIRECTORY, GET_SAVE_DIRECTORY
            C.cast(data, C.POINTER(C.c_void_p))[0] = C.addressof(self.sysbuf if cmd == 9 else self.dirbuf); return True
        if cmd == 12: self.kb = KBCB(C.cast(data, C.POINTER(C.c_void_p))[0]); return True   # SET_KEYBOARD_CALLBACK
        if cmd == 10: self.fmt = C.cast(data, C.POINTER(C.c_int))[0]; return True
        if cmd == 3: C.cast(data, C.POINTER(C.c_bool))[0] = True; return True
        if cmd == 27: C.cast(data, C.POINTER(C.c_void_p))[0] = C.cast(self._log, C.c_void_p).value; return True
        if cmd == 15:
            v = C.cast(data, C.POINTER(retro_variable))
            if v[0].key in self.opts: v[0].value = C.cast(self.opts[v[0].key], C.c_char_p); return True
            v[0].value = None; return False
        return False
    def inp(self, port, dev, idx, key):
        return 1 if dev == 3 and key in self.keys else 0     # RETRO_DEVICE_KEYBOARD: the keys held
    def video(self, data, w, h, pitch):
        if data: self.w, self.h, self.pitch = w, h, pitch; self.frame = C.string_at(data, pitch * h)
    def sample(self, l, r): self.pcm += struct.pack('<hh', l, r)
    def batch(self, data, n): self.pcm += C.string_at(data, n * 4); return n
    def run(self, n=1):
        for _ in range(n): self.lib.retro_run()
    def ram(self, addr, n):
        p = self.lib.retro_get_memory_data(2)
        return C.string_at(p + addr, n) if p else b''
    def png(self, path):
        w, h = self.w, self.h; rows = []
        for y in range(h):
            line = bytearray([0]); off = y * self.pitch
            for x in range(w):
                if self.fmt == 1:
                    v = struct.unpack_from('<I', self.frame, off + x * 4)[0]; line += bytes([(v >> 16) & 255, (v >> 8) & 255, v & 255])
                else:
                    v = struct.unpack_from('<H', self.frame, off + x * 2)[0]; line += bytes([(v >> 11) << 3, ((v >> 5) & 63) << 2, (v & 31) << 3])
            rows.append(bytes(line))
        def chunk(t, d): c = struct.pack('>I', len(d)) + t + d; return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 6)) + chunk(b'IEND', b''))

# the mode 1 screen's text: each character cell matched against the firmware's font (in the
# lower ROM, read from the core's memory map is not possible: the font is taken from the screen's
# own first frame instead - so this reads the screen by comparing its cells with each other's
# bytes against the font the ROM has at &3800, got through retro_get_memory_data(1) if offered)
def screen_text(m):
    ram = m.ram(0xC000, 0x4000)
    lib = m.lib
    font = None
    try:
        lib.retro_get_memory_data.restype = C.c_void_p
    except Exception:
        pass
    rows = []
    for y in range(25):
        line = ''
        for x in range(40):
            cell = []
            for r in range(8):
                a = 0x800 * r + 80 * y + 2 * x
                b0, b1 = ram[a], ram[a + 1]
                # mode 1: a pixel is on if either bit plane has it (pen 1 or more)
                v = 0
                for i in range(4):
                    v = (v << 1) | (((b0 >> (7 - i)) | (b0 >> (3 - i))) & 1)
                for i in range(4):
                    v = (v << 1) | (((b1 >> (7 - i)) | (b1 >> (3 - i))) & 1)
                cell.append(v)
            line += FONT.get(tuple(cell), '?' if any(cell) else ' ')
        rows.append(line.rstrip())
    return '\n'.join(rows)
FONT = {}
def load_font(core):
    # the 6128 ROMs the core was built with (cap32/rom/6128.h): the font at &3800 of the lower ROM
    import re
    h = os.path.join(os.path.dirname(os.path.abspath(core)), 'cap32', 'rom', '6128.h')
    if not os.path.exists(h): return
    data = bytes(int(x, 16) for x in re.findall(r'0x([0-9a-fA-F]{2})', open(h).read()))
    for c in range(32, 127):
        FONT[tuple(data[0x3800 + c * 8:0x3800 + c * 8 + 8])] = chr(c)

def main():
    out = os.fdopen(os.dup(1), 'w')
    null = os.open(os.devnull, os.O_WRONLY); os.dup2(null, 1)
    here = os.path.dirname(os.path.abspath(__file__))
    disc, frames, shots, prefix, wav, ram, lst, every, watch, dumps, keys = None, 2000, [], 'shot', None, '576', None, 0, [], [], []
    model, roms, text, carts, pokes = '6128', [], False, [], []
    core = os.environ.get('CAP32CORE', '/home/claude/tools/libretro-cap32/cap32_libretro.so')
    for a in sys.argv[1:]:
        k, _, v = a.partition('=')
        if k == '--frames': frames = int(v)
        elif k == '--shots': shots = [int(x) for x in v.split(',') if x]
        elif k == '--out': prefix = v
        elif k == '--wav': wav = v
        elif k == '--ram': ram = v
        elif k == '--list': lst = v
        elif k == '--every': every = int(v)
        elif k == '--core': core = v
        elif k == '--watch': watch = v.split(',')
        elif k == '--key': keys = [tuple(int(y) for y in x.split(':')) for x in v.split(',') if x]
        elif k == '--dump': dumps = [int(x) for x in v.split(',') if x]
        elif k == '--model': model = v
        elif k == '--rom': roms += [(int(x.split(':')[0]), x.split(':', 1)[1]) for x in v.split(',') if x]
        elif k == '--text': text = True
        elif k == '--poke': pokes += [(int(x.split(':')[0], 0), x.split(':', 1)[1]) for x in v.split(',') if x]
        elif k == '--cart': carts += [(int(x.split(':')[0]), x.split(':', 1)[1]) for x in v.split(',') if x]
        else: disc = a
    syms = {}
    if lst:
        for line in open(lst):
            p = line.split()
            if len(p) >= 3 and p[1] == 'EQU': syms[p[0].rstrip(':').lower()] = int(p[2], 16)
    m = Plus(disc, core, {'cap32_model': model, 'cap32_ram': ram, 'cap32_autorun': 'enabled', 'cap32_lang_layout': 'english',
                          'cap32_statusbar': 'disabled', 'cap32_floppy_sound': 'disabled', 'cap32_scr_crop': 'disabled', 'cap32_gfx_colors': '24bit', 'cap32_scr_tube': 'color', 'cap32_scr_intensity': '8'})
    if carts:
        import subprocess
        nsyms = dict((l.split()[2], int(l.split()[0], 16)) for l in subprocess.check_output(['nm', core]).decode().splitlines() if len(l.split()) == 3)
        base = C.cast(m.lib.retro_run, C.c_void_p).value - nsyms['retro_run']
        for page, f in carts:
            data = open(f, 'rb').read()
            for k in range(0, len(data), 16384):
                p = C.c_void_p.from_address(base + nsyms['pbCartridgePages'] + 8 * (page + k // 16384)).value
                if not p: raise RuntimeError('no cartridge page %d' % (page + k // 16384))
                C.memmove(p, data[k:k + 16384].ljust(16384, b'\0'), 16384)
        m.lib.retro_reset()
    if roms:
        # the core's ROM map (uint8_t *memmap_ROM[256]): where nm says it is, from retro_run's place
        import subprocess
        syms = dict((l.split()[2], int(l.split()[0], 16)) for l in subprocess.check_output(['nm', core]).decode().splitlines() if len(l.split()) == 3)
        base = C.cast(m.lib.retro_run, C.c_void_p).value - syms['retro_run']
        m.rombufs = []
        for slot, f in roms:
            data = open(f, 'rb').read()[:16384].ljust(16384, b'\xff')
            b = C.create_string_buffer(data, 16384)
            m.rombufs.append(b)
            C.c_void_p.from_address(base + syms['memmap_ROM'] + 8 * slot).value = C.addressof(b)
        m.lib.retro_reset()
    if pokes:
        p = m.lib.retro_get_memory_data(2)
        size = m.lib.retro_get_memory_size(2)
        for off, f in pokes:
            data = open(f, 'rb').read()
            if off + len(data) > size: raise RuntimeError('--poke past the RAM (%d bytes)' % size)
            C.memmove(p + off, data, len(data))
    for f in range(1, frames + 1):
        m.keys = set(c for (kf, c) in keys if kf <= f < kf + 4)
        if m.kb:                                    # the core's keyboard callback: downs and ups
            for c in m.keys - m.down: m.kb(True, c, 0, 0)
            for c in m.down - m.keys: m.kb(False, c, 0, 0)
            m.down = set(m.keys)
        m.run(1)
        if f in shots: m.png('%s_%05d.png' % (prefix, f))
        if f in dumps: open('%s_%05d.ram' % (prefix, f), 'wb').write(m.ram(0, int(ram) * 1024))
        if every and f % every == 0 and 'plus_frames' in syms:
            a = syms['plus_frames']
            out.write('frame %5d: the player has played %d frames\n' % (f, struct.unpack('<H', m.ram(a, 2))[0])); out.flush()
        if every and f % every == 0 and watch:     # --watch=sym,sym: words in main RAM
            out.write('frame %5d: %s\n' % (f, ', '.join('%s %d' % (w, struct.unpack('<H', m.ram(syms[w], 2))[0]) for w in watch if w in syms))); out.flush()
    if text:
        load_font(core)
        out.write(screen_text(m) + '\n')
    if wav:
        n = len(m.pcm) // 4
        h = b'RIFF' + struct.pack('<I', 36 + n * 4) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 2, 44100, 44100 * 4, 4, 16) + b'data' + struct.pack('<I', n * 4)
        open(wav, 'wb').write(h + bytes(m.pcm))
        out.write('%s: %.1f seconds of sound\n' % (wav, n / 44100.0))
main()
