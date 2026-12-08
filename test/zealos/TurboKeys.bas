' TurboKeys.bas - Turbo: keys pressed and let go while the program is busy and asks for none
' (the keyboard sends each scan code once: a waiting one is taken at every branch)
Option Turbo
Dim i As Integer, j As Integer, n As Integer
Print "go"
For i = 1 To 400
  For j = 1 To 300
    n = n + j
  Next
Next
Print "a"; Keys.Down(Keys.KeyA); " d"; Keys.Down(Keys.KeyD); " end"
