; ============================================================
; NTC Platform - Colour Maximite 2 (ARM Cortex-M7), a program MMBasic loads
; (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
; ============================================================
; The program is a loadable program for the Colour Maximite 2's firmware
; (MMBasic 7.00 on: RUN "NAME.APP"): a 64 byte header, the image, its
; relocations (test/cmm2build.js makes the file). The firmware loads the
; image into its memory for programs (a G2: 8 MB at $D1800000, where it is
; linked; a G1 moves it by the relocations), zeroes what follows it and
; calls its first byte with r0 = the start block: the table of the
; firmware's services first. The program uses the machine through that
; table only (the console, the keys, the clock, the end) - the file's
; layout and the table are Inc/cmm2img.h of the firmware (MIT, Peter
; Mather).
;
; The thread pointer is r10; SP is the real stack (the program's own, at the
; top of its memory). r9 = ntc_ram.
;
; The image:
;   +0      the entry (a branch), "NTC2", then two words for the build tool:
;           ntc_ram's and ntc_end's places in the image
;   ...     the start code, threads, keywords, strings
;   ntc_ram the variables, the library's, then (not in the file, zeroed by
;           the loader) the arrays: 64K in all (their addresses are 16 bits
;           from ntc_ram: VarPtr, Peek, descriptors)
;   then    the firmware gives the rest of the program's memory as a heap,
;           with the stack at its top
;
; The console is MMBasic's own (the screen and the serial console, as PRINT
; writes): its size is read at the start from the mode and the font it has.
;
; RUN: test/cmm2run.py runs the file on an emulated Cortex-M7 with a
; stand-in for the firmware's services.
; ============================================================
;@name     Colour Maximite 2 (ARM, a program for MMBasic's RUN)
;@cpu      arm
;@org      0xD1800000
;@ramorg   0
;@ramend   ntc_ram+0x10000
;@text     byte
;@scrinit  0
;@irq      0
;@cols     100
;@rows     50
; ============================================================

;## ntc_md_vectors ntc_cm_boot
; (the 68000 path's name for "what comes first": here the assembler's settings, the two
; macros every keyword uses and the image's first bytes)
			.syntax unified
			.cpu cortex-m7
			.thumb
			.text
			.macro NEXT				; the next keyword
			ldr pc, [r10], #4
			.ltorg
			.endm
			.macro POP reg			; the next thread word
			ldr \reg, [r10], #4
			.endm
; the firmware's services (Inc/cmm2img.h: struct cmm2_services): their places in the table
			.equ NTC_SV_PUTC, 8			; con_putc(c)
			.equ NTC_SV_GETC, 16		; con_getc(): the next key, or -1
			.equ NTC_SV_MICROS, 20		; micros(): 64 bits
			.equ NTC_SV_DELAY, 24		; delay_us(us)
			.equ NTC_SV_POLL, 88		; poll(): 1 once Ctrl-C has been pressed
			.equ NTC_SV_LEAVE, 92		; leave(code)
			.equ NTC_SV_VWAIT, 132		; video_wait()
			.equ NTC_SV_KEYS, 136		; keys_held(keys[7])
			.equ NTC_SV_FONT, 324		; gfx_font(font, scale, &w, &h)
			.equ NTC_SV_BASIC, 368		; basic_cmd(line)
			.equ NTC_SV_TARGET, 372		; gfx_target(target)
			.equ NTC_SV_EVAL, 384		; basic_eval(expr, out)
			.equ NTC_CMAPI, 12			; the services' version the program needs
ntc_cm_image:
			b.w ntc_cm_entry
			.ascii "NTC2"
			.long ntc_ram - ntc_cm_image	; (test/cmm2build.js: the variables' place,
			.long ntc_end - ntc_cm_image	; and the image's end)
			.long NTC_CMAPI

;## ntc_cm_boot ntc_plat_data ntc_data ntc_plat_screen ntc_cm_svc
; the firmware calls here: r0 = the start block (its first word: the services)
ntc_cm_entry:
			push {r3-r11, lr}
			ldr r9, =ntc_ram
			ldr r3, =ntc_csp
			mov r2, sp
			str r2, [r3]
			ldr r3, =ntc_cm_block
			str r0, [r3]
			ldr r1, [r0]
			str r1, [r3, #4]			; ntc_cm_svc
			ldr r2, [r1]				; the firmware's version of the services
			cmp r2, #NTC_CMAPI
			bhs ntc_cm_ok
			ldr r4, =ntc_cm_old
ntc_cm_oldp:
			ldrb r0, [r4], #1
			cmp r0, #0
			beq ntc_cm_oldx
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			b ntc_cm_oldp
ntc_cm_oldx:
			mov r0, #1
			pop {r3-r11, pc}
ntc_cm_ok:
			mov r12, #NTC_SV_MICROS		; the clock's start
			bl ntc_cm_call
			ldr r3, =ntc_cm_last
			str r0, [r3]
			bl ntc_cm_size
			b ntc_start
			.ltorg
ntc_cm_old:	.asciz "This program needs newer firmware\r\n"
			.balign 2

; the console's size from MMBasic's mode and font: ntc_scols, ntc_srows, ntc_cm_fw, ntc_cm_fh
ntc_cm_size:
			push {r4-r6, lr}
			ldr r6, =ntc_cm_fw
			mov r0, #0
			mov r1, #0
			mov r2, r6
			add r3, r6, #4
			mov r12, #NTC_SV_FONT
			bl ntc_cm_call
			ldr r0, =ntc_cm_hres
			bl ntc_cm_num
			ldr r1, [r6]
			cmp r1, #0
			beq ntc_cm_sz_e
			udiv r0, r0, r1
			cmp r0, #255
			it hi
			movhi r0, #255
			cmp r0, #0
			beq ntc_cm_sz_e
			ldr r3, =ntc_scols
			strb r0, [r3]
			ldr r0, =ntc_cm_vres
			bl ntc_cm_num
			ldr r1, [r6, #4]
			cmp r1, #0
			beq ntc_cm_sz_e
			udiv r0, r0, r1
			cmp r0, #255
			it hi
			movhi r0, #255
			cmp r0, #0
			beq ntc_cm_sz_e
			ldr r3, =ntc_srows
			strb r0, [r3]
ntc_cm_sz_e:
			pop {r4-r6, pc}
			.ltorg
; r0 = an MMBasic expression's text: r0 = its value (a whole number, 0 if it has none)
ntc_cm_num:
			push {r4, lr}
			ldr r1, =ntc_cm_buf
			mov r12, #NTC_SV_EVAL
			bl ntc_cm_call
			mov r2, r0
			mov r0, #0
			cmp r2, #0
			bne ntc_cm_nm_e
			ldr r4, =ntc_cm_buf
ntc_cm_nm_sp:
			ldrb r1, [r4], #1
			cmp r1, #' '
			beq ntc_cm_nm_sp
ntc_cm_nm_lp:
			subs r1, r1, #'0'
			blo ntc_cm_nm_e
			cmp r1, #10
			bhs ntc_cm_nm_e
			add r0, r0, r0, lsl #2
			add r0, r1, r0, lsl #1
			ldrb r1, [r4], #1
			b ntc_cm_nm_lp
ntc_cm_nm_e:
			pop {r4, pc}
			.ltorg
ntc_cm_hres:	.asciz "MM.HRES"
ntc_cm_vres:	.asciz "MM.VRES"
			.balign 2

;## ntc_cm_svc ntc_plat_data
; ntc_cm_call - a service of the firmware's: r12 = its place in the table, r0-r3 its arguments
; (4 at most). Back with what it gives in r0 (r1). As any C routine it may change r0-r3 and r12;
; r4-r11 are kept
ntc_cm_call:
			push {r4, lr}
			mov r4, sp
			bic lr, r4, #7				; (the stack on an 8 byte edge for it)
			mov sp, lr
			ldr lr, =ntc_cm_svc
			ldr lr, [lr]
			ldr r12, [lr, r12]
			blx r12
			mov sp, r4
			pop {r4, pc}
			.ltorg

;## ntc_plat_data
;@ram
ntc_curx:		.byte 0				; cursor column (0 based)
ntc_cury:		.byte 0				; cursor row (0 based)
ntc_scols:		.byte 100			; columns (set at the start from MMBasic's mode and font)
ntc_srows:		.byte 50			; rows
ntc_wrapped:	.byte 0				; 1 = the last character wrapped to the next line
			.balign 4
ntc_cm_block:	.long 0				; the start block the firmware gave
ntc_cm_svc:		.long 0				; its table of services
ntc_cm_fw:		.long 8				; the console font's width,
ntc_cm_fh:		.long 12			; and height, in pixels
ntc_cm_last:	.long 0				; the clock (microseconds) at the last tick counted
ntc_ticks:		.short 0			; ticks (60 a second) since the start
			.balign 4
ntc_cm_buf:		.space 256			; a line for MMBasic, a value from it
;@rom

;## ntc_plat_screen ntc_plat_data ntc_data ntc_cm_svc
; ntc_plat_putc - r0 = character: printed at the cursor, a new line after the last column.
; Keeps every register
ntc_plat_putc:
			push {r0-r3, r12, lr}
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			ldr r3, =ntc_curx
			ldrb r0, [r3]
			add r0, r0, #1
			ldrb r1, [r3, #2]
			cmp r0, r1
			bhs ntc_pc_wrap
			strb r0, [r3]
			mov r0, #0
			strb r0, [r3, #4]
			pop {r0-r3, r12, pc}
ntc_pc_wrap:
			bl ntc_cm_nl
			mov r0, #1
			strb r0, [r3, #4]
			pop {r0-r3, r12, pc}
			.ltorg
; the console to the start of the next line. Uses r0-r3, r12; r3 = ntc_curx back
ntc_cm_nl:
			push {lr}
			mov r0, #13
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			mov r0, #10
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			ldr r3, =ntc_curx
			mov r0, #0
			strb r0, [r3]
			ldrb r0, [r3, #1]
			add r0, r0, #1
			ldrb r1, [r3, #3]
			cmp r0, r1
			it lo
			strblo r0, [r3, #1]			; (the last row: the firmware scrolls)
			pop {pc}
			.ltorg
; ntc_plat_newline - column 0, next row (scrolls at the bottom); nothing straight after a wrap
ntc_plat_newline:
			push {r0-r3, r12, lr}
			ldr r3, =ntc_curx
			ldrb r0, [r3, #4]
			cmp r0, #0
			beq ntc_nl_do
			mov r0, #0
			strb r0, [r3, #4]
			pop {r0-r3, r12, pc}
ntc_nl_do:
			bl ntc_cm_nl
			pop {r0-r3, r12, pc}
			.ltorg

;## ntc_plat_backspace @unit ntc_plat_screen ntc_plat_data ntc_data
; ntc_plat_backspace - back a column and clear it (not past the line's start)
ntc_plat_backspace:
			push {r0-r4, r12, lr}
			ldr r4, =ntc_curx
			ldrb r0, [r4]
			cmp r0, #0
			beq ntc_bs_e
			sub r0, r0, #1
			strb r0, [r4]
			mov r0, #8
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			mov r0, #' '
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
			mov r0, #8
			mov r12, #NTC_SV_PUTC
			bl ntc_cm_call
ntc_bs_e:
			pop {r0-r4, r12, pc}
			.ltorg

;## ntc_plat_cls @unit ntc_plat_screen ntc_plat_data ntc_data
; ntc_plat_cls - clear the console, the cursor home (MMBasic's CLS)
ntc_plat_cls:
			push {r0-r3, r12, lr}
			ldr r0, =ntc_cm_cls
			mov r12, #NTC_SV_BASIC
			bl ntc_cm_call
			ldr r3, =ntc_curx
			mov r0, #0
			strb r0, [r3]
			strb r0, [r3, #1]
			strb r0, [r3, #4]
			pop {r0-r3, r12, pc}
			.ltorg
ntc_cm_cls:	.asciz "CLS"
			.balign 2

;## ntc_plat_mode @unit ntc_plat_screen ntc_plat_data ntc_data ntc_plat_cls
; ntc_plat_mode - r0 = mode: the console is MMBasic's, in the mode it has, so it clears the screen
ntc_plat_mode:
			b ntc_plat_cls

;## ntc_plat_locate @unit ntc_plat_screen ntc_plat_data ntc_data
; ntc_plat_locate - r0 = column, r1 = row (1 based, kept on the screen): MMBasic's PRINT @(x, y);
; with the place in pixels
ntc_plat_locate:
			push {r0-r7, r12, lr}
			ldr r6, =ntc_curx
			subs r0, r0, #1
			it mi
			movmi r0, #0
			ldrb r2, [r6, #2]
			cmp r0, r2
			it hs
			subhs r0, r2, #1
			subs r1, r1, #1
			it mi
			movmi r1, #0
			ldrb r2, [r6, #3]
			cmp r1, r2
			it hs
			subhs r1, r2, #1
			strb r0, [r6]
			strb r1, [r6, #1]
			mov r2, #0
			strb r2, [r6, #4]
			ldr r2, =ntc_cm_fw
			ldr r3, [r2]
			mul r7, r0, r3				; x in pixels
			ldr r3, [r2, #4]
			mul r6, r1, r3				; y
			ldr r5, =ntc_cm_buf
			ldr r4, =ntc_cm_at
ntc_lo_c1:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #'('
			bne ntc_lo_c1
			mov r0, r7
			bl ntc_cm_dec
			mov r0, #','
			strb r0, [r5], #1
			mov r0, r6
			bl ntc_cm_dec
ntc_lo_c2:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #0
			bne ntc_lo_c2
			ldr r0, =ntc_cm_buf
			mov r12, #NTC_SV_BASIC
			bl ntc_cm_call
			pop {r0-r7, r12, pc}
			.ltorg
ntc_cm_at:	.asciz "PRINT @();"
			.balign 2
; r0 (0-65535) as decimal digits at r5, r5 past them. Uses r0-r3
ntc_cm_dec:
			ldr r2, =10000
			mov r3, #0					; a digit written
ntc_dc_lp:
			udiv r1, r0, r2
			mls r0, r1, r2, r0
			cmp r1, #0
			bne ntc_dc_put
			cmp r3, #0
			bne ntc_dc_put
			cmp r2, #1
			bne ntc_dc_nx
ntc_dc_put:
			mov r3, #1
			add r1, r1, #'0'
			strb r1, [r5], #1
ntc_dc_nx:
			mov r1, #10
			udiv r2, r2, r1
			cmp r2, #0
			bne ntc_dc_lp
			bx lr
			.ltorg

;## ntc_plat_key ntc_data ntc_plat_data ntc_cm_svc ntc_plat_exit
; ntc_plat_scankey - r0 = a key press waiting (its character; 13 Enter; the cursor keys $F0 up,
; $F1 down, $F2 left, $F3 right), or 0. Keeps every other register. Ctrl-C ends the program
ntc_plat_scankey:
			push {r1-r3, r12, lr}
			mov r12, #NTC_SV_POLL		; the firmware sees to the keyboard
			bl ntc_cm_call
			cmp r0, #0
			bne ntc_plat_exit
			mov r12, #NTC_SV_GETC
			bl ntc_cm_call
			cmp r0, #0
			it lt
			movlt r0, #0
			cmp r0, #10
			it eq
			moveq r0, #13
			sub r1, r0, #0x80			; MMBasic's $80-$83: up, down, left, right
			cmp r1, #4
			it lo
			addlo r0, r1, #0xF0
			pop {r1-r3, r12, pc}

; ntc_plat_getkey - wait for a key: r0 = its code
ntc_plat_getkey:
			push {r1-r3, r12, lr}
ntc_gk_lp:
			bl ntc_plat_scankey
			cmp r0, #0
			bne ntc_gk_e
			mov r0, #1000				; a millisecond
			mov r12, #NTC_SV_DELAY
			bl ntc_cm_call
			b ntc_gk_lp
ntc_gk_e:
			pop {r1-r3, r12, pc}

;## ntc_cm_keys ntc_plat_data ntc_cm_svc
; ntc_cm_keydown - r0 = a key (MMBasic's code; 256 + bits: Shift, Control): r0 = -1 if it is held,
; else 0. The Keys class. Uses r0-r3, r12
ntc_cm_keydown:
			push {r4-r6, lr}
			mov r4, r0
			mov r12, #NTC_SV_POLL		; the firmware sees to the keyboard
			bl ntc_cm_call
			ldr r5, =ntc_cm_buf
			mov r0, r5
			mov r12, #NTC_SV_KEYS
			bl ntc_cm_call				; r0 = how many are held
			tst r4, #0x100
			beq ntc_kd_key
			ldr r1, [r5, #24]			; the modifier bits
			and r4, r4, #0xFF
			ands r1, r1, r4
			b ntc_kd_set
ntc_kd_key:
			sub r1, r4, #'A'			; a letter: either case
			cmp r1, #26
			it lo
			orrlo r4, r4, #0x20
			mov r6, r0
			cmp r6, #6
			it hi
			movhi r6, #6
			mov r1, #0
ntc_kd_lp:
			cmp r6, #0
			ble ntc_kd_set0
			ldr r2, [r5], #4
			sub r3, r2, #'A'
			cmp r3, #26
			it lo
			orrlo r2, r2, #0x20
			cmp r2, r4
			beq ntc_kd_yes
			sub r6, r6, #1
			b ntc_kd_lp
ntc_kd_yes:
			mov r1, #1
ntc_kd_set0:
			cmp r1, #0
ntc_kd_set:
			ite ne
			mvnne r0, #0
			moveq r0, #0
			pop {r4-r6, pc}
			.ltorg

;## ntc_cm_gfx ntc_plat_data ntc_cm_svc
; the page MMBasic draws on, for the Graphics class.
; ntc_cm_gtarget - ntc_cm_tgt filled by the firmware: the page's first byte, its width, height,
; bytes a row, bits a pixel (all 0 if there is no display). Uses r0-r3, r12
ntc_cm_gtarget:
			push {lr}
			ldr r0, =ntc_cm_tgt
			mov r12, #NTC_SV_TARGET
			bl ntc_cm_call
			cmp r0, #0
			beq ntc_gt_e
			ldr r3, =ntc_cm_tgt
			mov r0, #0
			str r0, [r3]
			str r0, [r3, #4]
			str r0, [r3, #8]
ntc_gt_e:
			pop {pc}
; ntc_cm_gdot - r0 = x, r1 = y, r2 = the pen: the pixel XORed with it (pen 1: every bit, white).
; Off the page, or a page of fewer than 8 bits a pixel: nothing. Uses r0-r3, r12
ntc_cm_gdot:
			ldr r12, =ntc_cm_tgt
			ldr r3, [r12, #4]
			cmp r0, r3					; (unsigned: below 0 is off it too)
			bhs ntc_gd_e
			ldr r3, [r12, #8]
			cmp r1, r3
			bhs ntc_gd_e
			ldr r3, [r12, #12]
			mul r1, r1, r3
			ldr r3, [r12]
			add r1, r1, r3				; the row
			ldr r3, [r12, #16]
			cmp r2, #1
			it eq
			mvneq r2, #0
			cmp r3, #8
			beq ntc_gd_8
			cmp r3, #16
			beq ntc_gd_16
			cmp r3, #32
			bne ntc_gd_e
			ldr r3, [r1, r0, lsl #2]
			bic r2, r2, #0xFF000000
			eor r3, r3, r2
			str r3, [r1, r0, lsl #2]
			bx lr
ntc_gd_8:
			ldrb r3, [r1, r0]
			eor r3, r3, r2
			strb r3, [r1, r0]
			bx lr
ntc_gd_16:
			ldrh r3, [r1, r0, lsl #1]
			eor r3, r3, r2
			strh r3, [r1, r0, lsl #1]
ntc_gd_e:
			bx lr
			.ltorg
;@ram
			.balign 4
ntc_cm_tgt:		.space 20			; the page: its first byte, width, height, bytes a row, bits a pixel
;@rom

;## ntc_cm_mem ntc_plat_data
; the program's memory past its variables' 64K, up to its stack: the firmware's start block has
; where it is and how much. The Memory class.
; ntc_cm_alloc - r0 = bytes: r0 = a block (an 8 byte edge), or 0. Uses r1-r3
ntc_cm_alloc:
			push {lr}
			bl ntc_cm_heap
			add r0, r0, #7
			bic r0, r0, #7
			sub r3, r2, r1				; left
			cmp r0, r3
			bhi ntc_al_none
			add r3, r1, r0
			ldr r2, =ntc_cm_brk
			str r3, [r2]
			mov r0, r1
			pop {pc}
ntc_al_none:
			mov r0, #0
			pop {pc}
; ntc_cm_left - r0 = the bytes left. Uses r1-r3
ntc_cm_left:
			push {lr}
			bl ntc_cm_heap
			sub r0, r2, r1
			pop {pc}
; r1 = the next free byte, r2 = the end. Uses r3
ntc_cm_heap:
			ldr r3, =ntc_cm_brk
			ldr r1, [r3]
			ldr r2, =ntc_cm_block
			ldr r2, [r2]
			cmp r1, #0
			itt eq
			ldreq r1, [r2, #12]			; the heap the firmware gave
			streq r1, [r3]
			ldr r3, [r2, #12]
			ldr r2, [r2, #16]
			add r2, r2, r3
			bx lr
			.ltorg
;@ram
			.balign 4
ntc_cm_brk:		.long 0				; the Memory class: the next free byte (0: not set up)
;@rom

;## ntc_plat_frame ntc_plat_data ntc_cm_svc ntc_plat_exit
; ntc_plat_frame - wait for the display's next frame. Keeps every register. Ctrl-C ends the program
ntc_plat_frame:
			push {r0-r3, r12, lr}
			mov r12, #NTC_SV_POLL
			bl ntc_cm_call
			cmp r0, #0
			bne ntc_plat_exit
			mov r12, #NTC_SV_VWAIT
			bl ntc_cm_call
			pop {r0-r3, r12, pc}

;## ntc_plat_ticks ntc_plat_data ntc_cm_svc
; ntc_plat_ticks - r0 = ticks since the start, 60 a second (from the firmware's clock: 16,667
; microseconds each). Keeps every other register
ntc_plat_ticks:
			push {r1-r4, r12, lr}
			mov r12, #NTC_SV_MICROS
			bl ntc_cm_call
			ldr r4, =ntc_cm_last
			ldr r1, [r4]
			sub r0, r0, r1				; microseconds since the last tick counted
			ldr r2, =16667
			udiv r3, r0, r2				; whole ticks in them
			mla r1, r3, r2, r1
			str r1, [r4]
			ldrh r0, [r4, #4]			; ntc_ticks
			add r0, r0, r3
			strh r0, [r4, #4]
			uxth r0, r0
			pop {r1-r4, r12, pc}
			.ltorg

;## ntc_plat_exit ntc_plat_data ntc_cm_svc
; ntc_plat_exit - the program ends: back to MMBasic (the firmware's leave)
ntc_plat_exit:
			mov r0, #0
			mov r12, #NTC_SV_LEAVE
			bl ntc_cm_call
ntc_cm_stop:
			b ntc_cm_stop
