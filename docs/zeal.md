# The Zeal 8-bit Computer platform (`zeal`)

© 2026 Cyborg Unicorn Pty Ltd - MIT License

For a program that runs under Zeal 8-bit OS - loaded from a disk, the way a Zeal is normally
used - the platform is `zealos` (`zealos.md`). This one is for a program that is to be the
machine's ROM itself.

**Status (2026-12-08): first stage.** A Z80 program that is the machine's ROM image: it starts
when the machine does, in place of Zeal 8-bit OS, and works the hardware itself. In it: the
start from ROM, the machine's 512K of RAM as the `Memory` class's pages, the video board's text
screen in 80 x 40 and 40 x 20 with colours, lines on its 320 x 200 bitmap, the PS/2 keyboard,
the frame interrupt. Not in it yet: files, tiles and sprites, sound (section 9).

The machine is the Zeal 8-bit Computer with its Zeal Video Board (the "Complete Edition" has
both): a Z80 at 10 MHz, 512K of RAM, 256K of flash ROM, a PS/2 keyboard. NTC's tests run it in
the Zeal Native Emulator.

## 1. What a program is

- One file, `GAME.ROM`: the image of the machine's ROM. `sjasmplus --raw=GAME.ROM game.asm`
  writes it as it is; `test/zealbuild.js` does the compile and that in one go.
- Its first 256 bytes are the start code (the platform's own). The program follows, from
  `#0100`.
- The Z80 starts in the ROM. The start code copies the image to RAM, 16K at a time, puts RAM in
  all of the Z80's 64K and carries on in RAM's copy. From then on the ROM is out of the way and
  the program has the whole 64K as RAM.
- So the program itself is at most a little under 64K (`#0100` up to the stack). The 256K ROM
  has room to spare: what a program wants to keep there beyond its own image (data, pictures)
  it can reach through the MMU.
- Nothing of Zeal 8-bit OS is used or needed. To have both, keep the OS's image and flash
  whichever is wanted; in the emulator it is only a different `--rom` file.
- `End` stops the machine (the cursor is left showing) until it is reset. A reset starts the
  program again.

## 2. Memory

The MMU has four 16K pages (ports `#F0`-`#F3`). A page number is the top 8 bits of a 22 bit
address:

| page numbers | what |
|---|---|
| `#00`-`#0F` | the ROM (256K; `#10`-`#1F` its second half when a 512K ROM is fitted) |
| `#20`-`#3F` | the RAM (512K) |
| `#40`-`#47` | the video board's memory |
| `#48`-`#FF` | free, for cards on the extension port |

While the program runs:

| addresses | what | MMU page |
|---|---|---|
| `#0000`-`#00FF` | the start code's copy; the interrupt's jump at `#0038` | `#20` |
| `#0100` up | the program, its variables, its arrays | `#20` on |
| `#4000`-`#7FFF` | the window, with `Option Memory Heap Pages` (else plain memory) | `#21`, or the page chosen |
| up to `#FDFF` | free memory (the heap) | to `#23` |
| `#FE00`-`#FFFF` | the real stack | `#23` |

`Option Stack` moves the stack; `Option Memory Reserved` keeps a range clear, as everywhere.

### The start, step by step

1. Reset: the MMU has the ROM's first 16K in the Z80's page 0. The other three pages hold
   nothing known.
2. For each 16K part of the image: that part of the ROM into page 1, the RAM page it goes to
   into page 2, copied.
3. RAM pages `#21`, `#22`, `#23` into pages 1, 2 and 3, then `#20` into page 0. The next
   instruction is RAM's copy of the start code, at the same address.
4. Interrupt mode 1; the PIO's port B set to interrupt on the keyboard's and the frame's
   lines; the video board in text mode, 80 x 40, white on black, the screen cleared.
5. The stack, then the program.

## 3. All of the memory: `Option Memory Heap Pages`

- The 448K above the program's own 64K are the `Memory` class's pages: 28 of them, pages 2 to
  29 (page 1 is the program's own `#4000`-`#7FFF`), or 7 whole banks of 64K.
- They are shaped as the CPC's pages and banks, so a program written for a CPC with a 512K
  expansion runs the same: `Memory.AllocPage`, `SelectPage`, `Alloc`, `ReadByte`, `Copy`,
  `AllocBank`, `BankPage` and the rest. There are 29 pages where that CPC has 33.
- The window is the Z80's page 1, `#4000`-`#7FFF`. A program bigger than 16K that uses the
  window is built round it with `Option Memory Reserved &H4000, &H4000`, as on the CPC.
- `Memory.RamSize()` is 512. `Memory.Banks()` is 7.
- `CallBank` is not there (as on the MSX and the Enterprise).
- `System.Page(n)` gives the MMU page in the Z80's page n (0-3) at that moment.

```basic
Option Memory Heap Pages
Dim pg As Integer, a As Integer
pg = Memory.AllocPage(Memory.TypeUser)
a = Memory.SelectPage(pg)      ' the page is at #4000 now
Poke a, 65
a = Memory.SelectPage(1)       ' the program's own #4000-#7FFF back
```

## 4. The console

- The video board's text mode, through its text controller: the board draws the characters
  (its own font, 8 x 12) and scrolls by itself.
- `Mode 2` (the start): 80 x 40. `Mode 0` and `Mode 1`: 40 x 20. `Mode` clears the screen.
- `Print`, `Locate`, `Cls`, `Tab`, `Input`, `Inkey`, `Inkey$` work as everywhere. A line that
  fills the last column goes on to the next; at the last row the screen scrolls.
- `StdIO.Colour pen, paper`: the colours of what is printed next, 0-15 each (0 black, 1 dark
  blue, 2 dark green, 3 dark cyan, 4 dark red, 5 dark magenta, 6 brown, 7 light grey, 8 dark
  grey, 9 blue, 10 green, 11 cyan, 12 red, 13 magenta, 14 yellow, 15 white).
- `StdIO.Cols()`, `StdIO.RowCount()`, `StdIO.Column()`, `StdIO.Row()`.
- The board's cursor blinks while the program waits for a key, and is off otherwise.
- The text controller is one of several things that share the board's ports `#A0`-`#AF`: port
  `#8E` chooses which. The console sets it (0) every time it is used, so a program's own code
  that chooses another (the sound, the card) need not put it back.

### Graphics

- `Graphics.Line`, `Plot`, `Pen`, `Width()`, `Height()` and the rest, as on every platform, on
  the board's 320 x 200 bitmap: a byte a dot, 256 colours (the board's palette).
- The board shows text or the bitmap, not both. The first thing drawn puts it in its bitmap
  mode with the bitmap cleared and colour 1 set to white; `Mode` puts the text back.
- `Graphics.Pen n`: 0 draws nothing; 1-255 is the palette's colour. A dot is the byte there
  XORed with the pen, as everywhere.
- The bitmap is in the board's own memory (MMU pages `#44`-`#47`). Each dot puts its 16K in the
  Z80's page 1 for the one byte and puts back what was there (interrupts are off there), so it
  works whatever the `Memory` class has in the window.

## 5. Keys

- A PS/2 keyboard. Its scan codes arrive one at a time with an interrupt each; the platform
  turns them into characters (a US layout: Shift, Caps Lock, Control + a letter = 1-26) and
  keeps up to 15 typed ahead.
- What `Inkey` gives for the keys with no character: Enter 13, Backspace 127, Tab 9, Esc 27,
  Delete 16, cursor up 240, down 241, left 242, right 243. The function keys give nothing.
- A held key repeats (the keyboard's own repeat).
- The `Keys` class says which keys are held now: `Keys.Down(key)`, the key numbers being the
  keyboard's scan codes (+ 128 for the keys whose code comes after `E0`: the cursor keys and
  the like). `Keys.KeyQ`, `KeyA`, `KeyO`, `KeyP`, `KeySpace`, `KeyUp` ... name the usual ones.
- `Keys.Joystick(0)`: the cursor keys and Space as a joystick (`JoyUp` 1, `JoyDown` 2,
  `JoyLeft` 4, `JoyRight` 8, `JoyFire1` 32).

## 6. Interrupts and time

- One interrupt, in mode 1 (`#0038`), from the Z80 PIO's port B: the keyboard's line and the
  video board's frame (about 59.6 a second).
- `Ticks` counts frames: 60 a second, near enough. `Frame` waits for the next one.
- The `Interrupt` statement's hook and interrupt classes (`Option Class Interrupt 60`, `10`,
  `Frame` ...) run from the frame.
- Normal mode: interrupts get in at the safe points, as everywhere. `Option Turbo`: they are
  off while the program runs, but let in for a moment whenever it asks for a key (`Inkey`,
  `Input`, `Keys.Down`) or waits for a frame, so keys still work. A turbo program that asks
  for neither for a long time can lose a key: each scan code is only there until the next.
- Nothing on the machine makes a non maskable interrupt; `#0066` holds a `retn`.

## 7. Building

```
node test/zealbuild.js Main.bas [More.cls ...] --out=GAME.ROM
```

- Compiles for `zeal` and assembles with sjasmplus (on the PATH, or `SJASMPLUS` / `NTC_SJASM`).
- Writes `GAME.ROM`, `GAME.asm` and `GAME.sym` (the labels).
- From the IDE: choose "Zeal 8-bit Computer", then `sjasmplus --raw=GAME.ROM game.asm`.
- On the machine: flash `GAME.ROM` into the ROM (from Zeal 8-bit OS's bootloader, or with a
  programmer). In the emulator: `zeal-native --rom GAME.ROM`.

## 8. Testing on the emulator

```
node test/zealrun.js Main.bas ['typed text'] [More.cls ...]
bash test/zealregress.sh
```

- The emulator is the Zeal Native Emulator's headless build:
  `meson setup build-headless -Dfrontend=headless` then `meson compile -C build-headless` in
  its folder. `NTC_ZEAL` is that folder.
- `zealrun.js` builds the program, starts the emulator with the image as its ROM, types the
  text on the PS/2 keyboard (`{ENTER}`, `{UP}` ... name a key, `{+SHIFT}` `{-SHIFT}` hold and
  let go, `{2}` waits two million T-states), runs until the program ends and prints the text
  on the screen. It reads the text off the emulator's picture, a character cell at a time
  against the board's font, so what is checked is what would be seen.
- `gfxregress.sh` draws the Graphics test and compares the picture dot for dot.
- `zealregress.sh`: 30 checks. NTC's language tests, typed input in normal and turbo mode, the
  interrupt hook and interrupt classes, a 26K program and a 45K one built round the window,
  the CPC's `Memory` test on the 29 pages, the classes (every page marked and read back, a
  held key, the cursor keys as a joystick, colours), both text modes and their scroll.

## 9. Not done yet

- **Files.** No `FileSystem` class: the card (the video board's TF slot, over SPI), the I2C
  EEPROM and Zeal's own disk formats are not driven.
- **Tiles and sprites.** The board's tile modes, its 128 sprites and its palette have no class
  (the bitmap's lines are in: section 4).
- **Sound.** The board's four voices have no class.
- **The clock** (the I2C real-time clock), the UART and the user port (a SNES pad).
- A program for Zeal 8-bit OS is the other target: `zealos` (`zealos.md`).

## A loader

The image need not be burnt: a program of the machine's own ROM (Zeal 8-bit OS) can put it in RAM
and start it - CyborgOS's CYBORGOS.BIN does. What the loader does is what the start code would:
the image's 16K parts in MMU pages #20 on, RAM in all four quarters, a jump to #0100.

Two bytes in the start code's page are the loader's to set (in the ROM's image they are #FF):

| | |
|---|---|
| `#0048` | the program's own to read (CyborgOS: the page its boot archive is in) |
| `#0049` | the 64K banks the program may use, from the first - the loader keeps the rest of RAM. Not `#FF` also means "started by a loader": `End` starts the machine's ROM again, in place of stopping the machine |
