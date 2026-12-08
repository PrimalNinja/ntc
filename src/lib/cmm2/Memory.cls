' Memory - the Colour Maximite 2's memory for the program, handed out in blocks. NTC platform class: Colour Maximite 2
'
' The firmware gives a program an area of its own (8 MB on a second generation machine). NTC's
' code, variables and arrays take the start of it and the stack its last 64K; what is between is
' free, and this class hands it out.
' A block is a Long address for #asm (not Peek / Poke: those reach the variables' 64K). Blocks
' are not given back: take what the program needs once, at its start.
'   buf = Memory.Alloc(98304)          ' 0: there is not that much left
'   If Memory.Free() < 200000 Then ...
Option Explicit

' Alloc(bytes): a block (its address, an 8 byte edge), or 0
Public Function Alloc(ByVal bytes As Long) As Long
#asm
            POP r4
            ldr r0, [r4]
            bl ntc_cm_alloc
            POP r5
            str r0, [r5]
#endasm
End Function

' Free(): the bytes left
Public Function Free() As Long
#asm
            bl ntc_cm_left
            POP r5
            str r0, [r5]
#endasm
End Function
