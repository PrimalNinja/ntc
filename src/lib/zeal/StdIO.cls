' StdIO - the console: screen (or stream) and keyboard. NTC platform class: Zeal 8-bit Computer (the video board's text mode)
'
' Print, Input, Inkey, Inkey$, Cls, Locate and Mode use the same routines, so these
' methods and the BASIC statements can be mixed. Each method's body is only #asm, so it is
' a keyword: StdIO.PutStr s compiles to one thread word plus the argument, no procedure call.
'
' Your own StdIO class: put a StdIO.cls in the project and it replaces this one, and the
' console statements (Print, Input, Inkey, Inkey$, Cls, Locate, Mode) then call its methods:
' PutStr, PutChar, NewLine, Tab, GetLine, GetKey, Cls, Locate, Mode. Copy this file to start.

' ---- what this console can do (constants, worked out when compiling)
Public Const CanPosition = True      ' Locate and the cursor position work
Public Const CanClear = True       ' Cls clears (else it starts a new line)
Public Const CanInput = True         ' there is a keyboard
Public Const CanPoll = True         ' GetKey / Inkey look without waiting
Public Const CanColour = True         ' Colour sets the pen and paper of what is printed next
Public Const Glyphs = False        ' the video board draws the text (its own font)
Public Const Rows = 40            ' text rows in Mode 2 (20 in Mode 0 and 1), 0 = a stream with no bottom edge

' ---- output
Public Sub PutChar(ByVal c As Integer)
#asm
            pop hl
            ld a, (hl)
            ld ix, ntc_next
            cp 13
            jp z, ntc_plat_newline
            jp ntc_plat_putc
#endasm
End Sub

Public Sub PutStr(ByVal s As String)
#asm
            pop hl
            ld (ntc_sptr), hl
            jp ntc_printbuf
#endasm
End Sub

Public Sub PutInt(ByVal n As Integer)
#asm
            jp kw_printint
#endasm
End Sub

Public Sub NewLine()
#asm
            ld ix, ntc_next
            jp ntc_plat_newline
#endasm
End Sub

Public Sub Tab(ByVal col As Integer)
#asm
            jp kw_printtab
#endasm
End Sub

' ---- input
Public Function GetChar() As Integer
#asm
            pop hl              ; the result
            ld (ntc_ivar), hl
            ld ix, got
            jp ntc_plat_getkey
got:
            ld hl, (ntc_ivar)
            ld (hl), a
            inc hl
            ld (hl), 0
#endasm
End Function

Public Function GetKey() As Integer
#asm
            jp kw_inkey
#endasm
End Function

Public Sub GetLine(s As String)
#asm
            jp kw_inputstr
#endasm
End Sub

' ---- screen
Public Sub Cls()
#asm
            jp kw_cls
#endasm
End Sub

Public Sub Locate(ByVal x As Integer, ByVal y As Integer)
#asm
            jp kw_locatevv
#endasm
End Sub

Public Sub Mode(ByVal m As Integer)
#asm
            jp kw_modev
#endasm
End Sub

Public Function Cols() As Integer
#asm
            pop hl
            ld a, (ntc_scols)
            ld (hl), a
            inc hl
            ld (hl), 0
#endasm
End Function

Public Function Column() As Integer
#asm
            pop hl              ; 1 based, like Locate
            ld a, (ntc_curx)
            inc a
            ld (hl), a
            inc hl
            ld (hl), 0
#endasm
End Function

Public Function Row() As Integer
#asm
            pop hl
            ld a, (ntc_cury)
            inc a
            ld (hl), a
            inc hl
            ld (hl), 0
#endasm
End Function

' RowCount(): the text rows in this mode (40, or 20 in Mode 0 and 1)
Public Function RowCount() As Integer
#asm
            pop hl
            ld a, (ntc_srows)
            ld (hl), a
            inc hl
            ld (hl), 0
#endasm
End Function

' Colour pen, paper: the colours of what is printed from now on, 0-15 each (the video
' board's text palette: 0 black, 1 dark blue, 2 dark green, 3 dark cyan, 4 dark red,
' 5 dark magenta, 6 brown, 7 light grey, 8 dark grey, 9 blue, 10 green, 11 cyan, 12 red,
' 13 magenta, 14 yellow, 15 white). What is on the screen already keeps its colours
Public Sub Colour(ByVal pen As Integer, ByVal paper As Integer)
#asm
            pop hl
            ld a, (hl)              ; pen
            and 15
            ld c, a
            pop hl
            ld a, (hl)              ; paper
            add a, a
            add a, a
            add a, a
            add a, a
            or c
            ld c, a
            xor a
            out (#8E), a
            ld a, c
            out (#A5), a
#endasm
End Sub
