' tree_big.bas - Tree with the program's own sizes (#Const TREE_NODES / TREE_DEPTH): 951 nodes,
' node numbers above 255, a chain 251 deep. test/regress.sh. (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
#Const TREE_NODES = 1000
#Const TREE_DEPTH = 800
Option Explicit
Dim i As Integer, n As Integer, c As Integer, last As Integer
Tree.Clear
n = Tree.Add(0, 1, 1)
For i = 2 To 700
  n = Tree.Add(1, 1, i)
Next
last = Tree.Add(n, 1, 9999)
For i = 1 To 250
  last = Tree.Add(last, 1, 5000 + i)
Next
Tree.SetGate 400, 0
Print "TREEBIG count"; Tree.Count();
Tree.Start 1
c = 0
Do
  n = Tree.Visit()
  If n = 0 Then Exit Do
  c = c + 1
  last = Tree.Action(n)
Loop
Print " visited"; c; " last"; last
