# The Zeal 8-bit OS platform (`zealos`)

© 2026 Cyborg Unicorn Pty Ltd - MIT License

**Status (2026-12-08): first stage.** A Z80 program that Zeal 8-bit OS loads from one of its
disks and runs: typed by name at the OS's prompt, back at the prompt when it ends. In it: the
console and files through the OS's calls, the command line, the PS/2 keyboard and the frame
interrupt, the `Memory` class's pages (16K pages of RAM asked of the OS), lines on the video
board's 320 x 200 bitmap. Not in it yet: `Option Page` classes, tiles and sprites, sound
(section 10).

This is the Zeal target for programs and games: a Zeal 8-bit Computer runs Zeal 8-bit OS, and
its owner loads programs from the card or the romdisk. (`zeal`, the other Zeal platform, makes
a ROM image that starts in place of the OS: `zeal.md`.)

The machine: a Z80 at 10 MHz, 512K of RAM, the Zeal Video Board, a PS/2 keyboard. NTC's tests
run Zeal 8-bit OS in the Zeal Native Emulator; the OS itself is built from its source with
sjasmplus by `tools/zealos/zosbuild.js` (section 9).

## 1. What a program is

- One file, `GAME.BIN`: `sjasmplus --raw=GAME.BIN game.asm`, or `test/zealbuild.js
  --platform=zealos` for the compile and that in one go.
- Copy it to a disk the OS has (the TF card, a CompactFlash card, the romdisk; in the emulator
  the host's folder is drive `H:`) and type its name at the prompt: `H:/GAME.BIN`. What is
  typed after the name is `System.CommandLine()` (120 characters at most).
- `End` goes back to the OS's prompt.

## 2. Memory

The OS loads a program at `#4000` and gives it `#4000`-`#FFFF` (48K); `#0000`-`#3FFF` is the
OS's kernel.

An NTC program runs from `#8000`:

| | |
|---|---|
| `#0000`-`#3FFF` | the OS's kernel (ROM) |
| `#4000`-`#7FFF` | the window: the `Memory` class's pages, the video board's memory (`Graphics`) |
| `#8000`-`#FDFF` | the program, its variables and arrays |
| `#FE00`-`#FFFF` | the stack |

The file's first 32 bytes (the platform's own) move the program up from `#4000`, where the OS
put it, to `#8000`, then start it. That leaves `#4000`-`#7FFF` free to be the window, as it is
on the CPC and on the bare Zeal.

So a program and its variables are 32,256 bytes at most. Its data can be far more: section 3.

## 3. More memory: `Option Memory Heap Pages`

```
Option Memory Heap Pages
```

At its start the program asks the OS for 16K pages of RAM (the OS's `palloc` call) until it has
no more to give, four at a time: 24 pages (384K) on a 512K machine with nothing else loaded.
With the program's own `#4000`-`#7FFF` that is 25 pages for `Memory.AllocPage`, `SelectPage`,
the heap (`Memory.Alloc`) and the `List` class. `Memory.Pages()` says how many there are.

A page goes into the window by a write to the MMU's port (`#F1`) - not by the OS's `map` call,
which does the same write far slower.

At the end the pages go back to the OS (`pfree`).

## 4. The console

`Print`, `Input`, `Cls`, `Locate` and the rest go to the OS's standard output: its video
driver's text screen, 80 x 40, which wraps and scrolls by itself.

- `Cls` and `Mode` clear it (there is the one text mode).
- `StdIO.Colour pen, paper`: the driver's 16 colours.
- A program starts under the command that ran it, as any OS program does: it does not clear
  the screen unless it says `Cls`.

### Graphics

`Graphics.Line`, `Plot`, `Pen`: the video board's 320 x 200 bitmap, 256 colours. The board
shows text or the bitmap, not both: the first thing drawn switches to the bitmap, `Mode` puts
the text back, and so does the program's end.

## 5. Keys

While the program runs the keyboard is the program's own, not the OS's (section 6 says why):
its interrupt reads each scan code from the keyboard's register.

- `Inkey`, `Inkey$`, `Input`: the characters typed (a US keyboard: Shift, Caps Lock, Control
  + a letter = 1-26; the cursor keys are 240-243 as on the CPC; 15 typed ahead).
- `Keys.Down(k)`: a key held, by its scan code - the same numbers and constants as `zeal`.
- `Keys.Joystick(0)`: the cursor keys and Space.
- The Enter that ran the program is not typed into it.
- The keyboard sends each scan code once, the next 3.9 thousandths of a second later, and a
  code not taken by then is lost. A waiting one is taken at every branch (a loop, an `If`, a
  call) in Turbo as well as in normal mode. A long assembler routine of your own should let
  interrupts in (on the real stack) as it goes.

## 6. Interrupts and time

An NTC program has interrupts off except at its safe points (normal mode: every branch and
every 32 keywords; Turbo: the keyboard, `Frame` and `Ticks` calls).

The OS's own keyboard handler does not work under that. It takes a key only if it runs while
the keyboard's pulse is still on the PIO's pin - within 20 millionths of a second. And the OS
counts no frames.

So while the program runs, the interrupts are its own, exactly as on the bare machine:

- its own interrupt table (the Z80's `I` register; the OS uses mode 2);
- the PIO watching the keyboard's pin and the video board's frame pin;
- the handler reads the scan code (it stays in the keyboard's register until the next one) and
  counts the frames.

At the end the OS's table, the PIO's setting and the video board's interrupt setting are put
back, and the OS's prompt takes keys again.

- `Frame` waits for the next frame; `Ticks` counts them (60 a second).
- `Interrupt MySub` and `Option Class Interrupt` work (the frame's interrupt).
- The keyboard sends a scan code once, and the next 3.9 ms later. A program that keeps
  interrupts off for longer than that loses one: in Turbo mode, call `Inkey`, `Keys.Down` or
  `Frame` often.

## 7. Files

The `FileSystem` class, through the OS's calls. Names are the OS's paths: `NAME.EXT` in the
current folder, `B:/GAMES/NAME.EXT` with a disk's letter and folders.

- Whole files: `Load`, `Save`, `Exists`, `Size`, `Delete`.
- Open files: `Open` (ForRead, ForWrite, ForUpdate), `Read`, `Write`, `ReadByte`, `WriteByte`,
  `ReadLine`, `WriteLine` (lines end with LF), `Seek`, `Eof`, `Close`. A handle is the OS's own
  number; 14 can be open.
- `Volumes()` lists the disks there are (`A,H`), `SelectVolume` makes one's top folder the
  current one, `DirEntry(n)` is the current folder's n-th name.
- `Rename` answers NotSupported: the OS has no call for it.
- Files have exact lengths. A block may cross a 16K page's edge (the OS's own calls can't: the
  class splits it).

## 8. Building and testing

```
node test/zealbuild.js --platform=zealos Main.bas [More.cls ...] --out=GAME.BIN
node test/zealosrun.js Main.bas ['typed'] [--args=TEXT] [--t=N] [--wait=N] [--ppm=FILE]
bash test/zealosregress.sh
```

`zealosrun.js` builds the program, puts it on the emulator's host drive, boots the OS, types
`h:/t.bin` at its prompt, then the test's own keys, and reads the screen's text back off the
emulator's picture. It needs:

- `NTC_ZEAL`: the Zeal Native Emulator's folder, its headless build made (`zeal.md`, section 8);
- `NTC_ZEALOS`: the OS's ROM image (section 9).

`zealosregress.sh` runs 31 checks: the language's self tests as OS programs, typed text and
held keys, the Interrupt hook and interrupt classes, a 26K program, the classes, files, the
command line, the pages, and that the OS's prompt takes keys after a program has ended.
`gfxregress.sh` has the Graphics class's picture, dot for dot.

## 9. Zeal 8-bit OS, built with sjasmplus

Zeal 8-bit OS's source is written for z88dk's assembler and linker. `tools/zealos/` builds it
with sjasmplus instead, from the source as it is:

```
node tools/zealos/zosbuild.js --src=Zeal-8-bit-OS [--config=configs/zeal8bit/emu.conf] [--out=DIR] [--add=FILE,...]
```

- `--src`: a copy of github.com/Zeal8bit/Zeal-8-bit-OS (Apache-2.0).
- `--config`: one of the OS's own configurations. The default is the emulator's (the host's
  folder as drive `H:`).
- In `--out` afterwards: `os.bin` (the kernel), `init.bin` (the OS's shell), `disk.img` (the
  romdisk: the shell and the `--add` files) and `zos.rom`, the 256K ROM image the machine or
  the emulator boots.
- `--add=GAME.BIN` puts a program on the romdisk (drive `A:`).

`zos2sj.js` is the converter under it: z88dk's source in, one sjasmplus file out. It does the
linker's work as well (the sections in the linker script's order, each module's own labels,
the library's modules a program names). Its header lists what it changes.

## 10. The program in place, and code in pages

### `Option Org &H4020`: 48K

```
Option Org &H4020
```

The program runs where the OS loads it, from `#4020` to `#FDFF` (48K with its variables), and is
not moved up to `#8000`. `#4000`-`#7FFF` is then part of the program and no window: use it for a
program that wants the room and no `Memory` pages or `Graphics` - or with paged classes, below.

### `Option Page`: classes in pages

```
Option Page LEVELS = Level1, Level2
```

A page is a file beside the program (`GAME.001`, `GAME.002` ... in the order of the `Option
Page` lines), read into a page of RAM asked of the OS the first time one of its classes is
called, and switched into the window (`#4000`-`#7FFF`) for each call. `test/zealbuild.js` writes
the page files; `GAME.BIN` ends where the program does.

- The page files are looked for in the OS's current folder: `cd` to the program's folder
  before running it.
- With `Option Org &H4020` the program's own `#4020`-`#7FFF` is under the window too. Say what
  must stay in sight while a page is in:

  ```
  Option Org &H4020
  Option Memory Paged 1, &H4000, &H4000
  Option Memory Safe &H8000, &H7E00
  ```

  The compiler puts the library, and the classes named `Option Class Safe`, in the safe range,
  and the main program's own code under the window.
- `Private Paged` variables and arrays live in their class's page.

## 11. The video board: `Vdp`

The Zeal 8-bit Video Board's tiles, sprites, colours and copper, with the same shape as the
other consoles' `Vdp` classes.

| | |
|---|---|
| `Vdp.Mode m` | `Text640`, `Text320`, `Bitmap256`, `Bitmap320`, `Tiles640`, `Tiles320` (256 colours, two layers), `Tiles640x16`, `Tiles320x16` (16 colours a tile, one layer) |
| `Vdp.Display n` | the picture on (1) or off (0) |
| `Vdp.Rgb(r, g, b)`, `Vdp.Color i, value`, `Vdp.Colors addr, first, count` | the 256 colours (5 bits red, 6 green, 5 blue) |
| `Vdp.Tiles addr, first, count`, `Vdp.Tiles4`, `Vdp.TileBytes` | tiles from memory: 16 x 16, a byte a dot (256 of them) or 4 bits a dot (512) |
| `Vdp.LoadTiles(name, first)`, `Vdp.LoadTiles4` | tiles from a file |
| `Vdp.Font first, ink, paper`, `Vdp.Font4`, `Vdp.Text layer, x, y, s, first` | the board's letters made into tiles, and words written with them |
| `Vdp.Cell layer, x, y, value`, `Vdp.Tile x, y, tile, flags`, `Vdp.Fill layer, x, y, w, h, value` | the layers' cells (80 x 40 of them) |
| `Vdp.ScrollX layer, x`, `Vdp.ScrollY layer, y` | a layer's scroll |
| `Vdp.Sprite n, x, y, tile, flags`, `Vdp.Hide n`, `Vdp.HideAll` | the 128 sprites: `Vdp.Behind`, `FlipX`, `FlipY`, `Tall` (16 x 32), `Palette * n` |
| `Vdp.Poke`, `Vdp.Peek`, `Vdp.Copy` | the board's memory (`Vdp.MemLayer0`, `MemLayer1`, `MemSprites`, `MemColors`) |
| `Vdp.Border index`, `Vdp.Line()` | the border's colour; the line being drawn |
| `Vdp.RpuWait i, line, x`, `RpuSet i, addr, value`, `RpuJump`, `RpuEnd`, `RpuOn`, `RpuOff` | the copper (the board's RPU): a list of waits for a screen line and bytes written to the board's registers (`Vdp.RegScrollX0` ...) - a scroll changed part way down the screen |

At the program's end the OS's 16 colours and its text screen are put back.

## 12. Sound: `Psg`, `Pcm`, `Stream`

- `Psg`: the board's four voices. `Psg.Wave voice, kind, duty` (`Square`, `Triangle`,
  `Sawtooth`, `Noise`), `Psg.Voice voice, freq, level` (the board's frequency number: Hz x
  65536 / 44091; level 0-3, 0 quiet), `Psg.Play voice, freq, slide, volume, frames` with
  `Psg.Update` once a frame (a note that slides and fades), `Psg.Pan`, `Psg.Volume`,
  `Psg.Stop`, `Psg.Quiet`, `Psg.Busy(voice)`.
- `Pcm`: samples from memory through the board's sample voice (a byte a sample, unsigned).
  `Pcm.Rate n` (44091 / (n + 1) a second, n 0-7), `Pcm.Play addr, length`, `Pcm.Update` often
  (it tops up the board's 256 samples), `Pcm.Busy()`, `Pcm.Quiet`.
- `Stream`: a file of samples played from the disk. `Stream.Rate n`, `Stream.Open(name)`
  (0, or `Stream.NotFound`), `Stream.Fill` at least once a frame, `Stream.Close`,
  `Stream.Playing()`. The file starts again at its end (music); after `Stream.Once 1` the
  next file opened is played once and closed at its end, `Stream.Playing()` False from then (a
  spoken line).

The sound is off at the program's end.

## 13. `Pad`, `Loader`

- `Pad.Read(n)`: a SNES pad on the user port (Zeal's adapter), pad 1 or 2: `Pad.B`, `Y`,
  `Select`, `Start`, `Up`, `Down`, `Left`, `Right`, `A`, `X`, `L`, `R` added up.
- `Loader.Load(name, addr, maxlen)`: a file into memory. The bytes read, or `Loader.NotFound`,
  `Loader.TooBig` (the file holds more than `maxlen`: nothing is read), `Loader.Failed`.

## 14. Not done yet

- These classes (`Vdp`, `Psg`, `Pcm`, `Stream`, `Pad`, `Loader`) and `Option Page` on the bare
  `zeal` platform.
