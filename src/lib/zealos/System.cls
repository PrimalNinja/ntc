' System - what this machine is. NTC platform class: Zeal 8-bit OS (a program the OS runs)
' The same members on every platform; 0 / False = not on this machine.

Public Const Platform = "ZEALOS"
Public Const CpuClock = 10000          ' kHz, 0 = not known
Public Const TicksPerSecond = 60          ' Ticks rate, 0 = no clock (the video board's frame interrupt: 59.6 a second)
Public Const FrameRate = 60              ' screen frames a second, 0 = not known
Public Const HasInterrupts = True       ' normal mode lets interrupts in
Public Const HasHook = True             ' the Interrupt statement works
Public Const HasScreen = True           ' a screen with rows and columns (not a stream)
Public Const HasKeyboard = True
Public Const MaxHandles = 14            ' file handles (the OS's 16 less its screen and keyboard)

' the tick count (the same as Ticks)
Public Function Ticks() As Integer
#asm
            pop hl
            ld (ntc_ivar), hl
            ld ix, got
            jp ntc_plat_ticks
got:
            ex de, hl
            ld hl, (ntc_ivar)
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' Command(name): a ROM's command - only on the CPC firmware platforms (cpcfw, cpcmin)
Public Function Command(ByVal name As String) As Integer
    Command = -1
End Function

' HasCapability(name): True (-1) when this platform can do it, else False (0). The names:
' COMMANDLINE (System.CommandLine has the command tail), SCREEN (rows and columns, not a
' stream), KEYBOARD, CLOCK (Ticks counts), HOOK (the Interrupt statement), INTERRUPTCLASSES
' (Option Class Interrupt), PAGES (RAM pages with Option Memory Heap Pages), FILES
' (FileSystem Load / Save ...), ROMCOMMANDS (System.Command), OVERLAYS (Option Class Overlay)
Public Function HasCapability(ByVal name As String) As Integer
#asm
            pop hl
            pop de
            ld bc, caps
            jp ntc_capfind
caps:
            db "SCREEN", 0
            dw -1
            db "KEYBOARD", 0
            dw -1
            db "CLOCK", 0
            dw -1
            db "HOOK", 0
            dw -1
            db "INTERRUPTCLASSES", 0
            dw -1
            db "FILES", 0
            dw -1
            db "COMMANDLINE", 0
            dw -1
            db 0
#endasm
End Function

' CommandLine(): what was typed after the program's name at the OS's prompt (120 characters
' at most), "" when nothing was
Public Function CommandLine() As String
    Dim s As String, i As Integer, n As Integer
    s = ""
    n = ArgAt(0)
    For i = 1 To n
        s = s + Chr$(ArgAt(i))
    Next
    CommandLine = s
End Function

' ArgAt(i): the command line as the platform kept it at the start - 0 its length, 1 on its characters
Private Function ArgAt(ByVal i As Integer) As Integer
#asm
            ld hl, ({i})
            ld de, zo_argn
            add hl, de
            ld l, (hl)
            ld h, 0
            ld ({result}), hl
#endasm
End Function

' Page(n): the MMU page in the Z80's page 0-3 now (0 #0000-#3FFF ... 3 #C000-#FFFF: ports
' #F0-#F3 read back - the top 8 bits of a 22 bit address: &H00-&H1F the ROM, &H20-&H3F the
' RAM, &H40 on the video board's memory); -1 for any other number
Public Function Page(ByVal n As Integer) As Integer
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            pop hl
            ld a, d
            or a
            jr nz, bad
            ld a, e
            cp 4
            jr nc, bad
            rrca
            rrca                    ; the page number goes in the address's top two bits
            ld b, a
            ld c, #F0
            in a, (c)
            ld (hl), a
            inc hl
            ld (hl), 0
            jr done
bad:
            ld (hl), #FF
            inc hl
            ld (hl), #FF
done:
#endasm
End Function
