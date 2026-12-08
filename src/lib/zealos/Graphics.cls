' Graphics - drawing on the Zeal Video Board's bitmap: 320 x 200, a byte a dot (256 colours, the
' board's palette). NTC platform class: Zeal 8-bit OS (the Zeal 8-bit Computer). The board shows text or the bitmap,
' not both: the first thing drawn puts it in its bitmap mode (the bitmap cleared), and Mode puts
' the text back. The bitmap is in the board's own memory, so each dot puts its 16K in the Z80's
' page 1 for the one byte and what was there back (interrupts are off: SP is the thread). Pen 0 draws
' nothing; a dot is the byte there XORed with the pen (1-255: the palette's colour).
' Lines are XORed: drawing a line again takes it off and leaves what was under it. The same
' methods as the CPC's class, so programs carry over. One screen: DoubleBuffer, Flip and
' CopyText do nothing, Back() is 0. Made by tools/graphics/gen.js: change it there.
Option Explicit

Private m_pen As Integer, m_penset As Integer, m_noclip As Integer, m_on As Integer

' the screen made ready (before the first dot)
Private Sub Start()
  m_on = 1
  If m_penset = 0 Then
    m_pen = 1
  End If
  Clear
End Sub

' one dot XORed with the pen (x and y on the screen)
Private Sub Dot(ByVal x As Integer, ByVal y As Integer)
  If m_pen = 0 Then
    Exit Sub
  End If
  Tog y * 320 + x, m_pen
End Sub

' the board into its 320 x 200 bitmap mode, the bitmap all 0, colour 1 white
Private Sub Clear()
#asm
            ld bc, #40F1            ; what is in page 1 now (read back: the page's number in the address's top bits)
            in e, (c)
            ld a, #40               ; the palette (the board's memory + #0E00): colour 0 black, colour 1 white
            out (#F1), a
            ld hl, #4E00
            xor a
            ld (hl), a
            inc hl
            ld (hl), a
            inc hl
            dec a
            ld (hl), a
            inc hl
            ld (hl), a
            ld d, #44               ; the bitmap: the board's memory + #10000, four 16K parts
gzc_part:
            ld a, d
            out (#F1), a
            ld hl, #4000
gzc_zero:
            ld (hl), 0
            inc l
            jr nz, gzc_zero
            inc h
            bit 7, h
            jr z, gzc_zero
            inc d
            ld a, d
            cp #48
            jr nz, gzc_part
            ld a, e
            out (#F1), a
            ld a, 3                 ; mode 3: the bitmap, 320 x 200
            out (#9C), a
#endasm
End Sub

' the bitmap's byte a (0-63999) XORed with m
Private Sub Tog(ByVal a As Integer, ByVal m As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            pop hl
            ld l, (hl)
            ld bc, #40F1            ; what is in page 1 now
            in h, (c)
            ld a, d                 ; the 16K part the byte is in
            rlca
            rlca
            and 3
            add a, #44
            out (#F1), a
            ld a, d
            and #3F
            or #40
            ld d, a
            ld a, (de)
            xor l
            ld (de), a
            ld a, h
            out (#F1), a
#endasm
End Sub

' Line x0, y0, x1, y1: a line in the pen (XOR), in pixels
Public Sub Line(ByVal x0 As Integer, ByVal y0 As Integer, ByVal x1 As Integer, ByVal y1 As Integer)
  Dim x As Integer, y As Integer, dx As Integer, dy As Integer, sx As Integer, sy As Integer
  Dim e As Integer, e2 As Integer, n As Integer
  If m_on = 0 Then
    Start
  End If
  If m_noclip = 0 Then
    If x0 < 0 Or x1 < 0 Or y0 < 0 Or y1 < 0 Then
      Exit Sub
    End If
    If x0 >= 320 Or x1 >= 320 Or y0 >= 200 Or y1 >= 200 Then
      Exit Sub
    End If
  End If
  x = x0
  y = y0
  dx = x1 - x0
  sx = 1
  If dx < 0 Then
    dx = 0 - dx
    sx = -1
  End If
  dy = y1 - y0
  sy = 1
  If dy < 0 Then
    dy = 0 - dy
    sy = -1
  End If
  n = dx
  If dy > dx Then
    n = dy
  End If
  e = dx - dy
  Do
    Dot x, y
    If n = 0 Then
      Exit Do
    End If
    n = n - 1
    e2 = e + e
    If e2 > 0 - dy Then
      e = e - dy
      x = x + sx
    End If
    If e2 < dx Then
      e = e + dx
      y = y + sy
    End If
  Loop
End Sub

' Plot x, y: one pixel in the pen (XOR)
Public Sub Plot(ByVal x As Integer, ByVal y As Integer)
  Line x, y, x, y
End Sub

' Pen p: the pen lines are drawn in (0 = none, 1-255 = the palette's colour)
Public Sub Pen(ByVal p As Integer)
  m_pen = p
  m_penset = 1
End Sub

' Clip on: on (the default) a line with an end off the screen isn't drawn; off: no checks
' (the program keeps every point on the screen, or it writes over memory)
Public Sub Clip(ByVal on As Integer)
  m_noclip = 0
  If on = 0 Then
    m_noclip = 1
  End If
End Sub

' DoubleBuffer on: nothing here (one screen)
Public Sub DoubleBuffer(ByVal on As Integer)
End Sub

' Flip: nothing here (one screen)
Public Sub Flip()
End Sub

' CopyText rows: nothing here (one screen)
Public Sub CopyText(ByVal rows As Integer)
End Sub

' Width(): the width in pixels
Public Function Width() As Integer
  Width = 320
End Function

' Height(): the height in pixels
Public Function Height() As Integer
  Height = 200
End Function

' Back(): the buffer drawn on now: always 0
Public Function Back() As Integer
  Back = 0
End Function

' Buffering(): True while double buffering is on: never
Public Function Buffering() As Integer
  Buffering = 0
End Function
