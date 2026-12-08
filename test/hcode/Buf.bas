' Option HighCode with Option Buffer at an address under the window (cpcfw): the code below #4000
' must stop under the buffer (#3F80, 128 bytes). Twenty procedures of 1000 bytes of code each fill
' the low part and run on to #C000; the buffer is then filled with "jr $" (#18, #FE) as a file read
' or Memory.Copy would fill it with data, and every procedure is run. Code left in #3F80-#3FFF hangs
' (20261208-6: it was - CyborgOS's C0 build stopped at its first file read).
Option Deprecated
Option Memory Reserved &H4000, &H4000
Option HighCode
Option Buffer &H3F80, 128
Dim t As Integer, i As Integer
For i = 0 To 126 Step 2
  Poke &H3F80 + i, &H18
  Poke &H3F81 + i, &HFE
Next
F1
F2
F3
F4
F5
F6
F7
F8
F9
F10
F11
F12
F13
F14
F15
F16
F17
F18
F19
F20
Print "sum "; t
Sub F1()
#asm
            ds 1000, 0
#endasm
  t = t + 1
End Sub
Sub F2()
#asm
            ds 1000, 0
#endasm
  t = t + 2
End Sub
Sub F3()
#asm
            ds 1000, 0
#endasm
  t = t + 3
End Sub
Sub F4()
#asm
            ds 1000, 0
#endasm
  t = t + 4
End Sub
Sub F5()
#asm
            ds 1000, 0
#endasm
  t = t + 5
End Sub
Sub F6()
#asm
            ds 1000, 0
#endasm
  t = t + 6
End Sub
Sub F7()
#asm
            ds 1000, 0
#endasm
  t = t + 7
End Sub
Sub F8()
#asm
            ds 1000, 0
#endasm
  t = t + 8
End Sub
Sub F9()
#asm
            ds 1000, 0
#endasm
  t = t + 9
End Sub
Sub F10()
#asm
            ds 1000, 0
#endasm
  t = t + 10
End Sub
Sub F11()
#asm
            ds 1000, 0
#endasm
  t = t + 11
End Sub
Sub F12()
#asm
            ds 1000, 0
#endasm
  t = t + 12
End Sub
Sub F13()
#asm
            ds 1000, 0
#endasm
  t = t + 13
End Sub
Sub F14()
#asm
            ds 1000, 0
#endasm
  t = t + 14
End Sub
Sub F15()
#asm
            ds 1000, 0
#endasm
  t = t + 15
End Sub
Sub F16()
#asm
            ds 1000, 0
#endasm
  t = t + 16
End Sub
Sub F17()
#asm
            ds 1000, 0
#endasm
  t = t + 17
End Sub
Sub F18()
#asm
            ds 1000, 0
#endasm
  t = t + 18
End Sub
Sub F19()
#asm
            ds 1000, 0
#endasm
  t = t + 19
End Sub
Sub F20()
#asm
            ds 1000, 0
#endasm
  t = t + 20
End Sub
