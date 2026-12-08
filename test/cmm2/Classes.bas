' Colour Maximite 2: the Memory and Keys classes (cmm2regress.sh: the runner holds Z and Shift down)
Option Explicit
Dim a As Long, b As Long, f As Long, k As Integer
f = Memory.Free()
a = Memory.Alloc(100000)
b = Memory.Alloc(40)
If a <> 0 And b = a + 100000 And Memory.Free() = f - 100040 Then Print "mem ok" Else Print "mem BAD"
If Memory.Alloc(16000000) = 0 Then Print "none ok" Else Print "none BAD"
If Keys.Down(Keys.KeyZ) And Not Keys.Down(Keys.KeyQ) Then Print "key ok" Else Print "key BAD"
If Keys.Down(Keys.KeyShift) And Not Keys.Down(Keys.KeyControl) Then Print "shift ok" Else Print "shift BAD"
Print "key?"
Do
  k = Inkey
Loop Until k <> 0
Print "key"; k
Print "end"
End
