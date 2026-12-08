' the zeal platform's screen (test/zealregress.sh): Mode 1's 40 x 20 - its scroll, Locate
Dim i As Integer
Mode 1
Print "cols"; StdIO.Cols(); " rows"; StdIO.RowCount()
For i = 1 To 25
    Print "row"; i
Next i
Locate 30, 2 : Print "forty wide!"
Locate 1, 20 : Print "last";
End
