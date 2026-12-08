# NTC on the Colour Maximite 2 (`cmm2`)

The Colour Maximite 2 is an ARM machine: a Cortex-M7 at 480 MHz, 8 or 32 MB of RAM, a VGA
screen of up to 800 x 600 (1920 x 1080 on the second generation), an SD card and a USB
keyboard. Its ROM is MMBasic. It is NTC's first ARM platform.

**State: first stage.** An NTC program is built as a program MMBasic loads and runs
(`RUN "NAME.APP"`, firmware 7.00 on). It has the console, the keyboard, Frame and Ticks, the
`System`, `StdIO`, `Keys`, `Memory` and `Graphics` classes, and every keyword of the language
the FM Towns and 68000 platforms have. NTC's self tests pass on an emulated Cortex-M7 with a
stand-in for the firmware (section 6).

## 1. How NTC works on the ARM

As on the Z80, the 68000 and the 80386, with one difference: the thread pointer is a register
of its own, not the stack pointer.

- **r10 is the thread pointer.** A keyword ends with `NEXT` (`ldr pc, [r10], #4`: the next
  keyword's address is the next thread word) and takes its operands with `POP reg`
  (`ldr reg, [r10], #4`). Thread words are 32 bits.
- **Why not SP:** a Cortex-M's interrupt pushes its registers on whatever stack the program is
  using. With SP as the thread pointer every interrupt would write over the thread. So SP is
  a real stack all the time: `push`, `pop` and `bl` work anywhere in a keyword, and `NTC_RS` /
  `NTC_TS` are empty.
- **Interrupts are on all the time** (they are the firmware's). There is one mode: `Turbo On`
  and `Turbo Off` do nothing.
- **The code is Thumb-2.** A keyword's address in a thread word has its low bit set (the
  compiler marks every label that code follows `.thumb_func`).
- **Integer is 16 bits, Long 32 bits**, little endian.
- **A compare leaves its result in the Z flag** (Z = true). `ldr`, `str` and the instructions
  written without an `s` keep the flags, so the result reaches the next keyword.
- **r9 holds the start of the variables** (`ntc_ram`). r0-r7, r12 and lr are free in a keyword.

`#asm` is GNU assembler syntax (unified). A keyword function gets its arguments' addresses off
the thread, the result's address last:

```
Function AddAsm(ByVal x As Integer, ByVal y As Integer) As Integer
#asm
            POP r4
            ldrh r0, [r4]
            POP r4
            ldrh r1, [r4]
            add r0, r0, r1
            POP r5
            strh r0, [r5]
#endasm
End Function
```

In `#asm` inside ordinary code `{k}` is the variable's address: `ldr r4, ={k}`. Comments start
with `;` as in NTC's other libraries (the compiler makes them the assembler's `@`).

## 2. What a program is

A `.app` file for the firmware's loader: a 64 byte header (`CMM2IMG`), the program as linked
for `$D1800000`, then its relocations. The layout and the table of services the firmware hands
a program are the firmware's `Inc/cmm2img.h` (MIT, Peter Mather).

On the machine: copy `NAME.APP` to the SD card and type `RUN "NAME.APP"`. When the program
ends (`End`, or the last line) MMBasic's prompt is back. Ctrl-C ends it at its next `Inkey`,
`Input` or `Frame`.

A second generation machine loads it where it is linked. A first generation one loads it
elsewhere and moves it by the relocations. `test/cmm2run.py` always loads it elsewhere, so
every test run uses them.

## 3. Memory

| What | Where |
|---|---|
| the program: start code, threads, keywords, strings | from the start of the image |
| the variables, the library's, then the arrays: 64K | after the code (`ntc_ram`) |
| free memory (the `Memory` class) | after that, up to the stack |
| the stack | the last 64K of the program's memory |

- **Variables and arrays have 64K.** NTC keeps a variable's address in 16 bits on this
  compiler path: here it is the distance from `ntc_ram`. `Peek`, `Poke`, `Deek`, `Doke`,
  `VarPtr`, `CallAddr` of machine code and array descriptors reach that 64K. `#asm` reaches
  all of memory.
- **Free memory:** `Memory.Alloc(bytes)` gives a block (a Long address for `#asm`, or 0),
  `Memory.Free()` what is left: nearly 8 MB on a second generation machine.
- **`Inp(n)` and `Out n, v`:** an ARM has no I/O ports. `Inp` gives 0, `Out` does nothing.

## 4. The console, keys, Frame and Ticks

- **Screen:** MMBasic's own console, in the mode and font it has when the program is run
  (800 x 600 with the 8 x 12 font: 100 x 50 characters). `Print`, `Cls`, `Locate`, `Mode` (it
  clears) and scrolling work. What is printed goes to the serial console as well, as MMBasic's
  `PRINT` does.
- **Keys:** `Inkey`, `Inkey$`, `Input` through the firmware. Enter is 13, the cursor keys
  `&HF0`-`&HF3` (up, down, left, right) as on NTC's other machines.
- **`Frame`** waits for the display's next frame. **`Ticks`** counts 60 a second from the
  firmware's clock (`System.TicksPerSecond` is 60).

## 5. The classes (`lib/cmm2/`)

| Class | What |
|---|---|
| `System` | `Platform` ("CMM2"), `CpuClock`, `TicksPerSecond`, `Ticks()`, `HasCapability(name)` |
| `StdIO` | the console's methods: `PutChar`, `PutStr`, `GetKey`, `Cols()`, `Column()`, `Row()` ... |
| `Keys` | `Keys.Down(key)`: is the key held now (up to six at once, and Shift and Control). The key numbers are MMBasic's. `Joystick(n)` gives 0: the game pads are not read yet |
| `Memory` | `Alloc(bytes)`, `Free()` |
| `Graphics` | `Line`, `Plot`, `Pen`, `Width()`, `Height()`: XORed lines on the page MMBasic draws on, written straight into its memory. Pen 1 is white, any other pen the pixel's own value |

## 6. Building and testing

```
node test/cmm2build.js Main.bas [More.cls ...] --out=GAME.app
python3 test/cmm2run.py GAME.app [--keys=text] [--anykey]
bash test/cmm2regress.sh
```

- **`cmm2build.js`** compiles (`cli.js --platform=cmm2`), assembles, links and writes the
  `.app`. It needs an ARM toolchain: clang with ld.lld and llvm-objcopy, or the Arm GNU
  Toolchain (`arm-none-eabi-as`, `-ld`, `-objcopy`; `--tools=gnu`). The tests are built with
  clang 18.
- **`cmm2run.py`** runs the `.app` on the Unicorn CPU emulator (`pip install unicorn`) as a
  Cortex-M7, with a stand-in for the firmware: it loads the file as the loader does (header,
  CRC, relocations) and answers the services the platform uses. What the program prints is
  its output. It is the ARM code that is tested this way, not the firmware and not the
  machine.
- **`cmm2regress.sh`**: 18 tests - NTC's self tests (`vb_test` to `vb_test9`, the Long test),
  `test/cmm2/self` (154 checks: the 68000 self test with its machine code in ARM),
  `test/cmm2/Extra.bas` (the keywords no self test reaches: the same text as on the X68000 and
  the FM Towns), typed input, the classes, and the Graphics test.

## 7. In the compiler and library

- `;@cpu arm` in the platform file. The compiler's 68000 path is used (as for the 80386), then
  `armText` (js/ntc_compiler.js) turns the compiler's own 68000 lines and data lines into GNU
  assembler lines.
- `asm/ntc_lib_arm.asm`: the keyword library, every section of the 80386's with the same
  names. `asm/ntc_plat_cmm2.asm`: the start, the services, the console.
- The image is linked twice, 64K apart, and the two compared: the words that differ are the
  relocations. No address is built with `movw` / `movt`.

## 8. Not done

- Files (the firmware has the calls), sound, the game pads, the mouse.
- Setting a screen mode from the program, sprites, colours for the console's text.
- The `Interrupt` statement.
