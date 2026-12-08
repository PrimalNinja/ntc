; ============================================================
; NTC Platform - Zeal 8-bit Computer, direct hardware (a ROM image)
; (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
; ============================================================
; A program for a Zeal 8-bit Computer with its Zeal Video Board, run from
; the machine's flash ROM in place of Zeal 8-bit OS: nothing of the OS is
; used. The file NTC makes is the ROM's image (sjasmplus --raw=NAME.ROM):
; flash it, or give it to the emulator (zeal-native --rom NAME.ROM).
;
;   - the start: the Z80 starts in the ROM (its first 16K in page 0). The
;     256 bytes before the program (;@head) copy the image to RAM, 16K at a
;     time, put RAM in all four pages and carry on in RAM's copy. From then
;     on the Z80's 64K is RAM pages #20-#23 (the first 64K of the 512K) and
;     the ROM is out of the way. The program is from #0100; the real stack
;     from the top of memory down.
;   - the memory: the MMU's four 16K pages, ports #F0-#F3 (the top 8 bits
;     of a 22 bit address: #00-#1F the ROM, #20-#3F the RAM, #40 on the
;     video board's memory). Option Memory Heap Pages: the 448K above the
;     first 64K as the Memory class's pages and banks, shaped as the CPC's
;     (asm/ntc_plat_zeal.asm); the window is page 1, #4000-#7FFF.
;   - the screen: the video board's text mode through its text controller
;     (ports #A0-#A9 with 0 in #8E): 80 x 40, or 40 x 20 (Mode 0 and 1).
;     The board's own font, its own scroll (a ring of 40 rows).
;   - the keys: the PS/2 keyboard's scan codes (set 2, port #E8), one at an
;     interrupt, turned into characters here (a US layout) and kept in a
;     16 character buffer; which keys are held, for the Keys class.
;   - the interrupts: mode 1 (#0038, in the 256 bytes before the program),
;     from the Z80 PIO's port B (#D1 / #D3): the
;     keyboard's (bit 7) and the video board's frame (bit 6, about 60 a
;     second: Ticks, Frame, the Interrupt statement, interrupt classes).
;     They get in at the safe points only (normal mode), and for a moment
;     whenever a key is asked for or a frame waited for (Turbo too).
;   - #If NTC_ZEAL Then ...
; ============================================================
;@name     Zeal 8-bit Computer - direct hardware (a ROM image: the video board's text, PS/2 keys)
;@org      #0100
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
;@reserved #FE00,#0200	; the real stack, #FE00-#FFFF
; ============================================================

;## ntc_plat_head
; The ROM's first 256 bytes (;@head: before the program's org; the interrupt's
; jump at #0038 is in them, in RAM's copy once the program runs). The Z80 starts
; here with the ROM's first 16K in page 0 and nothing known about the other
; pages. The image goes to RAM a 16K part at a time - the ROM's part in page 1,
; RAM's in page 2 - then RAM is put in pages 1 to 3 and last in page 0: the
; next instruction is RAM's copy of this code, at the same address.
			org #0000
zl_rom:
			di
			ld bc, 256 * (((ntc_end - 1) >> 14) + 1)	; B = the image's 16K parts, C = the part
zl_rm_part:
			ld a, c
			out (#F1), a			; the ROM's part at #4000
			add a, #20
			out (#F2), a			; RAM's at #8000
			exx
			ld hl, #4000
			ld de, #8000
			ld bc, #4000
			ldir
			exx
			inc c
			djnz zl_rm_part
			ld a, #21
			out (#F1), a
			inc a
			out (#F2), a
			inc a
			out (#F3), a
			ld a, #20
			out (#F0), a			; RAM's first 16K: from here on this is the copy
			jp #0100
			ds #0038 - $, #FF
			jp zl_irq				; #0038: the interrupt (mode 1)
			ds #0066 - $, #FF
			retn					; #0066: a non maskable interrupt (nothing on the machine makes one)
			ds #0100 - $, #FF

;## ntc_plat_data
; (the screen's and the keyboard's variables are in ntc_plat_boot, with the code that is
; in every program: ntc_curx, ntc_cury, ntc_scols, ntc_srows, ntc_wrapped)
ntc_irqv:		dw 0			; interrupt classes' counting (ntc_isl_tick), 0 = none
ZL_LDBANKS	equ #0049				; a loader's byte in the start code's page (its fill there is #FF): the 64K
								; banks the program may use, from the first (the loader keeps the rest)

;## ntc_plat_boot @shared
; ------------------------------------------------------------
; ntc_plat_boot - the start (;@boot: the program's first bytes, straight
; after the di at #0100; it runs on into the rest of the start code). The
; interrupts (mode 1, the PIO's port B), the video board's text mode, a
; clear screen. The interrupt handler and the keyboard's code and tables
; are here too: always in page 0, in sight whatever the window holds, and
; in every program (a key must never be missed: its scan code is only
; there until the next one). What the rest of the platform uses of it:
;   zl_ticks  the frames counted (Ticks)        zl_fcnt  the same, a byte
;   zl_hook   called at every frame when not 0 (normal mode's work)
;   zl_kget   A = the next character typed, 0 none
;   zl_kmap   32 bytes, a bit a key: 1 = held (scan code; + 128 the E0 ones)
;   zl_poll   a frame whose interrupt was lost is found and counted
; ------------------------------------------------------------
ntc_plat_boot:
			ld sp, 0
			im 1
			ld a, #03				; the PIO's port B: its interrupt off,
			out (#D3), a
			ld a, #CF				; each bit on its own (mode 3),
			out (#D3), a
			ld a, #EC				; inputs: the keyboard 7, the frame 6, the line 5, UART RX 3, SDA 2
			out (#D3), a
			ld a, #FF
			out (#D1), a
			xor a					; its vector (not used: the Z80 is in mode 1),
			out (#D3), a
			ld a, #83				; the interrupt on,
			out (#D3), a
			ld a, #97				; when any watched bit goes low; a mask follows:
			out (#D3), a
			ld a, #3F				; the keyboard's and the frame's are watched (0)
			out (#D3), a
			xor a
			out (#8E), a			; the video board: the text controller in its I/O bank
			out (#9C), a			; mode 0: text, 640 x 480 (80 x 40)
			out (#A6), a			; no cursor
			ld a, #0F
			out (#A5), a			; white on black
			ld a, #88				; the picture on, an interrupt at each frame
			out (#9D), a
			ld a, 3
			out (#9E), a			; (the frame's and the line's latches cleared)
			in a, (#E8)
			ld (zl_klast), a
			ld ix, zl_bt_cls
			jp zl_cls
zl_bt_cls:
			jp zl_bt_end

ntc_curx:		db 0			; cursor column (0 based)
ntc_cury:		db 0			; cursor row (0 based)
ntc_scols:		db 80			; columns in this mode
ntc_srows:		db 40			; rows
ntc_wrapped:	db 0			; 1 = the last character wrapped to the next line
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
zl_kboot:		db 1			; 1 until the first frame's interrupt (zl_iq_key)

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
			ld hl, zl_kboot			; the first interrupt after the start, before any frame, with the code the
			bit 0, (hl)				; keyboard's register held at the start: an interrupt left waiting from
			jr z, zl_iq_live		; before the program had the machine (a loader's: 20261208-4) - not a key
			ld (hl), 0
			ld hl, zl_klast
			cp (hl)
			jr z, zl_iq_end
zl_iq_live:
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
			xor a					; (a frame has come: any interrupt from now is the program's own)
			ld (zl_kboot), a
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

; zl_cls - the screen cleared, the cursor to its top left: the scroll back to
; 0, then a space in every cell (with no automatic scroll the cursor goes from
; the last cell back to the first). Entered with jp, IX the return. Uses AF, BC, HL
zl_cls:
			xor a
			out (#8E), a
			out (#A3), a
			out (#A4), a
			out (#A1), a
			out (#A2), a
			out (#A9), a
			ld (ntc_curx), a
			ld (ntc_cury), a
			ld (ntc_wrapped), a
			ld a, (ntc_srows)
			ld b, a
zl_cl_row:
			ld a, (ntc_scols)
			ld c, a
			ld a, " "
zl_cl_cell:
			out (#A0), a
			dec c
			jr nz, zl_cl_cell
			ld (ntc_ip), sp			; (a waiting interrupt let in after each row, on the real stack:
			ld sp, (ntc_csp)		; the whole screen takes longer than the keyboard waits)
			ei
			nop
			di
			ld sp, (ntc_ip)
			djnz zl_cl_row
			ld a, #10				; the screen scrolls by itself at its last row
			out (#A9), a
			jp (ix)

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
zl_bt_end:

;## ntc_plat_screen ntc_plat_data ntc_data @shared
; ------------------------------------------------------------
; ntc_plat_putc - A = the character: through the text controller, which moves
; its cursor on and, after the last column, to the next line (scrolling at
; the last row). All of these are entered with jp, the return in IX, and end
; with jp (ix): no call, no push - SP is the program's thread
; ------------------------------------------------------------
ntc_plat_putc:
			ld b, a
			xor a
			out (#8E), a
			ld (ntc_wrapped), a
			ld a, b
			out (#A0), a
			ld hl, ntc_curx
			inc (hl)
			ld a, (ntc_scols)
			cp (hl)
			jr z, ntc_pc_wrap
			jp (ix)
ntc_pc_wrap:
			ld a, 1					; wrapped: a new line straight after does nothing
			ld (ntc_wrapped), a
			jr ntc_nl_moved

; ntc_plat_newline - the next line's first column; nothing straight after a wrap
ntc_plat_newline:
			xor a
			out (#8E), a
			ld a, (ntc_wrapped)
			or a
			jr z, ntc_nl_do
			xor a
			ld (ntc_wrapped), a
			jp (ix)
ntc_nl_do:
			ld a, #11				; the controller's own new line (it scrolls at the last row)
			out (#A9), a
ntc_nl_moved:
			xor a
			ld (ntc_curx), a
			ld hl, ntc_cury
			ld a, (ntc_srows)
			dec a
			cp (hl)
			jr z, ntc_nl_scroll
			inc (hl)
			jp (ix)
ntc_nl_scroll:
			ld a, #18				; the screen scrolled: the row that came round is the new last
			out (#A9), a			; one - blanked (the cursor stopping at its end, not going on)
			ld a, (ntc_scols)
			ld b, a
			ld a, " "
ntc_nl_blank:
			out (#A0), a
			djnz ntc_nl_blank
			xor a
			out (#A2), a
			ld a, #10
			out (#A9), a
			jp (ix)

;## ntc_plat_backspace @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_backspace - back one cell (to the line above from the first column) and blank it
ntc_plat_backspace:
			xor a
			out (#8E), a
			ld (ntc_wrapped), a
			ld a, (ntc_curx)
			or a
			jr nz, ntc_bs_col
			ld a, (ntc_cury)
			or a
			jr z, ntc_bs_none
			dec a
			ld (ntc_cury), a
			out (#A1), a
			ld a, (ntc_scols)
ntc_bs_col:
			dec a
			ld (ntc_curx), a
			out (#A2), a
			ld b, a
			ld a, #18				; (the space must not carry the cursor on from the last column)
			out (#A9), a
			ld a, " "
			out (#A0), a
			ld a, b
			out (#A2), a
			ld a, #10
			out (#A9), a
ntc_bs_none:
			jp (ix)

;## ntc_plat_cls @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_cls - clear the screen, the cursor to its top left
ntc_plat_cls:
			jp zl_cls

;## ntc_plat_mode @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_mode - A = the mode: 0 and 1 the board's 320 x 240 text (40 x 20), 2 (and
; above) its 640 x 480 text (80 x 40). Clears the screen
ntc_plat_mode:
			cp 2
			ld bc, 40 * 256 + 20
			ld a, 1
			jr c, ntc_md_set
			ld bc, 80 * 256 + 40
			xor a
ntc_md_set:
			out (#9C), a
			ld a, b
			ld (ntc_scols), a
			ld a, c
			ld (ntc_srows), a
			jp zl_cls

;## ntc_plat_locate @unit ntc_plat_screen ntc_plat_data ntc_data @shared
; ntc_plat_locate - H = column, L = row, 1 based, kept on the screen
ntc_plat_locate:
			xor a
			out (#8E), a
			ld (ntc_wrapped), a
			ld a, h
			or a
			jr z, ntc_lc_x0
			dec a
ntc_lc_x0:
			ld c, a
			ld a, (ntc_scols)
			dec a
			cp c
			jr c, ntc_lc_xmax
			ld a, c
ntc_lc_xmax:
			ld (ntc_curx), a
			ld a, l
			or a
			jr z, ntc_lc_y0
			dec a
ntc_lc_y0:
			ld c, a
			ld a, (ntc_srows)
			dec a
			cp c
			jr c, ntc_lc_ymax
			ld a, c
ntc_lc_ymax:
			ld (ntc_cury), a
			out (#A1), a
			ld a, (ntc_curx)
			out (#A2), a
			jp (ix)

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

; ntc_plat_getkey - wait for a key, A = its character. The board's cursor
; blinks while it waits
ntc_plat_getkey:
			ld (ntc_ip), sp
			ld sp, (ntc_csp)
			xor a
			out (#8E), a
			ld a, 30
			out (#A6), a
ntc_gk_wait:
			ei
			nop
			di
			call zl_poll
			call zl_kget
			or a
			jr z, ntc_gk_wait
			ld b, a
			xor a
			out (#8E), a
			out (#A6), a
			ld a, b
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
; ntc_plat_exit - End: nothing to go back to (the program is the machine's
; ROM): the cursor shown, the machine stopped until it is reset
; ------------------------------------------------------------
ntc_plat_exit:
			di
			xor a
			out (#8E), a
			dec a
			out (#A6), a
			ld a, (ZL_LDBANKS)		; started by a loader (20261208-4: the image put in RAM by a program of the
			inc a					; machine's own ROM - Zeal 8-bit OS)? Back to that ROM: its first 16K in
			jr z, ntc_ex_stop		; page 0 and its start, from a few bytes at the top of RAM (this code may
			ld hl, zl_ex_rom		; be in page 0 itself)
			ld de, #FFF0
			ld bc, zl_ex_rome - zl_ex_rom
			ldir
			jp #FFF0
zl_ex_rom:
			xor a
			out (#F0), a
			jp 0
zl_ex_rome:
ntc_ex_stop:
			halt
			jr ntc_ex_stop

;## ntc_plat_memtop
; ntc_plat_memtop - HL = the first byte the program's arrays and the Memory class's heap
; in main memory must not use: #FE00 (the real stack above it). Called with call / ret
ntc_plat_memtop:
			ld hl, #FE00
			ret

;## ntc_plat_rmr ntc_plat_data
; ntc_plat_rmr - no CPC gate array: the Memory class's CallBank asks for its ROM / mode
; byte; 0 (CallBank's own switch is the CPC's: not for Zeal programs). Keeps BC, DE, HL
ntc_plat_rmr:
			xor a
			ret

; ---- the Memory class's banking (here, not in the library: only Zeal programs carry it)
; The Zeal's versions of the banking primitives the CPC-modelled Memory
; manager (ntc_mem, in ntc_lib_cpc.asm) switches platform on, as the
; MSX's are in ntc_lib_msx.asm:
;   zl_mem_probe   - the RAM above the program's own 64K (mem_probe's Zeal branch)
;   zl_mem_jbc     - 64K bank -> its page 0's RAM setting (mem_jbc's)
;   zl_mem_se_out  - a RAM setting into the window #4000-#7FFF (mem_se_out's)
;   zl_win         - the same for a program's own asm (CyborgOS), as out (c), c
;   zl_mem_bank    - a RAM setting -> its MMU page number
;
; The machine's RAM is 512K: MMU pages #20-#3F (16K each; a page number is
; the top 8 bits of a 22 bit address). #20-#23 are the program's own 64K.
; The other 28 are 7 banks of 64K: bank ordinal n = pages #24 + n * 4 on.
; The window is the Z80's page 1 (port #F1).
;
; The RAM setting (BC) is shaped as the CPC's gate-array one, as on the Next
; and the MSX, so that the CPC's setting arithmetic (a bank's "C2" setting =
; its page 0's and #F8 or 2; its page n in the window = and #F8 or 4 + n)
; works unchanged: B = ZL_SETB (1 - never 0, never #7F), C = the bank's
; ordinal * 8 + 4 + its page (0-3), or + 2 for the whole bank.
ZL_SETB		equ 1					; B of a Zeal RAM setting (see the top)
ZL_OWN		equ #20					; the program's own 64K: MMU pages #20-#23
ZL_BANK0	equ #24					; the first bank's first page
	IF MEM_BANKS > 7
ZL_BANKS	equ 7					; 64K banks there are (512K less the program's own 64K)
	ELSE
ZL_BANKS	equ MEM_BANKS
	ENDIF

; zl_mem_probe - the banks: every one above the program's own 64K, up to MEM_BANKS.
; Sets mem_banks and mem_found. Called from mem_probe on the real stack
zl_mem_probe:
			ld a, (ZL_LDBANKS)		; a loader's limit (20261208-4): the banks it left free, from the first
			cp ZL_BANKS				; (#FF in the ROM's own image: every one)
			jr c, zl_pr_n
			ld a, ZL_BANKS
zl_pr_n:
			ld (mem_banks), a
			or a
			ret z
			ld hl, mem_found		; the banks found: 0, 1, 2 ...
			ld b, a
			ld e, 0
zl_pr_fl:
			ld (hl), e
			inc hl
			inc e
			djnz zl_pr_fl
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
; #7FC0) = the program's own page 1 (#21); else C = ordinal * 8 + 4 + page ->
; #24 + ordinal * 4 + page (the whole bank's "2" and 0-3: its page 0).
; Keeps BC, DE, HL.
zl_mem_bank:
			ld a, b
			cp #7F
			jr nz, zl_mb_pg
			ld a, ZL_OWN + 1
			ret
zl_mb_pg:
			push de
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
			add a, ZL_BANK0
			pop de
			ret

; zl_win - BC = a RAM setting -> its page into the window #4000-#7FFF (port #F1):
; what out (c), c does with a setting on the CPC - for a program's own asm (CyborgOS)
; that switches the window itself, outside the Memory class (ntc_rampt is not
; touched, as the CPC's out doesn't). Keeps every register, as the out does (AF too;
; interrupts as they were). On the real stack only (call: never from the thread)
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

