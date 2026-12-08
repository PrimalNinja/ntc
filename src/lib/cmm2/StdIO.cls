' StdIO - the console: screen (or stream) and keyboard. NTC platform class: Colour Maximite 2 (ARM): the console is MMBasic's own (the screen and the serial console, as PRINT writes), the keys come through the firmware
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
Public Const CanInput = True         ' the keyboard (the cursor keys are &HF0-&HF3: up, down, left, right)
Public Const CanPoll = True         ' GetKey / Inkey look without waiting
Public Const CanColour = False        ' pen / paper colours (not yet)
Public Const Glyphs = False         ' the text is in MMBasic's font
Public Const Rows = 50            ' text rows in MMBasic's 800 x 600 mode with its 8 x 12 font (Rows() below: as the machine is set)

' ---- output
Public Sub PutChar(ByVal c As Integer)
#asm
            POP r4
            ldrh r0, [r4]
            cmp r0, #13
            beq nl
            bl ntc_plat_putc
            b done
nl:
            bl ntc_plat_newline
done:
#endasm
End Sub

Public Sub PutStr(ByVal s As String)
#asm
            POP r4
            b ntc_printbuf
#endasm
End Sub

Public Sub PutInt(ByVal n As Integer)
#asm
            b kw_printint
#endasm
End Sub

Public Sub NewLine()
#asm
            b kw_printnl
#endasm
End Sub

Public Sub Tab(ByVal col As Integer)
#asm
            b kw_printtab
#endasm
End Sub

' ---- input
Public Function GetChar() As Integer
#asm
            POP r4
            bl ntc_plat_getkey
            and r0, r0, #0xFF
            strh r0, [r4]
#endasm
End Function

Public Function GetKey() As Integer
#asm
            b kw_inkey
#endasm
End Function

Public Sub GetLine(s As String)
#asm
            b kw_inputstr
#endasm
End Sub

' ---- screen
Public Sub Cls()
#asm
            b kw_cls
#endasm
End Sub

Public Sub Locate(ByVal x As Integer, ByVal y As Integer)
#asm
            b kw_locatevv
#endasm
End Sub

Public Sub Mode(ByVal m As Integer)
#asm
            b kw_modev
#endasm
End Sub

Public Function Cols() As Integer
#asm
            POP r4
            ldr r3, =ntc_scols
            ldrb r0, [r3]
            strh r0, [r4]
#endasm
End Function

Public Function Column() As Integer
#asm
            POP r4                  ; 1 based, like Locate
            ldr r3, =ntc_curx
            ldrb r0, [r3]
            add r0, r0, #1
            strh r0, [r4]
#endasm
End Function

Public Function Row() As Integer
#asm
            POP r4
            ldr r3, =ntc_cury
            ldrb r0, [r3]
            add r0, r0, #1
            strh r0, [r4]
#endasm
End Function
