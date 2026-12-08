' Loader - loads a file from where the program was run. NTC platform class: Zeal 8-bit OS
'
' One method, Load, and nothing else: no Save, no open files, no drives or folders to choose.
' It is for a program that only reads its own data files, and costs a fraction of FileSystem.
' The file comes from the OS's current folder ("NAME.EXT" - type cd to the program's folder
' before running it), or from where a full path says ("H:/GAME/NAME.EXT"). The OS's own calls:
' open, read (a 16K page of memory at a time), close. All of it is assembly (no String or Long
' code is linked). The file may be any length that fits maxlen. The same numbers as
' FileSystem.Load.
' © 2026 Cyborg Unicorn Pty Ltd - MIT License

' ---- what Load answers when it isn't a length (FileSystem's numbers)
Public Const OK = 0
Public Const NotSupported = -1    ' this platform can't
Public Const NotFound = -2
Public Const BadName = -4
Public Const TooBig = -8          ' the file holds more than maxlen: nothing is loaded
Public Const Failed = -9

' Load(name, address, maxlen): the file into memory. Its length, or a status
Public Function Load(ByVal name As String, ByVal addr As Integer, ByVal maxlen As Integer) As Integer
#asm
            pop hl
            ld (ld_nm), hl
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (ld_ad), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (ld_mx), de
            pop hl
            ld (ld_rs), hl
            jp ld_go
#endasm
End Function
