' the zeal platform's screen (test/zealregress.sh): 80 x 40, a full line, the scroll (the row that
' comes round is blanked), Locate
Dim i As Integer
Print "cols"; StdIO.Cols(); " rows"; StdIO.RowCount()
Print String$(80, "=");
Print "after the full line"
For i = 1 To 50
    Print "line"; i; Tab(70); "right"
Next i
Locate 78, 3 : Print "X"
Locate 1, 40
Print "end";
End
