' const_def.bas - a Const takes a #Const's value (and sizes an array). test/regress.sh.
' (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
#Const ROOMS = 300
Option Explicit
Const N = ROOMS
Const M = ROOMS * 2 + 1
Dim a(N) As Integer
a(N) = 7
Print "CONSTDEF"; N; M; a(300); UBound(a)
