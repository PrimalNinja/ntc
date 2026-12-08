; ============================================================
; NTC Platform - Zeal 8-bit OS: a program the OS loads and runs
; (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
; ------------------------------------------------------------
; A Zeal 8-bit OS program (Zeal 8-bit Computer: Z80 at 10 MHz, 512K RAM, the
; Zeal Video Board, a PS/2 keyboard). The OS loads the file at #4000 and jumps
; there: #4000-#FFFF is the program's RAM (48K), #0000-#3FFF the kernel (ROM).
; Run it from the OS's shell by its name (H:/GAME.BIN, B:/GAME.BIN ...); when
; it ends the shell is back.
;
; The program itself runs from #8000: its first bytes (;@head) move it up
; there, and #4000-#7FFF is then free to be the window - the Memory class's
; pages (16K pages of RAM asked of the OS: palloc) and the video board's
; memory (the Graphics class) go in and out of it through the MMU's port #F1,
; as on the bare machine. So a program is 32K at most (#8000-#FDFF with its
; variables; the stack above); its data can be far more, in the pages.
;
; What goes through the OS (RST 8: L = the call, H = a device or file, DE, BC
; its parameters; A = 0 done, else an error):
;   the screen    write to the standard output (the video driver's text: it
;                 wraps and scrolls), ioctl for the cursor, colours, clear
;   files         the FileSystem class (open, read, write, seek, close ...)
;   the end       exit
; What does not: the keyboard and the frame. An NTC program has interrupts off
; except at its safe points (SP is the thread), and the OS's keyboard handler
; only takes a key if it runs within 20 microseconds of it - it looks for the
; keyboard's pulse on the PIO's pin, and the OS counts no frames at all. So
; while the program runs the interrupts are its own, as on the bare machine
; (NTC's zeal platform - the same code): its own table in the Z80's I register
; (the OS uses mode 2), the PIO watching the keyboard's pin and the video
; board's frame pin, the handler reading the scan code from the keyboard's
; register (#E8: it stays until the next code) and counting the frames. The
; OS sees no key meanwhile. At the end the OS's table, the PIO's mask and the
; video board's interrupt setting are as they were.
; The keyboard sends a scan code once and the next 3.9 ms later: a program
; that keeps interrupts off for longer than that loses one (normal mode lets
; them in at every branch and every 32 keywords; Turbo at the keyboard, Frame
; and Ticks calls).
;
; Assemble: sjasmplus --raw=GAME.BIN GAME.ASM
; ============================================================
;@name     Zeal 8-bit OS (a program: loaded at #4000, the OS's calls)
;@org      #8000
;@text     byte
;@scrinit  0
;@irq      1
;@stack    #0000
;@head     ntc_plat_head
;@boot     ntc_plat_boot
;@cols     80
;@rows     40
;@irqrate  60
;@islc     1
;@reserved #FE00,#0200	; the real stack, #FE00-#FFFF (the OS starts the program with SP there)

;## ntc_plat_head
; The file's first 32 bytes (;@head: before the program's org). The OS has put
; the file at #4000 and starts it here.
; - The platform's org, #8000 (or an Option Org above it): the program after these bytes
;   goes up to its org, where it was assembled for (from its end down: the two overlap in
;   a program over 16K), then it is started - #4000-#7FFF is left free, the Memory class's
;   window. Nothing here names an address of its own: it runs below where it says.
; - Option Org &H4020: the program runs where the OS put it, 48K of it (#4020-#FDFF) - for
;   a program with Option Memory Paged 1, &H4000, &H4000 (its code under the window, what
;   must stay in sight in Option Memory Safe &H8000, &H7E00).
; DE and BC (the command line) are kept.
	IF NTC_HEADORG < #8000
			ASSERT NTC_HEADORG = #4020, "zealos: Option Org is &H4020 (the program where the OS loads it), or &H8000 and above"
			org #4000
			jp NTC_HEADORG
			ds NTC_HEADORG - $, 0
	ELSE
			org NTC_HEADORG - 32
			di
			push bc
			push de
			ld hl, #4000 + 32 + (ntc_end - NTC_HEADORG) - 1
			ld de, ntc_end - 1
			ld bc, ntc_end - NTC_HEADORG
			lddr
			pop de
			pop bc
			jp NTC_HEADORG
			ds NTC_HEADORG - $, 0
	ENDIF

;## ntc_plat_boot zo_res @shared
; ------------------------------------------------------------
; ntc_plat_boot - the start (;@boot: straight after the di at #8000; it runs
; on into the rest of the start code). The screen's size asked for, then the
; interrupts made the program's own: its table (I), the PIO's port B watching
; the keyboard's pin and the frame's, the video board's frame interrupt on.
; The handler, the OS call and the keyboard's code and tables are in zo_res: in
; every program - never in a page, never under the window.
;   zo_sys    an OS call (rst 8), interrupts off again after it
;   zo_argn   the command line's length, zo_args its characters
;   zl_ticks  the frames counted (Ticks)        zl_fcnt  the same, a byte
;   zl_hook   called at every frame when not 0 (normal mode's work)
;   zl_kget   A = the next character typed, 0 none
;   zl_kmap   32 bytes, a bit a key: 1 = held (scan code; + 128 the E0 ones)
;   zl_poll   a frame whose interrupt was lost is found and counted
; ------------------------------------------------------------
ZO_READ:		equ 0
ZO_WRITE:		equ 1
ZO_OPEN:		equ 2
ZO_CLOSE:		equ 3
ZO_DSTAT:		equ 4
ZO_STAT:		equ 5
ZO_SEEK:		equ 6
ZO_IOCTL:		equ 7
ZO_MKDIR:		equ 8
ZO_CHDIR:		equ 9
ZO_CURDIR:		equ 10
ZO_OPENDIR:		equ 11
ZO_READDIR:		equ 12
ZO_RM:			equ 13
ZO_EXIT:		equ 15
ZO_MAP:			equ 23
ZO_PALLOC:		equ 25
ZO_PFREE:		equ 26
ZO_STDOUT:		equ 0
ZO_STDIN:		equ 1
ntc_plat_boot:
			ld a, b					; what was typed after the program's name: DE the text, BC its length -
			or a					; kept (120 characters at most) before the stack is used: the OS puts
			jr nz, zo_bt_long		; it at the top of the program's memory, where the stack goes
			ld a, c
			cp 121
			jr c, zo_bt_arg
zo_bt_long:
			ld a, 120
zo_bt_arg:
			ld (zo_argn), a
			or a
			jr z, zo_bt_noarg
			ld c, a
			ld b, 0
			ex de, hl
			ld de, zo_args
			ldir
zo_bt_noarg:
			ld sp, 0
			ld bc, #40F1			; the RAM the OS gave the program for #4000-#7FFF (the MMU's page 1 read
			in a, (c)				; back): what is in the window when no page is
			ld (zo_own1), a
			ld h, ZO_STDOUT			; the screen's columns and rows (the OS's interrupts still as they were)
			ld c, 1					; CMD_GET_AREA
			ld de, zo_area
			ld l, ZO_IOCTL
			call zo_sys
			or a
			jr nz, zo_bt_area
			ld a, (zo_area)
			ld (ntc_scols), a
			ld a, (zo_area + 1)
			ld (ntc_srows), a
zo_bt_area:
			ld h, ZO_STDOUT			; ... and where its cursor is (the shell left it under the command)
			ld c, 2					; CMD_GET_CURSOR_XY
			ld de, zo_area
			ld l, ZO_IOCTL
			call zo_sys
			or a
			jr nz, zo_bt_cur
			ld a, (zo_area)
			ld (ntc_curx), a
			ld a, (zo_area + 1)
			ld (ntc_cury), a
zo_bt_cur:
			ld a, i					; the OS's interrupt table: kept for the end; the program's own in
			ld (zo_oldi), a			; (its entry 1 - vector 2 - is the PIO's, as the OS set the PIO up)
			ld h, a
			ld l, 0
			ld e, (hl)
			inc hl
			ld d, (hl)
			ld (zo_itab), de		; (entry 0, the OS's default handler, as it is)
			ld a, high zo_itab
			ld i, a
			ld a, #97				; the PIO's port B: an interrupt when a watched bit goes low; a mask follows:
			out (#D3), a
			ld a, #3F				; the keyboard's (7) and the frame's (6) are watched
			out (#D3), a
			in a, (#9D)				; the video board: an interrupt at each frame (its setting kept for the end)
			ld (zo_old9d), a
			or #08
			out (#9D), a
			ld a, 3
			out (#9E), a			; (the frame's and the line's latches cleared)
			in a, (#E8)
			ld (zl_klast), a
zl_bt_end:


;## zo_res @shared
; ------------------------------------------------------------
; zo_res - what the start code sets up and every program keeps: the OS call, the
; interrupt's table and handler, the keyboard's code and tables, the frame's count.
; A library section (not the start code's own bytes): in a program that runs where
; the OS loads it (Option Org &H4020) with pages, the start is under the window and
; this must stay in sight - it goes with the library, in safe memory.
; ------------------------------------------------------------
; zo_sys - an OS call: L = the call (and its registers). A = the OS's answer,
; Z = done. On the real stack; interrupts off afterwards
zo_sys:
			rst 8
			di
			or a
			ret

			ALIGN 256
zo_itab:		dw 0, zl_irq	; the program's interrupt table: the OS's entry 0, the PIO's
zo_oldi:		db 0			; the OS's I
zo_old9d:		db 0			; the video board's status / interrupt setting as the OS had it
zo_area:		ds 4			; the video driver's area: columns, rows, cells
zo_ch:			db 0			; the character being written
zo_own1:		db 0			; the MMU page of the program's own #4000-#7FFF
zo_exhook:		dw 0			; called at the end when not 0 (the Vdp class: the board as the OS had it)
zo_npg:			db 0			; the Memory class's pages got from the OS (zl_mem_probe), their MMU pages:
zo_pg:			ds 64			; 4 a bank (64K), in order
zo_argn:		db 0			; the command line: its length, its characters (System.CommandLine)
zo_args:		ds 120
zo_eat:			db 1			; 1 until the first key event (zl_scan: the Enter that started the program)
ntc_curx:		db 0			; cursor column (0 based)
ntc_cury:		db 0			; cursor row (0 based)
ntc_scols:		db 80			; columns in this mode
ntc_srows:		db 40			; rows
zl_ticks:		dw 0			; frames counted
zl_fcnt:		db 0			; the same as a byte (Frame waits on it)
zl_hook:		dw 0			; called at each frame, 0 = nothing (it keeps BC, DE)
zl_stuck:		db 0			; zl_poll: times in a row the frame's latch was found set
zl_klast:		db 0			; the last scan code read
zl_kflag:		db 0			; bit 0 = a release (F0) came before this code, bit 1 = E0
zl_kcaps:		db 0			; 1 = Caps Lock is on
zl_khead:		db 0			; the buffer: next to take
zl_ktail:		db 0			; next to fill
zl_kbuf:		ds 16			; characters typed
zl_kmap:		ds 32			; keys held, a bit a scan code
zl_probe:		db 0			; 1 = the handler is letting a waiting interrupt in (zl_irq)
zl_kmk:			db 0			; the last key pressed (its code, + 128 an E0 one)
zl_ktime:		db 0			; zl_ticks' low byte at its press, or its last repeat
zl_krep:		db 0			; 1 = it is repeating (the keyboard's own repeat)
zl_kft:			db 0			; frames an E0 / F0 still has to wait for its code (0: none waiting)

; zl_irq - the PIO's interrupt: a key's scan code, or the video board's frame.
; Which, the PIO doesn't say: the frame's latch (port #9E bit 1) is set at a
; frame; with it clear the interrupt is a key's. With it set a key may have
; come as well - then the scan code has changed. The latch is cleared at once
; (its pin goes up again, so the next key's edge is seen).
; The second of two that come close together may find its work done: the first
; one's handler saw both (a frame begun, or a code arrived, after the Z80 took
; the first and before the handler looked) - and a key's interrupt with nothing
; new would read the last scan code again: the key typed twice. So before it
; ends, the handler lets a waiting interrupt in itself (zl_probe set): that one
; counts a frame whose latch is set and takes a code that has changed, and
; nothing else. Any interrupt after that is a new edge.
; (A frame whose edge the PIO never saw - its pin went down while the key's
; was down - is found by zl_poll.)
zl_irq:
			push af
			push hl
			in a, (#9E)
			and 2
			jr z, zl_iq_key
			out (#9E), a
			call zl_iq_frame
			in a, (#D1)				; the keyboard's pulse still there (it lasts 20 millionths of a second)? A
			rlca					; code has just come, the same as the last or not (20261208-2: a key let go
			in a, (#E8)				; and pressed again sends the same code twice running)
			jr nc, zl_iq_code
			ld hl, zl_klast
			cp (hl)
			jr z, zl_iq_end
			jr zl_iq_code
zl_iq_key:
			in a, (#E8)
			ld hl, zl_probe
			bit 0, (hl)
			jr z, zl_iq_code
			ld l, a					; (let in by the handler: the same code is the one it has had - unless the
			in a, (#D1)				; keyboard's pulse is still there)
			rlca
			ld a, l
			jr nc, zl_iq_code
			ld hl, zl_klast
			cp (hl)
			jr z, zl_iq_end
zl_iq_code:
			ld (zl_klast), a
			call zl_scan
zl_iq_end:
			ld hl, zl_probe
			ld a, (hl)
			or a
			jr nz, zl_iq_out
			inc (hl)
			ei
			nop						; a waiting interrupt is taken here
			di
			dec (hl)
zl_iq_out:
			pop hl
			pop af
			ei
			reti

; zl_iq_frame - a frame: counted, the hook called. Uses AF, HL
zl_iq_frame:
			ld hl, (zl_ticks)
			inc hl
			ld (zl_ticks), hl
			ld hl, zl_kft			; an E0 / F0 whose code has not come in 4 frames: the code was lost (the
			ld a, (hl)				; keyboard sends them 3.9 ms apart) - dropped, or the next key's press would
			or a					; be taken as a release (20261208-2)
			jr z, zl_if_nokf
			dec (hl)
			jr nz, zl_if_nokf
			xor a
			ld (zl_kflag), a
zl_if_nokf:
			ld hl, zl_fcnt
			inc (hl)
			ld hl, (zl_hook)
			ld a, h
			or l
			ret z
			jp (hl)

; zl_poll - called (interrupts off) where the program waits: the frame's latch
; found set three times running, with interrupts let in between, is a frame
; whose interrupt never came - cleared and counted here, or no interrupt would
; come again. Uses AF, HL
zl_poll:
			in a, (#9E)
			and 2
			ld hl, zl_stuck
			jr nz, zl_po_set
			ld (hl), a
			ret
zl_po_set:
			inc (hl)
			ld a, (hl)
			cp 3
			ret c
			ld (hl), 0
			ld a, 2
			out (#9E), a
			jr zl_iq_frame

; zl_scan - A = a scan code from the keyboard (set 2). E0 and F0 are kept for
; the code that follows them; a key's code sets or clears its bit in zl_kmap,
; and a press is a character into the buffer when it has one. Uses AF, HL
zl_scan:
			ld hl, zl_kflag
			cp #E0
			jr nz, zl_sc_f0
			set 1, (hl)
			jr zl_sc_stamp
zl_sc_f0:
			cp #F0
			jr nz, zl_sc_key
			set 0, (hl)
zl_sc_stamp:
			ld a, 4					; it is for the code that follows it at once: 4 frames on it is dropped
			ld (zl_kft), a			; (zl_iq_frame, 20261208-2) - its code was lost
			ret
zl_sc_key:
			push bc
			push de
			ld b, (hl)				; B = the flags for this code
			ld (hl), 0
			cp #84
			jp nc, zl_sc_done		; (not a key's code)
			ld c, a					; C = the key: its code, + 128 an E0 one
			bit 1, b
			jr z, zl_sc_map
			set 7, c
zl_sc_map:
			ld a, c
			rrca
			rrca
			rrca
			and #1F
			ld e, a
			ld d, 0
			ld hl, zl_kmap
			add hl, de				; HL = its byte
			ld a, c
			and 7
			ld e, a
			ld a, 1
			jr z, zl_sc_bit
zl_sc_shl:
			add a, a
			dec e
			jr nz, zl_sc_shl
zl_sc_bit:
			ld e, a
			ld a, (zo_eat)			; the first key event since the start?
			or a
			jr z, zl_sc_bit2
			xor a
			ld (zo_eat), a
			bit 0, b
			jr nz, zl_sc_bit2
			ld a, c					; Enter "pressed" within half a second of the start: it is the release
			cp #5A					; of the Enter that ran the program - the OS took its F0 before the
			jr nz, zl_sc_bit2		; program had the keyboard. Not typed, not held
			ld a, (zl_ticks)
			cp 30
			jp c, zl_sc_done
zl_sc_bit2:
			ld a, e
			bit 0, b
			jr z, zl_sc_down
			cpl						; released
			and (hl)
			ld (hl), a
			jp zl_sc_done
zl_sc_down:
			ld e, a					; E = the key's bit
			and (hl)
			jr z, zl_sc_new
			; down already and its code again: the keyboard's own repeat - or its release
			; whose F0 was missed (the keyboard sends each code once, 3.9 ms apart: a
			; program that kept interrupts off for longer has lost one). The repeat is
			; the last key pressed only, and starts a quarter of a second or more after
			; the press; anything else is taken as the release
			ld a, (zl_kmk)
			cp c
			jr nz, zl_sc_lost
			ld a, (zl_ticks)
			ld d, a
			ld a, (zl_ktime)
			sub d
			neg						; frames since the press (or the last repeat)
			cp 15
			jr nc, zl_sc_rep
			ld a, (zl_krep)
			or a
			jr z, zl_sc_lost
zl_sc_rep:
			ld a, 1
			ld (zl_krep), a
			ld a, d
			ld (zl_ktime), a
			jr zl_sc_typed
zl_sc_lost:
			ld a, e
			cpl
			and (hl)
			ld (hl), a
			jp zl_sc_done
zl_sc_new:
			ld a, e
			or (hl)
			ld (hl), a
			ld a, c
			ld (zl_kmk), a
			ld a, (zl_ticks)
			ld (zl_ktime), a
			xor a
			ld (zl_krep), a
zl_sc_typed:
			ld a, c
			cp #58					; Caps Lock: on / off
			jr nz, zl_sc_char
			ld a, (zl_kcaps)
			xor 1
			ld (zl_kcaps), a
			jr zl_sc_done
zl_sc_char:
			bit 7, c
			jr z, zl_sc_plain
			ld hl, zl_kext			; an E0 key: the few that type something
zl_sc_ext:
			ld a, (hl)
			or a
			jr z, zl_sc_done
			inc hl
			cp c
			ld a, (hl)
			inc hl
			jr nz, zl_sc_ext
			jr zl_sc_put
zl_sc_plain:
			ld a, (zl_kmap + 2)		; a shift held? (#12 the left one, #59 the right)
			and #04
			ld e, a
			ld a, (zl_kmap + 11)
			and #02
			or e
			ld e, a					; E = not 0: shifted
			ld b, 0
			ld hl, zl_ktab
			add hl, bc
			ld a, (hl)
			or a
			jr z, zl_sc_done
			ld d, a					; D = the unshifted character
			ld a, e
			or a
			jr z, zl_sc_caps
			ld hl, zl_ktabs
			add hl, bc
			ld a, (hl)
			jr zl_sc_ctrl
zl_sc_caps:
			ld a, (zl_kcaps)		; Caps Lock: letters in capitals
			or a
			ld a, d
			jr z, zl_sc_ctrl
			cp "a"
			jr c, zl_sc_ctrl
			cp "z" + 1
			jr nc, zl_sc_ctrl
			and #DF
zl_sc_ctrl:
			ld e, a
			ld a, (zl_kmap + 2)		; Control held (#14, and the right one E0 14): a letter is 1-26
			ld d, a
			ld a, (zl_kmap + 18)
			or d
			and #10
			ld a, e
			jr z, zl_sc_put
			and #DF
			cp "A"
			jr c, zl_sc_noc
			cp "Z" + 1
			jr nc, zl_sc_noc
			and #1F
			jr zl_sc_put
zl_sc_noc:
			ld a, e
zl_sc_put:
			ld e, a
			ld a, (zl_ktail)
			ld c, a
			inc a
			and 15
			ld hl, zl_khead
			cp (hl)
			jr z, zl_sc_done		; (the buffer is full: the key is dropped)
			ld (zl_ktail), a
			ld b, 0
			ld hl, zl_kbuf
			add hl, bc
			ld (hl), e
zl_sc_done:
			pop de
			pop bc
			ret

; zl_kget - A = the next character typed (taken from the buffer), 0 when none.
; Interrupts off. Uses AF, DE, HL
zl_kget:
			ld a, (zl_khead)
			ld hl, zl_ktail
			cp (hl)
			jr nz, zl_kg_have
			xor a
			ret
zl_kg_have:
			ld e, a
			ld d, 0
			ld hl, zl_kbuf
			add hl, de
			inc a
			and 15
			ld (zl_khead), a
			ld a, (hl)
			ret

; the E0 keys that type something: the scan code + 128, the character (0 ends)
zl_kext:
			db #F5, 240, #F2, 241, #EB, 242, #F4, 243	; up, down, left, right
			db #DA, 13, #CA, "/", #F1, 16, 0			; the keypad's Enter and /, Delete
; a scan code (0-#83) -> its character, 0 = none: unshifted, then shifted
zl_ktab:
			db 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0		; #00
			db 0, 9, 96, 0, 0, 0, 0, 0, 0, 113, 49, 0		; #0C
			db 0, 0, 122, 115, 97, 119, 50, 0, 0, 99, 120, 100		; #18
			db 101, 52, 51, 0, 0, 32, 118, 102, 116, 114, 53, 0		; #24
			db 0, 110, 98, 104, 103, 121, 54, 0, 0, 0, 109, 106		; #30
			db 117, 55, 56, 0, 0, 44, 107, 105, 111, 48, 57, 0		; #3C
			db 0, 46, 47, 108, 59, 112, 45, 0, 0, 0, 39, 0		; #48
			db 91, 61, 0, 0, 0, 0, 13, 93, 0, 92, 0, 0		; #54
			db 0, 0, 0, 0, 0, 0, 127, 0, 0, 49, 0, 52		; #60
			db 55, 0, 0, 0, 48, 46, 50, 53, 54, 56, 27, 0		; #6C
			db 0, 43, 51, 45, 42, 57, 0, 0, 0, 0, 0, 0		; #78
zl_ktabs:
			db 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0		; #00
			db 0, 9, 126, 0, 0, 0, 0, 0, 0, 81, 33, 0		; #0C
			db 0, 0, 90, 83, 65, 87, 64, 0, 0, 67, 88, 68		; #18
			db 69, 36, 35, 0, 0, 32, 86, 70, 84, 82, 37, 0		; #24
			db 0, 78, 66, 72, 71, 89, 94, 0, 0, 0, 77, 74		; #30
			db 85, 38, 42, 0, 0, 60, 75, 73, 79, 41, 40, 0		; #3C
			db 0, 62, 63, 76, 58, 80, 95, 0, 0, 0, 34, 0		; #48
			db 123, 43, 0, 0, 0, 0, 13, 125, 0, 124, 0, 0		; #54
			db 0, 0, 0, 0, 0, 0, 127, 0, 0, 49, 0, 52		; #60
			db 55, 0, 0, 0, 48, 46, 50, 53, 54, 56, 27, 0		; #6C
			db 0, 43, 51, 45, 42, 57, 0, 0, 0, 0, 0, 0		; #78
;## ntc_plat_data zo_res
ntc_irqv:		dw 0			; normal mode's frame work (ntc_plat_irqon sets zo_hook to its caller)

;## ntc_plat_screen ntc_plat_data ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_putc - A = the character: written to the OS's standard output (the
; video driver puts it at its cursor, wraps after the last column and scrolls
; at the last row). All of these are entered with jp, the return in IX, and
; end with jp (ix); the OS is called on the real stack
; ------------------------------------------------------------
ntc_plat_putc:
			ld hl, ntc_curx
			inc (hl)
zo_pc_out:
			ld (zo_ch), a
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ld h, ZO_STDOUT
			ld de, zo_ch
			ld bc, 1
			ld l, ZO_WRITE
			call zo_sys
			ld sp, (ntc_ip)
			jp (ix)

; ntc_plat_newline - the next line's first column (the driver: a new line
; straight after a line it wrapped itself is that same one)
ntc_plat_newline:
			xor a
			ld (ntc_curx), a
			ld hl, ntc_cury
			ld a, (ntc_srows)
			dec a
			cp (hl)
			jr z, zo_nl_out
			inc (hl)
zo_nl_out:
			ld a, 10
			jr zo_pc_out

; C = a command of the video driver's, DE its parameter; then jp (ix)
zo_vioctl:
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ld h, ZO_STDOUT
			ld l, ZO_IOCTL
			call zo_sys
			ld sp, (ntc_ip)
			jp (ix)

;## ntc_plat_backspace @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_backspace - back one cell and blank it (the driver's own backspace)
ntc_plat_backspace:
			ld a, (ntc_curx)
			or a
			jr z, zo_bs_none
			dec a
			ld (ntc_curx), a
			ld a, 8
			jr zo_pc_out
zo_bs_none:
			jp (ix)

;## ntc_plat_cls @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_cls - clear the screen, the cursor to its top left
ntc_plat_cls:
			xor a
			ld (ntc_curx), a
			ld (ntc_cury), a
			ld c, 6					; CMD_CLEAR_SCREEN
			ld de, 0
			jp zo_vioctl

;## ntc_plat_mode @unit ntc_plat_screen ntc_plat_data ntc_data ntc_plat_cls @shared
; ntc_plat_mode - the OS's text screen is the one mode (80 x 40): shown, cleared
ntc_plat_mode:
			xor a					; (the board back in its text mode - the Graphics class's bitmap is another)
			out (#9C), a
			jp ntc_plat_cls

;## ntc_plat_locate @unit ntc_plat_screen ntc_plat_data ntc_data ntc_plat_cls @shared
; ntc_plat_locate - H = column, L = row, 1 based, kept on the screen
ntc_plat_locate:
			ld a, h
			or a
			jr z, zo_lc_x0
			dec a
zo_lc_x0:
			ld d, a
			ld a, (ntc_scols)
			dec a
			cp d
			jr nc, zo_lc_xok
			ld d, a
zo_lc_xok:
			ld a, l
			or a
			jr z, zo_lc_y0
			dec a
zo_lc_y0:
			ld e, a
			ld a, (ntc_srows)
			dec a
			cp e
			jr nc, zo_lc_yok
			ld e, a
zo_lc_yok:
			ld a, d
			ld (ntc_curx), a
			ld a, e
			ld (ntc_cury), a
			ld c, 4					; CMD_SET_CURSOR_XY: D the column, E the row
			jp zo_vioctl

;## ntc_plat_key ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_scankey - A = the next character typed, 0 none. Interrupts are let
; in for a moment first (on the real stack), so a key waiting is taken in
; Turbo mode too
; ------------------------------------------------------------
ntc_plat_scankey:
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ei
			nop
			di
			call zl_poll
			call zl_kget
			ld sp, (ntc_ip)
			jp (ix)

; ntc_plat_getkey - wait for a key, A = its character (the OS's cursor is
; blinking at its place already)
ntc_plat_getkey:
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
ntc_gk_wait:
			ei
			nop
			di
			call zl_poll
			call zl_kget
			or a
			jr z, ntc_gk_wait
			ld sp, (ntc_ip)
			jp (ix)

;## ntc_plat_keys ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_keys - the Keys class. Entered with jp from a method, the method's
; result pointer still on the thread: the result goes there and ret carries on.
;   zl_kdown - HL = a key number: its scan code (set 2), + 128 for the keys
;              whose code comes after E0 (the cursor keys ...): -1 held, 0 not
;   zl_kjoy  - joystick 0, the cursor keys and Space: up 1, down 2, left 4,
;              right 8, fire 32
; A waiting key interrupt is let in first, as in ntc_plat_scankey
; ------------------------------------------------------------
zl_kdown:
			ex de, hl				; DE = the key
			pop hl					; the result
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ei
			nop
			di
			ld a, d
			or a
			jr nz, zl_kd_no
			call zl_kd_test
			jr z, zl_kd_no
			ld a, #FF
			jr zl_kd_set
zl_kd_no:
			xor a
zl_kd_set:
			ld sp, (ntc_ip)
			ld (hl), a
			inc hl
			ld (hl), a
			ret
; E = a key number: Z = not held. Keeps E, HL; uses AF, BC, D. On the real stack
zl_kd_test:
			ld a, e
			rrca
			rrca
			rrca
			and #1F
			add a, low zl_kmap
			ld c, a
			ld a, high zl_kmap
			adc a, 0
			ld b, a
			ld a, e
			and 7
			inc a
			ld d, a
			ld a, (bc)
zl_kd_rot:
			rrca
			dec d
			jr nz, zl_kd_rot
			sbc a, a				; (the key's bit was in carry)
			ret
zl_kjoy:
			pop hl					; the result
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ei
			nop
			di
			push hl
			ld hl, zl_kj_keys
			ld b, 0					; B = the bits
zl_kj_key:
			ld a, (hl)
			or a
			jr z, zl_kj_end
			ld e, a
			inc hl
			push bc
			call zl_kd_test
			pop bc
			jr z, zl_kj_next
			ld a, (hl)
			or b
			ld b, a
zl_kj_next:
			inc hl
			jr zl_kj_key
zl_kj_end:
			pop hl
			ld sp, (ntc_ip)
			ld (hl), b
			inc hl
			ld (hl), 0
			ret
zl_kj_keys:		db #F5, 1, #F2, 2, #EB, 4, #F4, 8, #29, 32, 0	; up, down, left, right, Space

;## ntc_plat_frame ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_frame - wait for the next frame: until the interrupt has counted
; one (interrupts let in on the real stack; Turbo too)
; ------------------------------------------------------------
ntc_plat_frame:
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			ld a, (zl_fcnt)
			ld b, a
ntc_fr_wait:
			ei
			nop
			di
			push bc
			call zl_poll
			pop bc
			ld a, (zl_fcnt)
			cp b
			jr z, ntc_fr_wait
			ld sp, (ntc_ip)
			jp (ix)

;## ntc_plat_ticks
; ntc_plat_ticks - HL = the frames counted (about 60 a second)
ntc_plat_ticks:
			ld hl, (zl_ticks)
			jp (ix)

;## ntc_plat_irq ntc_plat_data ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_irqon - normal mode's work at each frame, hung on the interrupt
; handler's hook (the handler itself is in from the start): an Interrupt hook
; is marked to run at the next safe point, the interrupt classes are counted
; (C = 1: every one is a frame's)
; ------------------------------------------------------------
ntc_plat_irqon:
			ld hl, zl_nframe
			ld (zl_hook), hl
			jp (ix)
zl_nframe:
			ld a, (ntc_hookon)
			or a
			jr z, zl_nf_nohook
			ld (ntc_hookpend), a
zl_nf_nohook:
			ld hl, (ntc_irqv)
			ld a, h
			or l
			ret z
			push bc
			ld c, 1
			call zl_nf_jp
			pop bc
			ret
zl_nf_jp:
			jp (hl)

;## ntc_plat_exit ntc_plat_data
; ------------------------------------------------------------
; ntc_plat_exit - the end: the interrupts the OS's again (the PIO watching the
; keyboard only, the video board's setting, the OS's table), then its exit
; ------------------------------------------------------------
ntc_plat_exit:
			di
			ld sp, 0
			ld a, #97
			out (#D3), a
			ld a, #7F				; the keyboard's pin only, as the OS has it
			out (#D3), a
			ld a, 3					; the sound quiet (its master volume: both sides muted)
			out (#8E), a
			ld a, #C0
			out (#AE), a
			xor a
			out (#8E), a
			ld hl, (zo_exhook)		; (the Vdp class: its copper stopped, the OS's 16 colours back)
			ld a, h
			or l
			call nz, zo_jphl
			in a, (#9C)
			ld (zo_exmode), a
			ld a, (zo_old9d)
			out (#9D), a
			xor a					; the board in its text mode (the Graphics class may have left its bitmap)
			out (#9C), a
			ld a, 3
			out (#9E), a
			ld a, (zo_oldi)
			ld i, a
			ld a, (zo_own1)			; the program's own RAM in the window, the pages given back to the OS
			out (#F1), a
			ld a, (zo_npg)
			or a
			jr z, zo_ex_nopg
			ld b, a
			ld hl, zo_pg
zo_ex_free:
			push bc
			push hl
			ld b, (hl)
			ld l, ZO_PFREE
			rst 8
			di
			pop hl
			pop bc
			inc hl
			djnz zo_ex_free
zo_ex_nopg:
			ld a, (zo_exmode)		; a tile mode: its tiles are the text screen's characters and colours -
			cp 4					; cleared (the bitmap modes leave the text as it was)
			jr c, zo_ex_keep
			ld h, ZO_STDOUT
			ld c, 6					; the video driver's CMD_CLEAR_SCREEN
			ld l, ZO_IOCTL
			ei
			rst 8
			di
zo_ex_keep:
			ld h, 0					; the program's answer: 0
			ld l, ZO_EXIT
			ei						; (the OS goes back to the shell as it is: interrupts on, as it started the program)
			rst 8
ntc_ex_stop:
			halt
			jr ntc_ex_stop
zo_jphl:
			jp (hl)
zo_exmode:		db 0

;## ntc_plat_fs ntc_plat_data @shared
; ------------------------------------------------------------
; ntc_plat_fs - a file read into memory for the page loader (ntc_ovl: Option Page, Option
; Class Overlay) and Loader.Load, by the OS's calls: fs_load - fs_a1 = the name (ending
; in 0; a bare name is in the OS's current folder), fs_a2 = where, fs_a3 = the most
; bytes. HL = the bytes read, or a status (FileSystem's numbers: -2 not found, -8 the
; file holds more - nothing is read then -, -9 it couldn't be read). fs_go - HL = the routine: run on the real
; stack, its HL stored at (fs_res), then back into the thread.
; The FileSystem class itself is BASIC over the OS's calls (src/lib/zealos) and uses
; none of this.
; ------------------------------------------------------------
fs_a1:			dw 0
fs_a2:			dw 0
fs_a3:			dw 0
fs_res:			dw 0
fs_sp:			dw 0
fs_six:			dw 0
fs_siy:			dw 0
fs_cnt:			dw 0
fs_h:			db 0
fs_st:			ds 32			; the OS's stat: flags, the size (4), the date (8), the name (16)
fs_go:
			ld (fs_sp), sp
			ld sp, (ntc_csp)
			ld (fs_six), ix
			ld (fs_siy), iy
			call fs_jphl
			di
			ld ix, (fs_six)
			ld iy, (fs_siy)
			ex de, hl
			ld hl, (fs_res)
			ld (hl), e
			inc hl
			ld (hl), d
			ld sp, (fs_sp)
			ret
fs_jphl:
			jp (hl)
fs_load:
			ld bc, (fs_a1)			; its size first: more than fits - nothing is loaded
			ld de, fs_st
			ld l, ZO_STAT
			call zo_sys
			ld hl, -2
			ret nz
			ld hl, (fs_st + 3)		; (the size's high word)
			ld a, h
			or l
			ld hl, -8
			ret nz
			ld hl, (fs_a3)
			ld de, (fs_st + 1)
			or a
			sbc hl, de
			ld hl, -8
			ret c
			ld bc, (fs_a1)
			ld h, 0					; O_RDONLY
			ld l, ZO_OPEN
			call zo_sys
			ld hl, -2				; (A: the handle, or the error negated)
			bit 7, a
			ret nz
			ld (fs_h), a
			ld hl, 0
			ld (fs_cnt), hl
fs_ld_lp:
			ld hl, (fs_a3)			; what is left to fill
			ld a, h
			or l
			jr z, fs_ld_more
			ex de, hl				; DE = left
			ld hl, (fs_a2)			; BC = to the end of the 16K page it is in (the OS reads
			ld a, h					; into one page at a time)
			and #3F
			ld h, a
			ld b, h
			ld c, l
			ld hl, #4000
			or a
			sbc hl, bc
			ld b, h
			ld c, l
			or a
			sbc hl, de				; ... or what is left, the less of them
			jr c, fs_ld_n
			ld b, d
			ld c, e
fs_ld_n:
			push bc
			ld a, (fs_h)
			ld h, a
			ld de, (fs_a2)
			ld l, ZO_READ
			call zo_sys
			pop de					; DE = asked for, BC = read
			jr nz, fs_ld_bad
			ld hl, (fs_cnt)
			add hl, bc
			ld (fs_cnt), hl
			ld hl, (fs_a2)
			add hl, bc
			ld (fs_a2), hl
			ld hl, (fs_a3)
			or a
			sbc hl, bc
			ld (fs_a3), hl
			ex de, hl
			or a
			sbc hl, bc
			jr z, fs_ld_lp			; all of it came: more?
			jr fs_ld_done			; less: the file's end
fs_ld_more:
fs_ld_done:
			ld hl, (fs_cnt)
			jr fs_ld_close
fs_ld_bad:
			ld hl, -9
fs_ld_close:
			push hl
			ld a, (fs_h)
			ld h, a
			ld l, ZO_CLOSE
			call zo_sys
			pop hl
			ret

;## ntc_plat_ld ntc_plat_fs ntc_plat_data @shared
; ------------------------------------------------------------
; Loader.Load: a file from the OS's current folder (or a full path, "H:/dir/name") into
; memory - fs_load, and nothing else. ld_go: the method's parameters are in ld_nm / ld_ad
; / ld_mx, the result's address in ld_rs
; ------------------------------------------------------------
ld_nm:			dw 0
ld_ad:			dw 0
ld_mx:			dw 0
ld_rs:			dw 0
ld_tsp:			dw 0
ld_go:
			ld (ld_tsp), sp
			ld sp, (ntc_csp)
			push ix
			push iy
			ld hl, (ld_nm)
			ld a, (hl)
			or a
			ld hl, -4				; BadName: no name
			jr z, ld_done
			ld hl, (ld_nm)
			ld (fs_a1), hl
			ld hl, (ld_ad)
			ld (fs_a2), hl
			ld hl, (ld_mx)
			ld (fs_a3), hl
			call fs_load
ld_done:
			pop iy
			pop ix
			ex de, hl
			ld hl, (ld_rs)
			ld (hl), e
			inc hl
			ld (hl), d
			ld sp, (ld_tsp)
			ret

;## zl_vdp ntc_plat_data @shared
; ------------------------------------------------------------
; zl_vdp - the Vdp class's (src/lib/zealos/Vdp.cls): the video board's memory written.
; The board's memory is 8 pages of 16K at the MMU's pages #40-#47: #40 has the two tile
; layers (#0000, #1000: 80 x 40 bytes each), the colours (#0E00: 256 of 2 bytes), the
; sprites (#2800: 128 of 8 bytes), the text font (#3000) and the board's registers
; (#1FE0: ports #80-#9F's, so #1FF0 + n is port #90 + n); #44-#47 the tiles (64K - the bitmap modes' picture).
; A page of it is put at #0000-#3FFF (port #F0) for the write and the OS's ROM put back:
; interrupts are off in a keyword and nothing is called there meanwhile - the Memory
; class's window at #4000, and code or data in a page there, are never in the way.
; The routines here are called on the real stack.
; ------------------------------------------------------------
ZV_PG0		equ #40					; the layers, colours, sprites, font
ZV_TS		equ #44					; the tiles' first page
zv_sp:			dw 0
zv_a:			dw 0
zv_b:			dw 0
zv_c:			dw 0
zv_d:			dw 0
zv_e:			dw 0
zv_f:			dw 0
zv_src:			dw 0
zv_off:			dw 0
zv_cnt:			dw 0
zv_saved:		db 0
zv_pal16:		ds 32
; zv_keep - the first time the colours or the mode are changed: the OS's 16 text colours
; kept, and put back at the end (zo_exhook), the copper stopped
zv_keep:
			ld a, (zv_saved)
			or a
			ret nz
			inc a
			ld (zv_saved), a
			ld a, ZV_PG0
			out (#F0), a
			ld hl, #0E00
			ld de, zv_pal16
			ld bc, 32
			ldir
			xor a
			out (#F0), a
			ld hl, zv_back
			ld (zo_exhook), hl
			ret
zv_back:
			ld a, 5					; the copper stopped
			out (#8E), a
			ld a, #40
			out (#A0), a
			xor a
			out (#8E), a
			ld a, ZV_PG0
			out (#F0), a
			ld hl, zv_pal16
			ld de, #0E00
			ld bc, 32
			ldir
			xor a
			out (#F0), a
			ret
; zv_cadr - HL = the address in page #40 of a layer's cell: zv_a = the layer, zv_b = x,
; zv_c = y
zv_cadr:
			ld a, (zv_c)
			ld l, a
			ld h, 0
			add hl, hl
			add hl, hl
			add hl, hl
			add hl, hl				; y * 16
			ld d, h
			ld e, l
			add hl, hl
			add hl, hl				; y * 64
			add hl, de				; y * 80
			ld a, (zv_b)
			ld e, a
			ld d, 0
			add hl, de
			ld a, (zv_a)
			or a
			ret z
			ld de, #1000
			add hl, de
			ret
; zv_tput - zv_cnt bytes from zv_src into the tiles' memory at zv_off (0-#FFFF), over
; the pages' edges
zv_tput:
			ld bc, (zv_cnt)
			ld a, b
			or c
			ret z
			ld de, (zv_off)
			ld a, d
			and #3F
			ld d, a					; DE = where in the page
			ld hl, #4000
			or a
			sbc hl, de				; HL = to the page's end
			or a
			sbc hl, bc
			jr nc, zv_tp2			; (all of it fits)
			add hl, bc
			ld b, h
			ld c, l
zv_tp2:
			ld hl, (zv_cnt)
			or a
			sbc hl, bc
			ld (zv_cnt), hl
			ld hl, (zv_off)
			ld a, h
			rlca
			rlca
			and 3
			add a, ZV_TS
			add hl, bc
			ld (zv_off), hl
			ld hl, (zv_src)
			out (#F0), a
			ei						; (a key's code is taken while the bytes go: the handler is in the program's own memory)
			ldir
			di
			xor a
			out (#F0), a
			ld (zv_src), hl
			jr zv_tput
; zv_fill - a block of a layer's cells: zv_a the layer, zv_b x, zv_c y, zv_d the width,
; zv_e the height, zv_f the value
zv_fill:
			call zv_cadr
			ld a, (zv_e)
			or a
			ret z
			ld c, a
			ld a, (zv_d)
			or a
			ret z
			ld a, ZV_PG0
			out (#F0), a
zv_fl_row:
			ld a, (zv_d)
			ld b, a
			ld a, (zv_f)
			push hl
zv_fl_cell:
			ld (hl), a
			inc hl
			djnz zv_fl_cell
			pop hl
			ei						; (a key's code waiting is taken between rows: the keyboard sends each once)
			nop
			di
			ld de, 80
			add hl, de
			dec c
			jr nz, zv_fl_row
			xor a
			out (#F0), a
			ret
; zv_rpu - an instruction into the copper's program: zv_a = its number (0-255), zv_b =
; its low word, zv_c = its high byte
zv_rpu:
			ld a, 5
			out (#8E), a
			ld a, (zv_a)
			out (#A1), a
			ld hl, zv_b
			ld a, (hl)
			out (#A2), a
			inc hl
			ld a, (hl)
			out (#A2), a
			inc hl
			ld a, (hl)
			out (#A2), a
			xor a
			out (#8E), a
			ret

;## zl_vdpfont zl_vdp ntc_plat_data @shared
; ------------------------------------------------------------
; Vdp.Font / Vdp.Font4: the board's text font (page #40, #3000: 12 bytes a character, 8 x
; 12) made into 96 tiles (characters 32-127): each dot two pixels wide, the 12 rows in the
; tile's rows 2-13. zv_a = the first tile, zv_b = the ink, zv_c = the paper, zv_d = 0: 256
; colour tiles (256 bytes each), 1: 16 colour tiles (128 bytes each)
; ------------------------------------------------------------
zv_ftile:		ds 256
zv_fglyph:		ds 12
zv_fch:			db 0
zv_font:
			xor a
			ld (zv_fch), a
zv_fn_ch:
			ld a, (zv_fch)			; the glyph: 12 bytes at #3000 + (32 + n) * 12
			add a, 32
			ld l, a
			ld h, 0
			ld d, h
			ld e, l
			add hl, hl
			add hl, de
			add hl, hl
			add hl, hl
			ld de, #3000
			add hl, de
			ld a, ZV_PG0
			out (#F0), a
			ld de, zv_fglyph
			ld bc, 12
			ldir
			xor a
			out (#F0), a
			ld hl, zv_ftile			; the tile: 2 rows of paper, 12 of the glyph, 2 of paper
			ld b, 2
			call zv_fn_blank
			ld de, zv_fglyph
			ld b, 12
zv_fn_row:
			push bc
			ld a, (de)
			inc de
			ld c, a
			ld b, 8
zv_fn_bit:
			rl c
			ld a, (zv_c)
			jr nc, zv_fn_px
			ld a, (zv_b)
zv_fn_px:
			push bc
			ld b, a
			ld a, (zv_d)
			or a
			ld a, b
			jr z, zv_fn_8
			rlca					; 16 colours: both pixels in one byte
			rlca
			rlca
			rlca
			or b
			ld (hl), a
			inc hl
			jr zv_fn_nx
zv_fn_8:
			ld (hl), a
			inc hl
			ld (hl), a
			inc hl
zv_fn_nx:
			pop bc
			djnz zv_fn_bit
			pop bc
			djnz zv_fn_row
			ld b, 2
			call zv_fn_blank
			ld hl, zv_ftile			; into the tiles' memory: tile (first + n)
			ld (zv_src), hl
			ld a, (zv_fch)
			ld l, a
			ld h, 0
			ld de, (zv_a)
			add hl, de				; the tile's number
			ld a, (zv_d)
			or a
			jr nz, zv_fn_4
			ld h, l					; * 256
			ld l, 0
			ld bc, 256
			jr zv_fn_put
zv_fn_4:
			xor a					; * 128
			srl h
			rr l
			rra
			ld h, l
			ld l, a
			ld bc, 128
zv_fn_put:
			ld (zv_off), hl
			ld (zv_cnt), bc
			call zv_tput
			ld hl, zv_fch
			inc (hl)
			ld a, (hl)
			cp 96
			jp nz, zv_fn_ch
			ret
; B rows of paper at HL
zv_fn_blank:
			ld a, (zv_d)
			or a
			ld a, (zv_c)
			ld c, 16
			jr z, zv_fn_b1
			ld c, a
			rlca
			rlca
			rlca
			rlca
			or c
			ld c, 8
zv_fn_b1:
			push bc
			ld b, c
zv_fn_b2:
			ld (hl), a
			inc hl
			djnz zv_fn_b2
			pop bc
			djnz zv_fn_b1
			ret

;## zl_vdpld zl_vdp ntc_plat_data @shared
; ------------------------------------------------------------
; Vdp.LoadTiles / Vdp.LoadTiles4: a file read straight into the tiles' memory (512 bytes
; at a time through zv_lbuf), from zv_off on. zv_a = the name. HL = 0, or a status
; (FileSystem's numbers: -2 not found, -9 it couldn't be read)
; ------------------------------------------------------------
zv_lbuf:		ds 512
zv_lh:			db 0
zv_load:
			ld bc, (zv_a)
			ld h, 0
			ld l, ZO_OPEN
			call zo_sys
			ld hl, -2
			bit 7, a
			ret nz
			ld (zv_lh), a
zv_ld_lp:
			ld a, (zv_lh)
			ld h, a
			ld de, zv_lbuf
			ld bc, 512
			ld l, ZO_READ
			call zo_sys
			ld hl, -9
			jr nz, zv_ld_end
			ld a, b
			or c
			ld hl, 0
			jr z, zv_ld_end
			push bc
			ld (zv_cnt), bc
			ld hl, zv_lbuf
			ld (zv_src), hl
			call zv_tput
			pop bc
			ld a, b
			cp 2
			jr z, zv_ld_lp			; (512 came: more?)
			ld hl, 0
zv_ld_end:
			push hl
			ld a, (zv_lh)
			ld h, a
			ld l, ZO_CLOSE
			call zo_sys
			pop hl
			ret

;## zl_psg ntc_plat_data @shared
; ------------------------------------------------------------
; zl_psg - the Psg class's (src/lib/zealos/Psg.cls): the video board's four voices. The
; sound's registers are ports #A0-#AF with the board's port bank (#8E) at 3 - put back to
; 0, the text's, after each use (the OS's screen driver expects it there).
;   #AF  which voices the next writes are for (bits 0-3; bit 7: the sample voice)
;   #A0 / #A1  the frequency (Hz * 65536 / 44091)
;   #A2  the wave (0 square, 1 triangle, 2 sawtooth, 3 noise), the square's duty << 5
;   #A3  the volume: bit 7 off, bits 0-1 a quarter, half, three quarters, full
;   #AB / #AC  the voices heard on the left / on the right, #AD held, #AE the master volume
; A voice's 10 bytes: the frequency, the slide, the level (its high byte: the volume *
; 16), the step taken off the level each frame, the frames left, 1 = playing.
; ------------------------------------------------------------
PS_SIZE		equ 10
ps_on:			db 0
ps_v:			ds 4 * PS_SIZE
ps_sp:			dw 0
ps_a:			dw 0
ps_b:			dw 0
ps_c:			dw 0
ps_d:			dw 0
ps_e:			dw 0
; ps_bank - the sound's registers on the ports (the first time: every voice heard both
; sides, the master volume full, nothing held)
ps_bank:
			ld a, 3
			out (#8E), a
			ld a, (ps_on)
			or a
			ret nz
			inc a
			ld (ps_on), a
			ld a, #8F
			out (#AB), a
			out (#AC), a
			xor a
			out (#AD), a
			ld a, #0F
			out (#AE), a
			ld a, #0F				; the four voices: off, a square of half duty
			out (#AF), a
			ld a, #80
			out (#A3), a
			out (#A2), a
			ret
; ps_adr - IX is not used: HL = voice A's (0-3) 10 bytes; C = its bit for #AF
ps_adr:
			and 3
			ld c, 1
			ld hl, ps_v
			or a
			ret z
			ld b, a
			ld de, PS_SIZE
ps_ad1:
			add hl, de
			sla c
			djnz ps_ad1
			ret
; ps_out - voice A as its bytes say: the frequency and the volume written
ps_out:
			call ps_adr
			ld a, c
			out (#AF), a
			ld a, (hl)
			out (#A0), a
			inc hl
			ld a, (hl)
			out (#A1), a
			ld de, 4
			add hl, de				; the level's high byte
			ld a, (hl)
			or a
			jr z, ps_mute
			rlca
			rlca
			and 3
			out (#A3), a
			ret
ps_mute:
			ld a, #80
			out (#A3), a
			ret
; ps_update - a frame on: each playing voice's slide added, its level stepped down
ps_update:
			call ps_bank
			xor a
ps_up1:
			push af
			call ps_adr
			push hl
			ld de, 9
			add hl, de
			ld a, (hl)
			pop hl
			or a
			jr z, ps_up_nx
			push hl
			ld e, (hl)				; the frequency + the slide
			inc hl
			ld d, (hl)
			inc hl
			ld a, (hl)
			inc hl
			push hl
			ld h, (hl)
			ld l, a
			add hl, de
			ex de, hl
			pop hl
			dec hl
			dec hl
			ld (hl), d
			dec hl
			ld (hl), e
			pop hl
			push hl
			ld de, 8
			add hl, de
			ld a, (hl)				; the frames left: 0 = held until stopped
			or a
			jr z, ps_up_wr
			dec (hl)
			jr nz, ps_up_fade
			inc hl					; its last frame: off
			ld (hl), 0
			pop hl
			push hl
			ld de, 4
			add hl, de
			ld (hl), 0
			inc hl
			ld (hl), 0
			jr ps_up_wr
ps_up_fade:
			pop hl
			push hl
			ld de, 4
			add hl, de
			ld e, (hl)
			inc hl
			ld d, (hl)
			inc hl
			ld a, (hl)
			inc hl
			push hl
			ld h, (hl)
			ld l, a					; HL = the step, DE = the level
			ex de, hl
			or a
			sbc hl, de
			jr nc, ps_up_lv
			ld hl, 0
ps_up_lv:
			ex de, hl
			pop hl
			dec hl
			dec hl
			ld (hl), d
			dec hl
			ld (hl), e
ps_up_wr:
			pop hl
			pop af
			push af
			call ps_out
ps_up_nx:
			pop af
			inc a
			cp 4
			jr nz, ps_up1
			xor a
			out (#8E), a
			ret
; ps_play - ps_a = the voice, ps_b = the frequency, ps_c = the slide, ps_d = the volume
; (0-15), ps_e = the frames (0: held)
ps_play:
			call ps_bank
			ld a, (ps_a)
			call ps_adr
			ld de, (ps_b)
			ld (hl), e
			inc hl
			ld (hl), d
			inc hl
			ld de, (ps_c)
			ld (hl), e
			inc hl
			ld (hl), d
			inc hl
			ld (hl), 0
			inc hl
			ld a, (ps_d)
			and 15
			rlca
			rlca
			rlca
			rlca
			ld (hl), a
			inc hl
			push hl
			ld d, a					; the step: the level / the frames (0 frames: none)
			ld e, 0
			ld a, (ps_e)
			or a
			ld hl, 0
			jr z, ps_pl_st
			ld c, a
			ld b, 16
			ex de, hl				; HL = the level, C = the frames: HL / C -> HL
			xor a
ps_pl_dv:
			add hl, hl
			rla
			jr c, ps_pl_d1
			cp c
			jr c, ps_pl_d2
ps_pl_d1:
			sub c
			inc l
ps_pl_d2:
			djnz ps_pl_dv
ps_pl_st:
			ex de, hl
			pop hl
			ld (hl), e
			inc hl
			ld (hl), d
			inc hl
			ld a, (ps_e)
			ld (hl), a
			inc hl
			ld (hl), 1
			ld a, (ps_a)
			call ps_out
			xor a
			out (#8E), a
			ret
; ps_stop - voice A off
ps_stop:
			push af
			call ps_bank
			pop af
			call ps_adr
			ld a, c
			out (#AF), a
			ld a, #80
			out (#A3), a
			ld de, 4
			add hl, de
			xor a
			ld (hl), a
			inc hl
			ld (hl), a
			ld de, 4
			add hl, de
			ld (hl), a
			out (#8E), a
			ret

;## zl_pcm zl_psg ntc_plat_data @shared
; ------------------------------------------------------------
; zl_pcm - the Pcm class's (src/lib/zealos/Pcm.cls) and the Stream class's: the board's
; sample voice. It plays the bytes in its queue of 256 (8 bits, unsigned), one each
; 1 / (44091 / (rate + 1)) of a second, and is silent when the queue is empty.
;   #AF = #80  the next writes are the sample voice's
;   #A0  a byte into the queue      #A1  the rate (0-7)
;   #A2  written: 1 = bytes (not words); read: bit 7 the queue is empty, bit 6 it is full
; ------------------------------------------------------------
pc_ptr:			dw 0
pc_left:		dw 0
pc_sp:			dw 0
pc_rate:		db 3
; pc_bank - the sample voice's registers on the ports
pc_bank:
			call ps_bank
			ld a, #80
			out (#AF), a
			ld a, 1
			out (#A2), a
			ld a, (pc_rate)
			out (#A1), a
			ret
; pc_feed - bytes from HL into the queue until it is full or BC of them are in (255 at
; most a call: the queue holds 256): HL, BC moved on. The registers are on the ports
; (pc_bank)
pc_feed:
			ld a, b
			or a
			ld e, 255
			jr nz, pc_fd1
			or c
			ret z
			ld e, c
pc_fd1:
			push bc
			ld b, e
			ld c, #A0
			ld d, #40
pc_fd2:
			in a, (#A2)				; full?
			and d
			jr nz, pc_fd3
			outi
			jr nz, pc_fd2
pc_fd3:
			ld a, e					; how many went in
			sub b
			pop bc
			ld e, a
			ld a, c
			sub e
			ld c, a
			ret nc
			dec b
			ret
; pc_update - the sample being played: more of it into the queue
pc_update:
			ld bc, (pc_left)
			ld a, b
			or c
			ret z
			call pc_bank
			ld hl, (pc_ptr)
			ld bc, (pc_left)
			call pc_feed
			ld (pc_ptr), hl
			ld (pc_left), bc
			xor a
			out (#8E), a
			ret

;## zl_stream zl_pcm zl_psg ntc_plat_data @shared
; ------------------------------------------------------------
; zl_stream - the Stream class's (src/lib/zealos/Stream.cls): a file of samples played by
; the sample voice as long as the file is - read 512 bytes at a time (the OS's read) and
; put into the voice's queue as it empties; at the file's end, on from its start.
; ------------------------------------------------------------
st_buf:			ds 512
st_h:			db 0				; the file's handle + 1, 0 = none
st_ptr:			dw 0
st_left:		dw 0
st_sp:			dw 0
st_nm:			dw 0
st_once:		db 0				; 1 = the file is played once (closed at its end: Stream.Once), 0 = round and round
; st_open - st_nm = the name. HL = 0, or 1 (not found)
st_open:
			call st_close
			ld bc, (st_nm)
			ld h, 0
			ld l, ZO_OPEN
			call zo_sys
			ld hl, 1
			bit 7, a
			ret nz
			inc a
			ld (st_h), a
			ld hl, 0
			ld (st_left), hl
			call st_fill
			ld hl, 0
			ret
st_close:
			ld a, (st_h)
			or a
			ret z
			dec a
			ld h, a
			xor a
			ld (st_h), a
			ld l, ZO_CLOSE
			jp zo_sys
; st_fill - the queue topped up from the file
st_fill:
			ld a, (st_h)
			or a
			ret z
			ld a, 2					; (the buffer read again at most twice a call)
st_fl_lp:
			push af
			ld hl, (st_left)
			ld a, h
			or l
			call z, st_read
			ld a, (st_h)			; (played once and at its end: closed)
			or a
			jr nz, st_fl_go
			pop af
			ret
st_fl_go:
			call pc_bank
			ld hl, (st_ptr)
			ld bc, (st_left)
			call pc_feed
			ld (st_ptr), hl
			ld (st_left), bc
			xor a
			out (#8E), a
			pop af
			dec a
			ret z
			ld hl, (st_left)		; the buffer went in whole: more
			ld b, a
			ld a, h
			or l
			ld a, b
			jr z, st_fl_lp
			ret
; st_read - the next 512 bytes of the file (from its start again at its end)
st_read:
			call st_rd
			ld a, b
			or c
			ret nz
			ld a, (st_once)			; the end: played once - the file closed (20261208-3)
			or a
			jp nz, st_close
			ld a, (st_h)			; ... or back to the start
			dec a
			ld h, a
			ld bc, 0
			ld d, b
			ld e, c
			xor a					; SEEK_SET
			ld l, ZO_SEEK
			call zo_sys
st_rd:
			ld a, (st_h)
			dec a
			ld h, a
			ld de, st_buf
			ld bc, 512
			ld l, ZO_READ
			call zo_sys
			jr z, st_rd_ok
			ld bc, 0
st_rd_ok:
			ld (st_left), bc
			ld hl, st_buf
			ld (st_ptr), hl
			ret

;## ntc_plat_memtop ntc_plat_data
; ntc_plat_memtop - HL = the first byte the program's arrays and the Memory
; class's heap must not use: #FE00 (the real stack above it)
ntc_plat_memtop:
			ld hl, #FE00
			ret

;## ntc_plat_rmr ntc_plat_data
; ntc_plat_rmr - no CPC gate array: 0. Keeps BC, DE, HL
ntc_plat_rmr:
			xor a
			ret

; ---- the Memory class's banking (the CPC-modelled manager, ntc_mem in ntc_lib_cpc.asm,
; switches platform on these - NTC_ZEAL is defined for this platform too):
;   zl_mem_probe   - the pages: asked of the OS (palloc) until it has no more
;   zl_mem_jbc     - 64K bank -> its page 0's RAM setting
;   zl_mem_se_out  - a RAM setting into the window #4000-#7FFF
;   zl_win         - the same for a program's own asm, as out (c), c
;   zl_mem_bank    - a RAM setting -> its MMU page
; A page is 16K of RAM the OS gives (its number is the MMU's page number: the top 8 bits
; of the address); 4 make a "bank" of 64K as the manager counts. Their numbers are in
; zo_pg in the order got: bank n's page p is zo_pg[n * 4 + p]. The window is the Z80's
; page 1 (port #F1). The OS's own mapping call isn't used for it: it does the same
; write, far slower.
; The RAM setting (BC) is shaped as the CPC's gate-array one, as on the bare machine:
; B = ZL_SETB (1 - never 0, never #7F), C = the bank's ordinal * 8 + 4 + its page (0-3),
; or + 2 for the whole bank.
ZL_SETB		equ 1					; B of a RAM setting
	IF MEM_BANKS > 16
ZL_BANKS	equ 16					; 64K banks at most here (zo_pg: 64 pages)
	ELSE
ZL_BANKS	equ MEM_BANKS
	ENDIF

; zl_mem_probe - pages asked of the OS, 4 at a time (a bank), up to ZL_BANKS banks: a bank
; it can't complete is given back. Sets mem_banks and mem_found. On the real stack
zl_mem_probe:
			xor a
			ld (mem_banks), a
			ld (zo_npg), a
zl_pr_bank:
			ld a, (mem_banks)
			cp ZL_BANKS
			ret nc
			ld b, 4
zl_pr_page:
			push bc
			ld l, ZO_PALLOC			; B = the page's number
			call zo_sys
			ld a, b
			pop bc
			jr nz, zl_pr_short
			ld c, a
			ld a, (zo_npg)
			ld e, a
			ld d, 0
			ld hl, zo_pg
			add hl, de
			ld (hl), c
			inc a
			ld (zo_npg), a
			djnz zl_pr_page
			ld a, (mem_banks)		; a whole bank: found (its number is its ordinal)
			ld e, a
			ld d, 0
			ld hl, mem_found
			add hl, de
			ld (hl), a
			inc a
			ld (mem_banks), a
			jr zl_pr_bank
zl_pr_short:
			ld a, 4					; the OS has no more: the pages of the bank begun given back
			sub b
			ret z
			ld b, a
zl_pr_back:
			push bc
			ld a, (zo_npg)
			dec a
			ld (zo_npg), a
			ld e, a
			ld d, 0
			ld hl, zo_pg
			add hl, de
			ld b, (hl)
			ld l, ZO_PFREE
			call zo_sys
			pop bc
			djnz zl_pr_back
			ret

; zl_mem_jbc - E = a 64K bank (0-63) -> BC = its page 0's RAM setting (B = ZL_SETB,
; C = E * 8 + 4: the four 16K parts step C, as the CPC's #C4 - #C7 do). Keeps DE, HL.
zl_mem_jbc:
			ld a, e
			add a, a
			add a, a
			add a, a
			add a, 4
			ld c, a
			ld b, ZL_SETB
			ret

; zl_mem_bank - BC = a RAM setting -> A = its MMU page: B = #7F (main RAM's own,
; #7FC0) = the program's own #4000-#7FFF; else C = ordinal * 8 + 4 + page ->
; zo_pg[ordinal * 4 + page] (the whole bank's "2" and 0-3: its page 0).
; Keeps BC, DE, HL.
zl_mem_bank:
			ld a, b
			cp #7F
			jr nz, zl_mb_pg
			ld a, (zo_own1)
			ret
zl_mb_pg:
			push de
			push hl
			ld a, c
			and 7
			sub 4
			jr nc, zl_mb_ok
			xor a					; 0-3: page 0
zl_mb_ok:
			ld e, a
			ld a, c
			and #F8
			srl a					; ordinal * 4
			add a, e
			ld e, a
			ld d, 0
			ld hl, zo_pg
			add hl, de
			ld a, (hl)
			pop hl
			pop de
			ret

; zl_win - BC = a RAM setting -> its page into the window #4000-#7FFF (port #F1): what
; out (c), c does with a setting on the CPC - for a program's own asm that switches the
; window itself, outside the Memory class (ntc_rampt is not touched). Keeps every
; register (AF too; interrupts as they were). On the real stack only
zl_win:
			push af
			call zl_mem_bank
			out (#F1), a
			pop af
			ret

; zl_mem_se_out - BC = the RAM setting: its page into the window. Reached by jp
; from mem_se_out; exits through mem_se_end. On the real stack (mem_sel pushed there)
zl_mem_se_out:
			ld (ntc_rampt), bc
			call zl_mem_bank
			out (#F1), a
			jp mem_se_end
