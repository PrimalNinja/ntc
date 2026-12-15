' Zxn - the ZX Spectrum Next's own video (its FPGA, no named chip): 128 hardware sprites,
' 16 x 16, 8 bit patterns (#E3 see-through), over the tilemap the zxn platform prints on.
' (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
'
' The game library's calls, the same in every chip's class (Zxn, Cpc, Asic, Tms9918, V9938,
' V9990): Init, Pattern, Put, Hide, Anim, Move, Bounds, Frame, X, Y. A sprite does what it does
' on its own: Anim gives it a run of patterns to step through, Move a speed (it bounces inside
' Bounds); Frame waits for the frame, sends every sprite to the hardware, then moves them on.
' Text, Cls and Mode are the zxn platform's own (Print, Cls, Mode 1 = 40 x 32, 2 = 80 x 32).
'
' Coordinates are the Next's sprite ones: 0, 0 is the top left of the whole 320 x 256 picture
' (the border included); the 256 x 192 paper is 32 - 287 across, 32 - 223 down.
'
' Vectors: Layer 2, 256 x 192, a byte a pixel (256 colours: the default palette is RGB332, and
' Palette sets any entry from 512), two screens (16K banks 12 and 15: NTC's program has 8-10)
' shown in turn. Mode 2 sets it up (with the build's StdIO_Zxn.cls, Print, Cls, Locate and Mode
' come here and the text is drawn on both screens, white on dark blue); Spans / Show
' fill lines of polygons on the screen not shown, mapping its 8K pages in at #C000 (slot 6)
' while they draw.
Option Explicit

Public Const Slots = 128           ' sprites: all the hardware has                    <--- CHANGED (was 16)

Private sx(127) As Integer, sy(127) As Integer, vx(127) As Integer, vy(127) As Integer   ' <--- CHANGED (were 15)
Private pt(127) As Integer, af(127) As Integer, ac(127) As Integer, ad(127) As Integer, at(127) As Integer   ' <--- CHANGED
Private son(127) As Integer                                                              ' <--- CHANGED
Private top As Integer             ' the highest sprite Put so far + 1: Frame goes no further    <--- NEW
Private bx0 As Integer, by0 As Integer, bx1 As Integer, by1 As Integer
Private bk As Integer, cx As Integer, cy As Integer, fontAt As Integer   ' Layer 2: the screen drawn on
Private ex0(1) As Integer, ey0(1) As Integer, ex1(1) As Integer, ey1(1) As Integer   ' drawn on each

' Init: every sprite hidden, sprites on (over the border too, on top of the other layers)
Public Sub Init()
  Dim i As Integer
  For i = 0 To 127
    Out &H303B, i
    Out &H57, 0 : Out &H57, 0 : Out &H57, 0 : Out &H57, 0
  Next
  For i = 0 To Slots - 1
    son(i) = 0 : vx(i) = 0 : vy(i) = 0 : ac(i) = 0
  Next
  top = 0                                                                                 ' <--- NEW
  Out &H243B, &H15 : Out &H253B, 3          ' sprites on, over the border, S L U order
  Out &H243B, &H4B : Out &H253B, &HE3       ' the see-through colour
  bx0 = 32 : by0 = 32 : bx1 = 271 : by1 = 207
End Sub

' Pattern n: 256 bytes (16 x 16, a byte a pixel) from address a into the sprite RAM
Public Sub Pattern(ByVal n As Integer, ByVal a As Integer)
#asm
            pop hl              ; n
            ld a, (hl)
            pop hl              ; a
            ld e, (hl)
            inc hl
            ld d, (hl)
            ex de, hl
            ld bc, #303B
            out (c), a          ; the pattern slot to write
            ld bc, #005B        ; B = 0: 256 bytes
            otir
#endasm
End Sub

' Put n, x, y, p: sprite n shown at x, y with pattern p
Public Sub Put(ByVal n As Integer, ByVal x As Integer, ByVal y As Integer, ByVal p As Integer)
  sx(n) = x : sy(n) = y : pt(n) = p : son(n) = 1 : ac(n) = 0
  If n >= top Then top = n + 1                                                            ' <--- NEW
End Sub

Public Sub Hide(ByVal n As Integer)
  son(n) = 0
End Sub

' Anim n, first, count, delay: sprite n steps through patterns first .. first + count - 1, one
' every delay frames, round and round
Public Sub Anim(ByVal n As Integer, ByVal first As Integer, ByVal count As Integer, ByVal delay As Integer)
  af(n) = first : ac(n) = count : ad(n) = delay : at(n) = delay : pt(n) = first
End Sub

' Move n, dx, dy: sprite n moves that much every frame, bouncing off the Bounds
Public Sub Move(ByVal n As Integer, ByVal dx As Integer, ByVal dy As Integer)
  vx(n) = dx : vy(n) = dy
End Sub

' Bounds x0, y0, x1, y1: the box the moving sprites bounce in (their top left corner's range)
Public Sub Bounds(ByVal x0 As Integer, ByVal y0 As Integer, ByVal x1 As Integer, ByVal y1 As Integer)
  bx0 = x0 : by0 = y0 : bx1 = x1 : by1 = y1
End Sub

Public Function X(ByVal n As Integer) As Integer
  X = sx(n)
End Function

Public Function Y(ByVal n As Integer) As Integer
  Y = sy(n)
End Function

' Frame: wait for the frame, every sprite Put so far to the hardware, then each moves and animates
' on. Machine code (it was BASIC: 128 sprites took two frames at 28MHz)            <--- CHANGED
Public Sub Frame()
  WaitFrame
  If top Then Send : Step_
End Sub

' Send: sprites 0 to top - 1 to the hardware, one after another (the hardware moves on to the
' next sprite after a sprite's fourth byte)                                         <--- NEW
Private Sub Send()
#asm
            ld bc, #303B
            xor a
            out (c), a          ; from sprite 0
            ld de, 0            ; DE = the sprite * 2 (the arrays are words)
            ld a, ({top})
            ld (zs_n), a
zs_next:    ld hl, {son}
            add hl, de
            ld a, (hl)
            inc hl
            or (hl)
            jr z, zs_off
            ld hl, {sx}
            add hl, de
            ld a, (hl)
            out (#57), a        ; X
            inc hl
            ld b, (hl)
            ld hl, {sy}
            add hl, de
            ld a, (hl)
            out (#57), a        ; Y
            ld a, b
            and 1
            out (#57), a        ; palette offset 0, no mirror, X bit 8
            ld hl, {pt}
            add hl, de
            ld a, (hl)
            or #80
            out (#57), a        ; visible, the pattern
            jr zs_done
zs_off:     xor a
            out (#57), a
            out (#57), a
            out (#57), a
            out (#57), a
zs_done:    inc de
            inc de
            ld hl, zs_n
            dec (hl)
            jr nz, zs_next
            ret
zs_n:       db 0
#endasm
End Sub

' Step_: the sprites' own movement and animation                                    <--- NEW
Private Sub Step_()
#asm
; ---- every sprite Put so far moves on (Move, bouncing in the Bounds) and animates (Anim)
            ld de, 0            ; DE = the sprite * 2 (the arrays are words)
            ld a, ({top})
            ld (zm_n), a
zm_next:    ld hl, {son}
            add hl, de
            ld a, (hl)
            inc hl
            or (hl)
            jp z, zm_done       ; hidden: stays where it is
            ; across
            ld hl, {sx}
            add hl, de
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld hl, {vx}
            add hl, de
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a
            add hl, bc
            ld b, h
            ld c, l             ; BC = x + its speed
            ld hl, ({bx0})
            ld a, c
            sub l
            ld a, b
            sbc a, h
            jp po, zm_x1
            xor #80
zm_x1:      jp p, zm_x2         ; not left of the Bounds
            ld b, h
            ld c, l             ; at the edge, and back the other way
            ld hl, {vx}
            add hl, de
            xor a
            sub (hl)
            ld (hl), a
            inc hl
            ld a, 0
            sbc a, (hl)
            ld (hl), a
zm_x2:      ld hl, ({bx1})
            ld a, l
            sub c
            ld a, h
            sbc a, b
            jp po, zm_x3
            xor #80
zm_x3:      jp p, zm_x4         ; not right of the Bounds
            ld b, h
            ld c, l
            ld hl, {vx}
            add hl, de
            xor a
            sub (hl)
            ld (hl), a
            inc hl
            ld a, 0
            sbc a, (hl)
            ld (hl), a
zm_x4:      ld hl, {sx}
            add hl, de
            ld (hl), c
            inc hl
            ld (hl), b
            ; down
            ld hl, {sy}
            add hl, de
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld hl, {vy}
            add hl, de
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a
            add hl, bc
            ld b, h
            ld c, l             ; BC = y + its speed
            ld hl, ({by0})
            ld a, c
            sub l
            ld a, b
            sbc a, h
            jp po, zm_y1
            xor #80
zm_y1:      jp p, zm_y2         ; not above the Bounds
            ld b, h
            ld c, l
            ld hl, {vy}
            add hl, de
            xor a
            sub (hl)
            ld (hl), a
            inc hl
            ld a, 0
            sbc a, (hl)
            ld (hl), a
zm_y2:      ld hl, ({by1})
            ld a, l
            sub c
            ld a, h
            sbc a, b
            jp po, zm_y3
            xor #80
zm_y3:      jp p, zm_y4         ; not below the Bounds
            ld b, h
            ld c, l
            ld hl, {vy}
            add hl, de
            xor a
            sub (hl)
            ld (hl), a
            inc hl
            ld a, 0
            sbc a, (hl)
            ld (hl), a
zm_y4:      ld hl, {sy}
            add hl, de
            ld (hl), c
            inc hl
            ld (hl), b
            ; Anim: every delay frames the next pattern of the run, round and round
            ld hl, {ac}
            add hl, de
            ld a, (hl)
            or a
            jr z, zm_done       ; no run of patterns
            ld hl, {at}
            add hl, de
            ld c, (hl)
            inc hl
            ld b, (hl)
            dec bc
            ld (hl), b
            dec hl
            ld (hl), c
            ld a, b
            or c
            jr z, zm_step
            bit 7, b
            jr z, zm_done       ; not yet
zm_step:    ld hl, {ad}
            add hl, de
            ld c, (hl)
            inc hl
            ld b, (hl)
            ld hl, {at}
            add hl, de
            ld (hl), c
            inc hl
            ld (hl), b          ; the delay again
            ld hl, {af}
            add hl, de
            ld b, (hl)          ; B = the first pattern
            ld hl, {ac}
            add hl, de
            ld a, (hl)
            add a, b
            ld c, a             ; C = the one past the last
            ld hl, {pt}
            add hl, de
            ld a, (hl)
            inc a
            cp c
            jr c, zm_keep
            ld a, b
zm_keep:    ld (hl), a
            inc hl
            ld (hl), 0
zm_done:    inc de
            inc de
            ld hl, zm_n
            dec (hl)
            jp nz, zm_next
            ret
zm_n:       db 0
#endasm
End Sub

' (the platform's frame wait: the Frame statement's)
Private Sub WaitFrame()
#asm
            jp kw_frame
#endasm
End Sub

' ---- Layer 2: vectors

Private Sub NReg(ByVal r As Integer, ByVal v As Integer)
  Out &H243B, r : Out &H253B, v
End Sub

' Page(b): the first 8K page of screen b (0: bank 12, 1: bank 15)
Private Function Page(ByVal b As Integer) As Integer
  If b Then Page = 30 Else Page = 24
End Function

' Mode m: 2 Layer 2, 256 x 192, 256 colours, two screens; both cleared (the only mode here: the
' text modes are the platform's own)
Public Sub Mode(ByVal m As Integer)
  If fontAt = 0 Then fontAt = Art.Font()
  NReg 7, 3                      ' 28MHz
  NReg &H70, 0                   ' Layer 2 256 x 192
  NReg &H16, 0 : NReg &H17, 0    ' no scroll
  NReg &H1C, 1                   ' the Layer 2 clip window: all of it
  NReg &H18, 0 : NReg &H18, 255 : NReg &H18, 0 : NReg &H18, 191
  NReg &H15, 0                   ' sprites, Layer 2, ULA (and tilemap): Layer 2 covers the text
  NReg &H12, 12                  ' screen 0 shown
  Out &H123B, 2                  ' Layer 2 on
  bk = 1
  ex0(0) = 0 : ex1(0) = -1 : ex0(1) = 0 : ex1(1) = -1
  Cls
End Sub

' Palette n, r, g, b: Layer 2's colour n from 512 (each part 0-7)
Public Sub Palette(ByVal n As Integer, ByVal r As Integer, ByVal g As Integer, ByVal b As Integer)
  NReg &H43, &H10                ' Layer 2's first palette
  NReg &H40, n
  NReg &H44, r * 32 + g * 4 + b \ 2
  NReg &H44, b And 1
End Sub

Public Sub Cls()
  BoxP 0, 0, 127, 191, 2, Page(0)          ' (in halves: a line's fill takes up to 255)
  BoxP 128, 0, 255, 191, 2, Page(0)
  BoxP 0, 0, 127, 191, 2, Page(1)
  BoxP 128, 0, 255, 191, 2, Page(1)
  cx = 0 : cy = 0
End Sub

Public Sub Locate(ByVal x As Integer, ByVal y As Integer)
  cx = x - 1 : cy = y - 1
End Sub

Public Sub PutStr(ByVal s As String Max 255)
  Dim i As Integer, c As Integer
  For i = 1 To Len(s)
    If cx >= 32 Then NewLine
    c = Asc(Mid$(s, i, 1))
    If c < 32 Or c > 126 Then c = 32
    GlyphP Page(0) + cy \ 4, (cy And 3) * 2048 + cx * 8, fontAt + (c - 32) * 8
    GlyphP Page(1) + cy \ 4, (cy And 3) * 2048 + cx * 8, fontAt + (c - 32) * 8
    cx = cx + 1
  Next
End Sub

Public Sub NewLine()
  cx = 0
  cy = cy + 1
  If cy > 23 Then cy = 23
End Sub

' Back(): the screen being drawn on (0 or 1)
Public Function Back() As Integer
  Back = bk
End Function

' Begin: drawing starts on the screen not shown: the box kept for it last time cleared
Public Sub Begin()
  If ex1(bk) >= ex0(bk) Then BoxP ex0(bk), ey0(bk), ex1(bk), ey1(bk), 2, Page(bk)
End Sub

' Keep x0, y0, x1, y1: the box about to be drawn on this screen, to clear next time
Public Sub Keep(ByVal x0 As Integer, ByVal y0 As Integer, ByVal x1 As Integer, ByVal y1 As Integer)
  ex0(bk) = x0 : ey0(bk) = y0 : ex1(bk) = x1 : ey1(bk) = y1
End Sub

' Spans y0, y1, colour, tl, tr: lines y0-y1 filled from the left table's x to the right's (a byte
' for each line), on the screen not shown
Public Sub Spans(ByVal y0 As Integer, ByVal y1 As Integer, ByVal c As Integer, ByVal tl As Integer, ByVal tr As Integer)
  SpansP y0, y1, c, tl, tr, Page(bk)
End Sub

' Show: at the frame, the screen just drawn shown; drawing goes to the other
Public Sub Show()
  WaitFrame
  If bk Then NReg &H12, 15 Else NReg &H12, 12
  bk = 1 - bk
End Sub

' GlyphP page, offset, src: a character (8 rows of 1 bit at src) as Layer 2 bytes (white on dark
' blue) at offset in 8K page page
Private Sub GlyphP(ByVal pg As Integer, ByVal off As Integer, ByVal src As Integer)
#asm
            pop hl
            ld a, (hl)
            ld bc, #243B
            ld e, #56
            out (c), e
            inc b
            out (c), a          ; the page in at #C000
            pop hl
            ld e, (hl)
            inc hl
            ld a, (hl)
            or #C0
            ld d, a             ; de: where
            pop hl
            ld a, (hl)
            inc hl
            ld h, (hl)
            ld l, a             ; hl: the font
            ld c, 8
gl_row:     ld b, 8
            ld a, (hl)
            inc hl
            ld (gl_bits), a
gl_px:      ld a, (gl_bits)
            rlca
            ld (gl_bits), a
            ld a, 2             ; dark blue ...
            jr nc, gl_bg
            ld a, #FF           ; ... or white
gl_bg:      ld (de), a
            inc e
            djnz gl_px
            ld a, e             ; the next row: 256 on, back 8
            sub 8
            ld e, a
            inc d
            dec c
            jr nz, gl_row
            ld bc, #243B        ; the screen's page back
            ld a, #56
            out (c), a
            inc b
            ld a, 10
            out (c), a
            ret
gl_bits:    db 0
#endasm
End Sub

' BoxP x0, y0, x1, y1, colour, page: a box filled on the screen whose first page is page
Private Sub BoxP(ByVal x0 As Integer, ByVal y0 As Integer, ByVal x1 As Integer, ByVal y1 As Integer, ByVal c As Integer, ByVal pg As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (bx_x0), a
            pop hl
            ld a, (hl)
            ld (bx_y), a
            pop hl
            ld a, (hl)
            ld (bx_x1), a
            pop hl
            ld a, (hl)
            ld (bx_y1), a
            pop hl
            ld a, (hl)
            ld (bx_c), a
            pop hl
            ld a, (hl)
            ld (bx_pg), a
bx_line:    ld a, (bx_y)        ; the line's page in at #C000
            rlca
            rlca
            rlca
            and 7
            ld e, a
            ld a, (bx_pg)
            add a, e
            ld bc, #243B
            ld e, #56
            out (c), e
            inc b
            out (c), a
            ld a, (bx_y)
            and 31
            or #C0
            ld h, a
            ld a, (bx_x0)
            ld l, a
            ld a, (bx_x1)
            sub l
            inc a
            ld b, a             ; (1-255)
            ld a, (bx_c)
            ld c, a
            ld a, b             ; (8 at a time, the rest first)
            and 7
            jr z, bx_u8
bx_u1:     ld (hl), c
            inc l
            dec a
            jr nz, bx_u1
bx_u8:     srl b
            srl b
            srl b
            jr z, bx_ud
bx_ul:
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            djnz bx_ul
bx_ud:
            ld a, (bx_y1)
            ld e, a
            ld a, (bx_y)
            cp e
            jr z, bx_done
            inc a
            ld (bx_y), a
            jr bx_line
bx_done:    ld bc, #243B
            ld a, #56
            out (c), a
            inc b
            ld a, 10
            out (c), a
            ret
bx_x0:      db 0
bx_y:       db 0
bx_x1:      db 0
bx_y1:      db 0
bx_c:       db 0
bx_pg:      db 0
#endasm
End Sub

Private Sub SpansP(ByVal y0 As Integer, ByVal y1 As Integer, ByVal c As Integer, ByVal tl As Integer, ByVal tr As Integer, ByVal pg As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (sz_y), a
            pop hl
            ld a, (hl)
            ld (sz_y1), a
            pop hl
            ld a, (hl)
            ld (sz_c), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (sz_tl), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (sz_tr), de
            pop hl
            ld a, (hl)
            ld (sz_pg), a
sz_line:    ld a, (sz_y)        ; the line's page in at #C000
            rlca
            rlca
            rlca
            and 7
            ld e, a
            ld a, (sz_pg)
            add a, e
            ld bc, #243B
            ld e, #56
            out (c), e
            inc b
            out (c), a
            ld a, (sz_y)
            ld e, a
            ld d, 0
            ld hl, (sz_tl)
            add hl, de
            ld b, (hl)          ; b: left x
            ld hl, (sz_tr)
            add hl, de
            ld c, (hl)          ; c: right x
            ld a, c
            cp b
            jr c, sz_skip       ; (left past right: nothing)
sz_ok:      ld a, e
            and 31
            or #C0
            ld h, a
            ld l, b
            ld a, c
            sub b
            inc a
            ld b, a             ; (1-255)
            ld a, (sz_c)
            ld c, a
            ld a, b             ; (8 at a time, the rest first)
            and 7
            jr z, sz_u8
sz_u1:     ld (hl), c
            inc l
            dec a
            jr nz, sz_u1
sz_u8:     srl b
            srl b
            srl b
            jr z, sz_ud
sz_ul:
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            ld (hl), c
            inc l
            djnz sz_ul
sz_ud:
sz_skip:    ld a, (sz_y1)
            ld e, a
            ld a, (sz_y)
            cp e
            jr z, sz_done
            inc a
            ld (sz_y), a
            jr sz_line
sz_done:    ld bc, #243B
            ld a, #56
            out (c), a
            inc b
            ld a, 10
            out (c), a
            ret
sz_y:       db 0
sz_y1:      db 0
sz_c:       db 0
sz_pg:      db 0
sz_tl:      dw 0
sz_tr:      dw 0
#endasm
End Sub

' ---- hit boxes and collisions (JSprites' hb / collide), in software: HitBox n, x, y, w, h - the box
' collisions use for sprite n, offset from its top left (w 0: the whole 16 x 16 again); Hit(n, m):
' do the two shown sprites' boxes touch
Private hx(127) As Byte, hy(127) As Byte, hw(127) As Byte, hh(127) As Byte      ' <--- CHANGED (were 15)
Public Sub HitBox(ByVal n As Integer, ByVal x As Integer, ByVal y As Integer, ByVal w As Integer, ByVal h As Integer)
  hx(n) = x : hy(n) = y : hw(n) = w : hh(n) = h
End Sub
Public Function Hit(ByVal n As Integer, ByVal m As Integer) As Integer
  Dim ax0 As Integer, ay0 As Integer, ax1 As Integer, ay1 As Integer
  Dim bx0 As Integer, by0 As Integer, bx1 As Integer, by1 As Integer
  Hit = 0
  If son(n) = 0 Or son(m) = 0 Or n = m Then Exit Function
  If hw(n) Then
    ax0 = sx(n) + hx(n) : ay0 = sy(n) + hy(n) : ax1 = ax0 + hw(n) : ay1 = ay0 + hh(n)
  Else
    ax0 = sx(n) : ay0 = sy(n) : ax1 = ax0 + 16 : ay1 = ay0 + 16
  End If
  If hw(m) Then
    bx0 = sx(m) + hx(m) : by0 = sy(m) + hy(m) : bx1 = bx0 + hw(m) : by1 = by0 + hh(m)
  Else
    bx0 = sx(m) : by0 = sy(m) : bx1 = bx0 + 16 : by1 = by0 + 16
  End If
  If ax0 < bx1 And bx0 < ax1 And ay0 < by1 And by0 < ay1 Then Hit = 1
End Function
