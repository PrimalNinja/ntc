' System - what this machine is. NTC platform class: Colour Maximite 2 (ARM, a program for MMBasic's RUN)
' The same members on every platform; 0 / False = not on this machine.

Public Const Platform = "CMM2"
Public Const CpuClock = 480000          ' kHz (a 480 MHz Cortex-M7), 0 = not known
Public Const TicksPerSecond = 60        ' Ticks rate: 60 a second, from the firmware's clock
Public Const FrameRate = 60             ' screen frames a second (most of MMBasic's modes)
Public Const HasInterrupts = True       ' the firmware's interrupts run all the time (the thread is not the stack)
Public Const HasHook = False            ' the Interrupt statement works (not yet on this platform)
Public Const HasScreen = True           ' a screen with rows and columns (not a stream)
Public Const HasKeyboard = True         ' the keyboard, through the firmware
Public Const MaxHandles = 0             ' file handles (no file class yet)

' the tick count (the same as Ticks): 60ths of a second since the start
Public Function Ticks() As Integer
#asm
            POP r4
            bl ntc_plat_ticks
            strh r0, [r4]
#endasm
End Function

' Command(name): a ROM's command (|NAME) - only on the CPC firmware platforms (cpcfw, cpcmin)
Public Function Command(ByVal name As String) As Integer
    Command = -1
End Function

' HasCapability(name): True (-1) when this platform can do it, else False (0). The names:
' COMMANDLINE, SCREEN, KEYBOARD, CLOCK (Ticks counts), HOOK (the Interrupt statement),
' INTERRUPTCLASSES (Option Class Interrupt), PAGES, FILES, ROMCOMMANDS, OVERLAYS
Public Function HasCapability(ByVal name As String) As Integer
#asm
            POP r4
            POP r5
            ldr r6, =caps
            b ntc_capfind
caps:
            .asciz "SCREEN"
            .balign 2
            .short -1
            .asciz "CLOCK"
            .balign 2
            .short -1
            .asciz "KEYBOARD"
            .balign 2
            .short -1
            .byte 0
            .balign 2
#endasm
End Function

' CommandLine(): what was typed after the program's name - "" here
Public Function CommandLine() As String
    CommandLine = ""
End Function
