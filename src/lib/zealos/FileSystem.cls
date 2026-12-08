' FileSystem - files. NTC platform class: Zeal 8-bit OS (the OS's file calls)
'
' What it can do: Capability("NAME") - the value, or 0 (False) when this platform hasn't
' got it: LOAD, SAVE, SEQUENTIAL, RANDOMACCESS, DELETE, EXISTS, SIZE, MULTIPLE, VOLUMES,
' FOLDERS (True), MAXOPEN (14: the OS's 16 less its screen and keyboard), RECORDSIZE (1).
' Not there: RENAME (the OS has no call for it). Every platform's FileSystem has the same
' methods; one the platform can't do returns NotSupported.
'
' Results: 0 or more = done (a count, a handle, a byte), negative = the status below.
' Names are the OS's paths: "NAME.EXT" (in the current folder), "B:/GAMES/NAME.EXT" - a disk's
' letter, folders with "/"; a name is 16 characters at most, a path 128. Files have exact
' lengths (no ^Z padding); text lines end with LF.
' A handle is the OS's own number for the open file (2 and up).

' ---- status
Public Const OK = 0
Public Const NotSupported = -1    ' this platform can't
Public Const NotFound = -2
Public Const Full = -3            ' disk or directory full, or a write failed
Public Const BadName = -4
Public Const NoHandle = -5        ' the OS has no more to give
Public Const BadHandle = -6
Public Const EndOfFile = -7
Public Const TooBig = -8          ' Load: the file holds more than maxlen
Public Const Failed = -9
Public Const AlreadyExists = -10
Public Const BadMode = -11        ' Open: mode not 1-4; writing to a file open for reading

' ---- Open modes
Public Const ForRead = 1          ' the file must be there
Public Const ForWrite = 2         ' a new file (an old one of that name is emptied)
Public Const ForUpdate = 3        ' read and write, Seek anywhere (made if not there)
Public Const ForReadRaw = 4       ' as ForRead here: a file is its bytes, nothing else

Private rbc As Integer, rde As Integer, ssp As Integer
Private nm(131) As Byte           ' a path for the OS (ends with 0)
Private st(31) As Byte            ' the OS's stat: flags, the size (4 bytes), the date (8), the name (16)
Private one(1) As Byte

' Sys(call, dev, de, bc, a): an OS call (RST 8): its answer (0 done; Open: the handle, or
' 256 - the error). BC and DE as the OS left them are in rbc, rde
Private Function Sys(ByVal fn As Integer, ByVal dev As Integer, ByVal pde As Integer, ByVal pbc As Integer, ByVal pa As Integer) As Integer
#asm
            ld ({ssp}), sp          ; (the real stack: SP is the thread)
            ld sp, (ntc_csp)
            ld a, ({dev})
            ld h, a
            ld a, ({fn})
            ld l, a
            ld de, ({pde})
            ld bc, ({pbc})
            ld a, ({pa})
            call zo_sys
            ld ({rbc}), bc
            ld ({rde}), de
            ld l, a
            ld h, 0
            ld ({result}), hl
            ld sp, ({ssp})
#endasm
End Function

' the OS's error as a status
Private Function Status(ByVal e As Integer) As Integer
  Select Case e
    Case 0: Status = OK
    Case 4, 23, 24: Status = NotFound
    Case 10, 11, 14: Status = BadName
    Case 15: Status = AlreadyExists
    Case 13: Status = BadHandle
    Case 19: Status = BadMode
    Case 20, 21: Status = NoHandle
    Case 22: Status = Full
    Case 2, 3: Status = NotSupported
    Case Else: Status = Failed
  End Select
End Function

' the path into nm, with its 0. False when it is too long
Private Function SetName(ByVal s As String) As Integer
  Dim i As Integer, n As Integer
  n = Len(s)
  If n = 0 Or n > 128 Then SetName = False : Exit Function
  For i = 1 To n
    nm(i - 1) = Asc(Mid$(s, i, 1))
  Next
  nm(n) = 0
  SetName = True
End Function

' Capability("NAME"): the value, or 0 when this platform hasn't got it
Public Function Capability(ByVal name As String) As Integer
  Select Case UCase$(name)
    Case "LOAD", "SAVE", "SEQUENTIAL", "RANDOMACCESS", "DELETE", "EXISTS", "SIZE", "MULTIPLE", "VOLUMES", "FOLDERS"
      Capability = True
    Case "MAXOPEN"
      Capability = 14
    Case "RECORDSIZE"
      Capability = 1
    Case Else
      Capability = 0
  End Select
End Function

' n bytes between the file and memory: the OS takes a buffer within one 16K page, so the
' bytes go a page's part at a time. fn: 0 read, 1 write. Bytes done, or a status
Private Function Xfer(ByVal fn As Integer, ByVal h As Integer, ByVal addr As Integer, ByVal count As Integer) As Integer
  Dim done As Integer, part As Integer, e As Integer, left As Long
  left = count
  If left < 0 Then left = left + 65536
  done = 0
  Do While left > 0
    part = 16384 - (addr And 16383)
    If part > left Then part = left
    e = Sys(fn, h, addr, part, 0)
    If e <> 0 Then Xfer = Status(e) : Exit Function
    If rbc = 0 Then Exit Do                     ' (the end of the file; a full disk)
    done = done + rbc
    addr = addr + rbc
    left = left - rbc
    If rbc < part And fn = 0 Then Exit Do
  Loop
  Xfer = done
End Function

' ---- whole files

' Load(name, address, maxlen): the file into memory. Bytes loaded, or a status
Public Function Load(ByVal name As String, ByVal addr As Integer, ByVal maxlen As Integer) As Integer
  Dim h As Integer, n As Integer, z As Long, m As Long
  If Not SetName(name) Then Load = BadName : Exit Function
  h = Sys(2, 0, 0, VarPtr(nm), 0)               ' open, to read
  If h > 127 Then Load = Status(256 - h) : Exit Function
  n = Sys(4, h, VarPtr(st), 0, 0)               ' its size
  z = st(1) + st(2) * 256& + st(3) * 65536&
  m = maxlen
  If m < 0 Then m = m + 65536
  If n <> 0 Or st(4) <> 0 Or z > m Then n = Sys(3, h, 0, 0, 0) : Load = TooBig : Exit Function
  n = Xfer(0, h, addr, maxlen)
  h = Sys(3, h, 0, 0, 0)
  Load = n
End Function

' Save(name, address, length): a new file with those bytes. OK or a status
Public Function Save(ByVal name As String, ByVal addr As Integer, ByVal length As Integer) As Integer
  Dim h As Integer, n As Integer
  If Not SetName(name) Then Save = BadName : Exit Function
  h = Sys(2, 21, 0, VarPtr(nm), 0)              ' open: to write, made if not there, emptied
  If h > 127 Then Save = Status(256 - h) : Exit Function
  n = Xfer(1, h, addr, length)
  h = Sys(3, h, 0, 0, 0)
  If n < 0 And n > -12 Then Save = n : Exit Function
  If n <> length Then Save = Full : Exit Function
  Save = OK
End Function

Public Function Delete(ByVal name As String) As Integer
  If Not SetName(name) Then Delete = BadName : Exit Function
  Delete = Status(Sys(13, 0, VarPtr(nm), 0, 0))
End Function

Public Function Exists(ByVal name As String) As Integer
  If Not SetName(name) Then Exists = False : Exit Function
  Exists = (Sys(5, 0, VarPtr(st), VarPtr(nm), 0) = 0)
End Function

' Rename: the OS has no call for it
Public Function Rename(ByVal oldname As String, ByVal newname As String) As Integer
  Rename = NotSupported
End Function

' Size(name): bytes, or a status
Public Function Size(ByVal name As String) As Long
  Dim e As Integer
  If Not SetName(name) Then Size = BadName : Exit Function
  e = Sys(5, 0, VarPtr(st), VarPtr(nm), 0)
  If e <> 0 Then Size = Status(e) : Exit Function
  Size = st(1) + st(2) * 256& + st(3) * 65536& + st(4) * 16777216&
End Function

' ---- open files

' Open(name, mode): a handle, or a status. mode: ForRead, ForWrite, ForUpdate, ForReadRaw
Public Function Open(ByVal name As String, ByVal mode As Integer) As Integer
  Dim h As Integer, f As Integer
  If mode < 1 Or mode > 4 Then Open = BadMode : Exit Function
  If Not SetName(name) Then Open = BadName : Exit Function
  f = 0                                         ' to read
  If mode = ForWrite Then f = 21                ' to write, made if not there, emptied
  If mode = ForUpdate Then f = 18               ' to read and write, made if not there
  h = Sys(2, f, 0, VarPtr(nm), 0)
  If h > 127 Then Open = Status(256 - h) : Exit Function
  Open = h
End Function

Public Function Close(ByVal h As Integer) As Integer
  If h < 2 Then Close = BadHandle : Exit Function
  Close = Status(Sys(3, h, 0, 0, 0))
End Function

' ReadByte(h): 0-255, or EndOfFile
Public Function ReadByte(ByVal h As Integer) As Integer
  Dim e As Integer
  e = Sys(0, h, VarPtr(one), 1, 0)
  If e <> 0 Then ReadByte = Status(e) : Exit Function
  If rbc = 0 Then ReadByte = EndOfFile : Exit Function
  ReadByte = one(0)
End Function

Public Function WriteByte(ByVal h As Integer, ByVal b As Integer) As Integer
  Dim e As Integer
  one(0) = b And 255
  e = Sys(1, h, VarPtr(one), 1, 0)
  If e <> 0 Then WriteByte = Status(e) : Exit Function
  If rbc = 0 Then WriteByte = Full : Exit Function
  WriteByte = OK
End Function

' Read(h, address, count): bytes read (fewer at the end of the file), or a status
Public Function Read(ByVal h As Integer, ByVal addr As Integer, ByVal count As Integer) As Integer
  Read = Xfer(0, h, addr, count)
End Function

' Write(h, address, count): bytes written, or a status
Public Function Write(ByVal h As Integer, ByVal addr As Integer, ByVal count As Integer) As Integer
  Write = Xfer(1, h, addr, count)
End Function

' Seek(h, position): the next byte read or written is that one (0 the first). OK or a status
Public Function Seek(ByVal h As Integer, ByVal position As Long) As Integer
#asm
            ld ({ssp}), sp
            ld sp, (ntc_csp)
            ld a, ({h})
            ld h, a
            ld de, ({position})
            ld bc, ({position} + 2)
            xor a                   ; from the file's start
            ld l, ZO_SEEK
            call zo_sys
            ld hl, 0
            jr z, sk_e
            ld hl, -9               ; Failed
sk_e:
            ld ({result}), hl
            ld sp, ({ssp})
#endasm
End Function

' Eof(h): True at the end of the file (the OS's place in it against its size)
Public Function Eof(ByVal h As Integer) As Integer
#asm
            ld ({ssp}), sp
            ld sp, (ntc_csp)
            ld a, ({h})
            ld h, a
            ld de, {st}
            ld l, ZO_DSTAT
            call zo_sys
            jr nz, ef_yes
            ld a, ({h})
            ld h, a
            ld bc, 0
            ld de, 0
            ld a, 1                 ; from where it is: + 0 - BCDE = its place
            ld l, ZO_SEEK
            call zo_sys
            jr nz, ef_yes
            ld hl, ({st} + 1)       ; the size's low word, then its high
            ex de, hl
            or a
            sbc hl, de              ; place - size: no borrow in the end = at (or past) the end
            ld hl, ({st} + 3)
            ld a, c
            sbc a, l
            ld a, b
            sbc a, h
            jr nc, ef_yes
            ld hl, 0
            jr ef_e
ef_yes:
            ld hl, -1
ef_e:
            ld ({result}), hl
            ld sp, ({ssp})
#endasm
End Function

' ReadLine(h): the next line of text (its LF, or CR LF, not kept), "" at the end
Public Function ReadLine(ByVal h As Integer) As String
  Dim s As String, c As Integer
  s = ""
  Do
    c = ReadByte(h)
    If c < 0 Or c = 10 Then Exit Do
    If c <> 13 And Len(s) < 255 Then s = s + Chr$(c)
  Loop
  ReadLine = s
End Function

' WriteLine(h, text): the text and LF
Public Function WriteLine(ByVal h As Integer, ByVal text As String) As Integer
  Dim i As Integer, e As Integer
  For i = 1 To Len(text)
    e = WriteByte(h, Asc(Mid$(text, i, 1)))
    If e <> OK Then WriteLine = e : Exit Function
  Next
  WriteLine = WriteByte(h, 10)
End Function

' ---- devices and volumes (the OS's disks: a letter each)

Public Function Devices() As String
  Devices = "DISK"
End Function

Public Function CurrentDevice() As String
  CurrentDevice = "DISK"
End Function

Public Function SelectDevice(ByVal name As String) As Integer
  If UCase$(name) = "DISK" Then SelectDevice = OK Else SelectDevice = NotFound
End Function

' Volumes(): the disks that are there, "A,H" (each letter's top folder opened to see)
Public Function Volumes() As String
  Dim s As String, c As Integer, h As Integer
  s = ""
  nm(1) = 58 : nm(2) = 47 : nm(3) = 0           ' "X:/"
  For c = 65 To 90
    nm(0) = c
    h = Sys(11, 0, VarPtr(nm), 0, 0)
    If h < 128 Then
      h = Sys(3, h, 0, 0, 0)
      If s <> "" Then s = s + ","
      s = s + Chr$(c)
    End If
  Next
  Volumes = s
End Function

' CurrentVolume(): the current folder's disk ("" = not known)
Public Function CurrentVolume() As String
  If Sys(10, 0, VarPtr(nm), 0, 0) <> 0 Then CurrentVolume = "" : Exit Function
  CurrentVolume = Chr$(nm(0))
End Function

' SelectVolume(name): that disk's top folder the current one. OK, NotFound
Public Function SelectVolume(ByVal name As String) As Integer
  If Len(name) < 1 Then SelectVolume = NotFound : Exit Function
  nm(0) = Asc(UCase$(Left$(name, 1))) : nm(1) = 58 : nm(2) = 47 : nm(3) = 0
  SelectVolume = Status(Sys(9, 0, VarPtr(nm), 0, 0))
End Function

' DirEntry(n): the current folder's n-th entry's name (1 the first; a folder's ends with "/"),
' "" past the last
Public Function DirEntry(ByVal n As Integer) As String
  Dim h As Integer, i As Integer, e As Integer, s As String
  DirEntry = ""
  If n < 1 Then Exit Function
  If Sys(10, 0, VarPtr(nm), 0, 0) <> 0 Then Exit Function
  h = Sys(11, 0, VarPtr(nm), 0, 0)
  If h > 127 Then Exit Function
  For i = 1 To n
    e = Sys(12, h, VarPtr(st), 0, 0)            ' (an entry: its flags, its name - 16, 0s after it)
    If e <> 0 Then Exit For
  Next
  h = Sys(3, h, 0, 0, 0)
  If e <> 0 Then Exit Function
  s = ""
  For i = 1 To 16
    If st(i) = 0 Then Exit For
    s = s + Chr$(st(i))
  Next
  If (st(0) And 1) = 0 Then s = s + "/"
  DirEntry = s
End Function
