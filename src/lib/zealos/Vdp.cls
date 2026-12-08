' Vdp - the Zeal 8-bit Video Board for games: its modes, colours, tiles, the two tile layers,
' scrolling, the 128 hardware sprites and the copper. NTC platform class: Zeal 8-bit OS (the
' Zeal 8-bit Computer). © 2026 Cyborg Unicorn Pty Ltd - MIT License
'
' Each method's body is only #asm, so each is a keyword: Vdp.Sprite n, x, y, tile, flags
' compiles to one thread word and its arguments. The board's memory is written with the
' interrupts off (a keyword's own time), through the Z80's first 16K - the Memory class's
' window, and classes in pages, are never in the way.
'
' The modes (Vdp.Mode):
'   Text640, Text320       the OS's text screen (80 x 40 characters, 40 x 20): Print, Locate
'   Bitmap256, Bitmap320   256 x 240 and 320 x 200 dots of 256 colours: the Graphics class's
'   Tiles640, Tiles320     640 x 480 and 320 x 240 dots: tiles of 16 x 16, 256 colours a dot.
'                          256 tiles (256 bytes each: a byte a dot, row by row); two layers of 80
'                          x 40 cells - layer 1 over layer 0, its colour 0 clear - each with its
'                          own scroll
'   Tiles640x16, Tiles320x16   the same sizes with 16 colours a tile: 512 tiles (128 bytes each: 2
'                          dots a byte, the left one in the high half), one layer - a cell is its
'                          tile (Vdp.Tile) and its flags: FlipX, FlipY, Palette * 0-15 (which 16
'                          of the 256 colours)
' The layers are 80 x 40 cells (1280 x 640 dots): they wrap when scrolled. The sprites are
' in the tile modes only: 16 x 16 (or 16 x 32: Tall), each one of the tiles, its colour 0 clear,
' in front of the layers (Behind: behind layer 1's dots), at most 40 across a line.
' A colour is 16 bits: 5 of red, 6 of green, 5 of blue (Vdp.Rgb makes one from 0-255 each).
' The program's end puts the OS's text screen back: its mode, its 16 colours, the screen cleared
' after a tile mode.
'   Vdp.Mode Vdp.Tiles320 : Vdp.Tiles tilesAt, 0, 64 : Vdp.Fill 0, 0, 0, 80, 40, 1
'   Vdp.Sprite 0, x, y, 12, Vdp.FlipX
Option Explicit

' ---- the modes
Public Const Text640 = 0
Public Const Text320 = 1
Public Const Bitmap256 = 2
Public Const Bitmap320 = 3
Public Const Tiles640 = 4
Public Const Tiles320 = 5
Public Const Tiles640x16 = 6
Public Const Tiles320x16 = 7
' ---- a sprite's flags, a cell's (the 16 colour modes): added together
Public Const Behind = 2            ' a sprite: behind layer 1's dots
Public Const FlipY = 4
Public Const FlipX = 8
Public Const Palette = 16          ' * 0-15: which 16 colours (the 16 colour modes)
Public Const Tall = 512            ' a sprite: 16 x 32 (its tile and the next)
' ---- the board's registers in its memory, for the copper (Vdp.RpuSet): a scroll is two
' bytes, the low one first
Public Const RegScrollY0 = &H1FF4  ' layer 0 (+ 1: its high byte)
Public Const RegScrollX0 = &H1FF6
Public Const RegScrollY1 = &H1FF8  ' layer 1
Public Const RegScrollX1 = &H1FFA
Public Const RegMode = &H1FFC
Public Const MemColors = &H0E00    ' colour n: + n * 2 (the low byte first)
Public Const MemSprites = &H2800   ' sprite n: + n * 8 (y, x, tile and flags, more flags)
Public Const MemLayer0 = &H0000    ' a cell: + y * 80 + x
Public Const MemLayer1 = &H1000

' the mode (the text modes are the OS's screen; after a tile mode the text is gone)
Public Sub Mode(ByVal m As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_keep
            ld sp, (zv_sp)
            ld a, (zv_a)
            out (#9C), a
#endasm
End Sub

' the picture on (1) or off (0: black)
Public Sub Display(ByVal n As Integer)
#asm
            pop hl
            ld c, (hl)
            in a, (#9D)
            and #0C
            ld b, a
            ld a, c
            or a
            jr z, off
            set 7, b
off:
            ld a, b
            out (#9D), a
#endasm
End Sub

' a colour from red, green and blue (0-255 each)
Public Function Rgb(ByVal r As Integer, ByVal g As Integer, ByVal b As Integer) As Integer
#asm
            pop hl
            ld a, (hl)
            and #F8
            ld d, a                 ; the red: the top 5 bits
            pop hl
            ld a, (hl)
            rlca
            rlca
            rlca
            ld c, a
            and 7
            or d
            ld d, a                 ; the green's top 3
            ld a, c
            and #E0
            ld e, a                 ; its next 3
            pop hl
            ld a, (hl)
            rrca
            rrca
            rrca
            and #1F
            or e
            ld e, a                 ; the blue
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' colour index (0-255) set
Public Sub Color(ByVal index As Integer, ByVal value As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_b), de
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_keep
            ld sp, (zv_sp)
            ld a, (zv_a)
            ld l, a
            ld h, 0
            add hl, hl
            ld de, #0E00
            add hl, de
            ld de, (zv_b)
            ld a, ZV_PG0
            out (#F0), a
            ld (hl), e
            inc hl
            ld (hl), d
            xor a
            out (#F0), a
#endasm
End Sub

' count colours from memory (2 bytes each, the low one first), from colour first on
Public Sub Colors(ByVal addr As Integer, ByVal first As Integer, ByVal count As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_a), de
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_c), de
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_keep
            ld sp, (zv_sp)
            ld hl, (zv_c)
            ld a, h
            or l
            jr z, none
            add hl, hl
            ld b, h
            ld c, l
            ld a, (zv_b)
            ld l, a
            ld h, 0
            add hl, hl
            ld de, #0E00
            add hl, de
            ex de, hl
            ld hl, (zv_a)
            ld a, ZV_PG0
            out (#F0), a
            ldir
            xor a
            out (#F0), a
none:
#endasm
End Sub

' count tiles of 256 colours (256 bytes each) from memory, from tile first on
Public Sub Tiles(ByVal addr As Integer, ByVal first As Integer, ByVal count As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_src), de
            pop hl
            ld h, (hl)
            ld l, 0
            ld (zv_off), hl         ; first * 256
            pop hl
            ld h, (hl)
            ld l, 0
            ld (zv_cnt), hl         ; count * 256
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_tput
            ld sp, (zv_sp)
#endasm
End Sub

' count tiles of 16 colours (128 bytes each) from memory, from tile first (0-511) on
Public Sub Tiles4(ByVal addr As Integer, ByVal first As Integer, ByVal count As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_src), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            xor a                   ; first * 128
            srl d
            rr e
            rra
            ld d, e
            ld e, a
            ld (zv_off), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            xor a
            srl d
            rr e
            rra
            ld d, e
            ld e, a
            ld (zv_cnt), de
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_tput
            ld sp, (zv_sp)
#endasm
End Sub

' count bytes from memory into the tiles' memory at offset (0-65535: tile n of 256 colours is
' at n * 256, of 16 colours at n * 128; a bitmap mode's picture starts at 0)
Public Sub TileBytes(ByVal addr As Integer, ByVal offset As Integer, ByVal count As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_src), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_off), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_cnt), de
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_tput
            ld sp, (zv_sp)
#endasm
End Sub

' a file of tiles (256 colours: 256 bytes each) read straight into the tiles' memory, from
' tile first on: 0, or a status (FileSystem's numbers: -2 not found, -9 it couldn't be read).
' The file is found as Loader's: in the OS's current folder, or by a full path
Public Function LoadTiles(ByVal name As String, ByVal first As Integer) As Integer
#asm
            pop hl
            ld (zv_a), hl
            pop hl
            ld h, (hl)
            ld l, 0
            ld (zv_off), hl
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            push ix
            push iy
            call zv_load
            pop iy
            pop ix
            ld sp, (zv_sp)
            ex de, hl
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' the same for tiles of 16 colours (128 bytes each), from tile first (0-511) on
Public Function LoadTiles4(ByVal name As String, ByVal first As Integer) As Integer
#asm
            pop hl
            ld (zv_a), hl
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            xor a
            srl d
            rr e
            rra
            ld d, e
            ld e, a
            ld (zv_off), de
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            push ix
            push iy
            call zv_load
            pop iy
            pop ix
            ld sp, (zv_sp)
            ex de, hl
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' the board's text font as 96 tiles of 256 colours (characters 32-127: character c is tile
' first + c - 32), each dot two wide, in ink on paper (colour numbers; paper 0 is clear on
' layer 1)
Public Sub Font(ByVal first As Integer, ByVal ink As Integer, ByVal paper As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_a), de
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld a, (hl)
            ld (zv_c), a
            xor a
            ld (zv_d), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_font
            ld sp, (zv_sp)
#endasm
End Sub

' the same as 96 tiles of 16 colours: ink and paper 0-15 (of the cell's Palette)
Public Sub Font4(ByVal first As Integer, ByVal ink As Integer, ByVal paper As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_a), de
            pop hl
            ld a, (hl)
            and 15
            ld (zv_b), a
            pop hl
            ld a, (hl)
            and 15
            ld (zv_c), a
            ld a, 1
            ld (zv_d), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_font
            ld sp, (zv_sp)
#endasm
End Sub

' a layer's cell (x 0-79, y 0-39): its byte - the tile; in the 16 colour modes layer 0 is the
' tile's low 8 bits and layer 1 its flags (Vdp.Tile writes both)
Public Sub Cell(ByVal layer As Integer, ByVal x As Integer, ByVal y As Integer, ByVal value As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld a, (hl)
            ld (zv_c), a
            pop hl
            ld a, (hl)
            ld (zv_f), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_cadr
            ld sp, (zv_sp)
            ld a, ZV_PG0
            out (#F0), a
            ld a, (zv_f)
            ld (hl), a
            xor a
            out (#F0), a
#endasm
End Sub

' a 16 colour mode's cell: its tile (0-511) and flags (FlipX, FlipY, Palette * n)
Public Sub Tile(ByVal x As Integer, ByVal y As Integer, ByVal tile As Integer, ByVal flags As Integer)
#asm
            xor a
            ld (zv_a), a
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld a, (hl)
            ld (zv_c), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_d), de
            pop hl
            ld a, (hl)
            and #FC
            ld (zv_f), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_cadr
            ld sp, (zv_sp)
            ld a, ZV_PG0
            out (#F0), a
            ld de, (zv_d)
            ld (hl), e
            ld a, h
            add a, #10
            ld h, a
            ld a, d
            and 1
            ld d, a
            ld a, (zv_f)
            or d
            ld (hl), a
            xor a
            out (#F0), a
#endasm
End Sub

' a block of a layer's cells set to value
Public Sub Fill(ByVal layer As Integer, ByVal x As Integer, ByVal y As Integer, ByVal w As Integer, ByVal h As Integer, ByVal value As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld a, (hl)
            ld (zv_c), a
            pop hl
            ld a, (hl)
            ld (zv_d), a
            pop hl
            ld a, (hl)
            ld (zv_e), a
            pop hl
            ld a, (hl)
            ld (zv_f), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_fill
            ld sp, (zv_sp)
#endasm
End Sub

' a string as tiles along a layer's row: character c is tile first + c - 32 (Vdp.Font's)
Public Sub Text(ByVal layer As Integer, ByVal x As Integer, ByVal y As Integer, ByVal s As String, ByVal first As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld a, (hl)
            ld (zv_b), a
            pop hl
            ld a, (hl)
            ld (zv_c), a
            pop hl
            ld (zv_d), hl
            pop hl
            ld a, (hl)
            sub 32
            ld (zv_f), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_cadr
            ld sp, (zv_sp)
            ld de, (zv_d)
            ld a, (zv_f)
            ld c, a
            ld a, ZV_PG0
            out (#F0), a
lp:
            ld a, (de)
            or a
            jr z, done
            add a, c
            ld (hl), a
            inc hl
            inc de
            jr lp
done:
            xor a
            out (#F0), a
#endasm
End Sub

' a layer's scroll across (0-1279: the dot at the screen's left edge)
Public Sub ScrollX(ByVal layer As Integer, ByVal x As Integer)
#asm
            pop hl
            ld a, (hl)
            add a, a
            add a, a
            add a, #96
            ld c, a
            pop hl
            ld a, (hl)
            out (c), a
            inc hl
            inc c
            ld a, (hl)
            out (c), a
#endasm
End Sub

' a layer's scroll down (0-639)
Public Sub ScrollY(ByVal layer As Integer, ByVal y As Integer)
#asm
            pop hl
            ld a, (hl)
            add a, a
            add a, a
            add a, #94
            ld c, a
            pop hl
            ld a, (hl)
            out (c), a
            inc hl
            inc c
            ld a, (hl)
            out (c), a
#endasm
End Sub

' sprite n (0-127) at x, y (its top left; off the screen's edges is fine) showing a tile (0-255;
' 0-511 in the 16 colour modes), with flags: FlipX, FlipY, Behind, Tall, Palette * n
Public Sub Sprite(ByVal n As Integer, ByVal x As Integer, ByVal y As Integer, ByVal tile As Integer, ByVal flags As Integer)
#asm
            pop hl
            ld a, (hl)
            and 127
            ld l, a
            ld h, 0
            add hl, hl
            add hl, hl
            add hl, hl
            ld de, #2800
            add hl, de
            ex de, hl               ; DE = the sprite's 8 bytes
            pop hl
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld hl, 16
            add hl, bc
            ld (zv_a), hl           ; x + 16
            pop hl
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld hl, 16
            add hl, bc
            ld b, h
            ld c, l                 ; BC = y + 16
            pop hl
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a
            ld (zv_b), hl
            pop hl
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a
            ld (zv_c), hl
            ld a, ZV_PG0
            out (#F0), a
            ex de, hl
            ld (hl), c
            inc hl
            ld (hl), b
            inc hl
            ld de, (zv_a)
            ld (hl), e
            inc hl
            ld (hl), d
            inc hl
            ld de, (zv_b)
            ld (hl), e
            inc hl
            ld a, (zv_c)
            and #FE
            ld c, a
            ld a, d
            and 1
            or c
            ld (hl), a
            inc hl
            ld a, (zv_c + 1)
            and 2
            ld (hl), a
            inc hl
            ld (hl), 0
            xor a
            out (#F0), a
#endasm
End Sub

' sprite n off the screen
Public Sub Hide(ByVal n As Integer)
#asm
            pop hl
            ld a, (hl)
            and 127
            ld l, a
            ld h, 0
            add hl, hl
            add hl, hl
            add hl, hl
            ld de, #2800
            add hl, de
            ld a, ZV_PG0
            out (#F0), a
            xor a
            ld (hl), a
            inc hl
            ld (hl), a
            out (#F0), a
#endasm
End Sub

' every sprite off the screen
Public Sub HideAll()
#asm
            ld a, ZV_PG0
            out (#F0), a
            ld hl, #2800
            ld de, 7
            ld b, 128
            xor a
lp:
            ld (hl), a
            inc hl
            ld (hl), a
            add hl, de
            djnz lp
            out (#F0), a
#endasm
End Sub

' a byte of the board's first 16K (the layers, colours, sprites, font, registers: the Mem and
' Reg constants). The colours' and sprites' bytes go in pairs: the even one, then the odd one
Public Sub Poke(ByVal addr As Integer, ByVal value As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld a, (hl)
            and #3F
            ld d, a
            pop hl
            ld c, (hl)
            ld a, ZV_PG0
            out (#F0), a
            ex de, hl
            ld (hl), c
            xor a
            out (#F0), a
#endasm
End Sub

Public Function Peek(ByVal addr As Integer) As Integer
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld a, (hl)
            and #3F
            ld d, a
            ld a, ZV_PG0
            out (#F0), a
            ex de, hl
            ld e, (hl)
            xor a
            out (#F0), a
            pop hl
            ld (hl), e
            inc hl
            ld (hl), 0
#endasm
End Function

' count bytes from memory into the board's first 16K at vaddr (a layer's cells, sprites ...)
Public Sub Copy(ByVal addr As Integer, ByVal vaddr As Integer, ByVal count As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (zv_a), de
            pop hl
            ld e, (hl)
            inc hl
            ld a, (hl)
            and #3F
            ld d, a
            pop hl
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld a, b
            or c
            jr z, none
            ld hl, (zv_a)
            ld a, ZV_PG0
            out (#F0), a
            ldir
            xor a
            out (#F0), a
none:
#endasm
End Sub

' a bitmap mode's border colour
Public Sub Border(ByVal index As Integer)
#asm
            pop hl
            ld c, (hl)
            ld a, ZV_TS + 3
            out (#F0), a
            ld a, c
            ld (#3FFF), a
            xor a
            out (#F0), a
#endasm
End Sub

' the line the picture is at now: 0-479 the picture's (two to a row in the 320 modes), up to
' 523 below it
Public Function Line() As Integer
#asm
            in a, (#90)
            ld e, a
            in a, (#91)
            ld d, a
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' ---- the copper (the board's RPU): a program of up to 256 instructions the board runs by
' itself every frame from instruction 0, in step with the picture - a write to the board's
' memory at a chosen line (a scroll changed part way down: the Reg constants; a colour ...).
'   Vdp.RpuWait 0, 96, 0 : Vdp.RpuSet 1, Vdp.RegScrollX0, x And 255
'   Vdp.RpuSet 2, Vdp.RegScrollX0 + 1, x \ 256 : Vdp.RpuEnd 3 : Vdp.RpuOn

' instruction i: wait for line (0-479, as Vdp.Line) and x across it (0-799, in eights)
Public Sub RpuWait(ByVal i As Integer, ByVal intLine As Integer, ByVal x As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)              ; DE = the line (9 bits)
            pop hl
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a                 ; HL = x
            srl h
            rr l
            srl h
            rr l
            srl h
            rr l
            ld a, l
            and #7F
            ld l, a                 ; x / 8
            srl d                   ; the line's bit 0 into the low byte's bit 7
            rr e
            jr nc, even
            set 7, l
even:
            ld h, e                 ; its bits 1-8
            ld (zv_b), hl
            xor a
            ld (zv_c), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_rpu
            ld sp, (zv_sp)
#endasm
End Sub

' instruction i: value written to the board's first 16K at addr (as Vdp.Poke)
Public Sub RpuSet(ByVal i As Integer, ByVal addr As Integer, ByVal value As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld e, (hl)
            inc hl
            ld a, (hl)
            and #3F
            or #80
            ld d, a
            pop hl
            ld a, (hl)
            ld (zv_b), a
            ld a, e
            ld (zv_b + 1), a
            ld a, d
            ld (zv_c), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_rpu
            ld sp, (zv_sp)
#endasm
End Sub

' instruction i: go on from instruction target
Public Sub RpuJump(ByVal i As Integer, ByVal target As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            pop hl
            ld l, (hl)
            ld h, 0
            ld (zv_b), hl
            ld a, #20
            ld (zv_c), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_rpu
            ld sp, (zv_sp)
#endasm
End Sub

' instruction i: the program's end (nothing more until the next frame)
Public Sub RpuEnd(ByVal i As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (zv_a), a
            ld hl, #FFFF
            ld (zv_b), hl
            xor a
            ld (zv_c), a
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_rpu
            ld sp, (zv_sp)
#endasm
End Sub

' the copper running
Public Sub RpuOn()
#asm
            ld (zv_sp), sp
            ld sp, (ntc_csp)
            call zv_keep
            ld sp, (zv_sp)
            ld a, 5
            out (#8E), a
            ld a, #80
            out (#A0), a
            xor a
            out (#8E), a
#endasm
End Sub

' the copper stopped
Public Sub RpuOff()
#asm
            ld a, 5
            out (#8E), a
            xor a
            out (#A0), a
            out (#8E), a
#endasm
End Sub
