; ============================================================
; NTC Keyword Library - ARM (Cortex-M, Thumb-2), GNU assembler syntax
; (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
; ============================================================
; THREAD
;   r10 is the thread pointer. A keyword ends with NEXT (ldr pc, [r10], #4:
;   the next keyword's address is the next thread word) and takes its
;   operands with POP reg (ldr reg, [r10], #4). Thread words are 32 bits
;   (.long); a keyword's address in one has the Thumb bit (the compiler
;   marks every label that code follows .thumb_func).
;   The thread pointer is NOT the stack pointer here, as it is on the Z80,
;   the 68000 and the 80386: a Cortex-M's interrupt pushes its frame on the
;   stack in use, which would write on the thread. So SP is a real stack the
;   whole time: push, pop and bl can be used anywhere, interrupts are on,
;   there is one mode (Turbo On / Off do nothing) and NTC_RS / NTC_TS are
;   empty. The compiler's 68000 path is used for this CPU too
;   (js/ntc_compiler.js: blnArm, armText).
;
; DATA
;   Integer = 16 bits, Long = 32 bits, little endian. The variables are one
;   block (ntc_ram on, 64K with the arrays) after the code. r9 holds
;   ntc_ram: a 16 bit address (VarPtr, Peek, an array's descriptor) is an
;   offset from it.
;   Lines between ;@ram and ;@rom in a section are its RAM variables: the
;   compiler moves them into the RAM block.
;
; COMPARES
;   Result is the Z flag. Z = true, NZ = false. ldr (so POP and NEXT), str,
;   and the instructions written without an s keep the flags, so a compare
;   keyword's result reaches the next keyword. ntc_true / ntc_false end a
;   keyword with the flag set.
;
; REGISTERS
;   r0-r7, r12 and lr are free in a keyword (nothing is kept from one
;   keyword to the next). r8 and r11 are not used. The compiler's stubs use
;   r0-r5.
;
; SECTIONS
;   ";## name dep dep ..." starts a section, as in the other libraries. The
;   platform file supplies NEXT, POP and the ntc_plat_* routines, called
;   with bl, keeping every register but r0:
;     ntc_plat_putc (r0 = char 32-126), ntc_plat_newline, ntc_plat_backspace,
;     ntc_plat_cls, ntc_plat_mode (r0), ntc_plat_locate (r0 = column, r1 =
;     row, 1 based), ntc_plat_scankey (r0 = key or 0), ntc_plat_getkey (r0,
;     waits), ntc_plat_frame, ntc_plat_ticks (r0), ntc_plat_exit
; ============================================================

;## ntc_data @shared
; ------------------------------------------------------------
; The core every program has
; ------------------------------------------------------------
ntc_next:	NEXT
; a keyword's end with its result: Z = true, NZ = false
ntc_true:
			cmp r0, r0
			NEXT
ntc_false:
			movs r0, #1
			NEXT
;@ram
			.balign 4
ntc_csp:	.long 0					; (the real stack at the start: the platform's exit goes back to it)
ntc_ip:		.long 0
ntc_ivar:	.long 0					; input / inkey / ticks: dest var
ntc_sptr:	.long 0					; printbuf: text pointer
ntc_numbuf:	.space 16				; printint / long print: digits
;@rom

;## ntc_d_inbuf @data
;@ram
			.byte 40				; ntc_inbuf's capacity (as every string variable has)
ntc_inbuf:	.space 41				; inputint: typed text
			.balign 2
;@rom

;## ntc_gstack
; ------------------------------------------------------------
; GOSUB return stack (grows down, 64 levels of thread positions)
; ------------------------------------------------------------
;@ram
			.balign 4
ntc_gsp:	.long ntc_gstack_top
ntc_gstack:	.space 64 * 4
ntc_gstack_top:
;@rom

; ============================================================
; Flow
; ============================================================

;## kw_stop ntc_data ntc_plat_exit @shared
kw_stop:
			bl ntc_plat_exit
ntc_stop_loop:
			b ntc_stop_loop

;## kw_waitkey ntc_data ntc_plat_key
; kw_waitkey - wait for a key (Option PressAnyKeyOnEnd, before kw_stop)
kw_waitkey:
			bl ntc_plat_getkey
			NEXT

;## kw_turbo_on ntc_data @shared
kw_turbo_on:
			NEXT

;## kw_turbo_off ntc_data @shared
kw_turbo_off:
			NEXT

;## kw_irq @shared
kw_irq:
			NEXT

;## kw_goto
;kw_goto, <label>
kw_goto:
			ldr r10, [r10]
			NEXT

;## kw_goto_iffalse
;kw_goto_iffalse, <label>  - branch if NZ (false)
kw_goto_iffalse:
			POP r0
			it ne
			movne r10, r0
			NEXT

;## kw_goto_iftrue
;kw_goto_iftrue, <label>  - branch if Z (true)
kw_goto_iftrue:
			POP r0
			it eq
			moveq r10, r0
			NEXT

;## kw_goto_ifzero
;kw_goto_ifzero, <var>, <label>  - branch if var = 0
kw_goto_ifzero:
			POP r4
			POP r0
			ldrh r1, [r4]
			cmp r1, #0
			it eq
			moveq r10, r0
			NEXT

;## kw_goto_ifnzero
;kw_goto_ifnzero, <var>, <label>  - branch if var <> 0
kw_goto_ifnzero:
			POP r4
			POP r0
			ldrh r1, [r4]
			cmp r1, #0
			it ne
			movne r10, r0
			NEXT

;## kw_gosub ntc_gstack
;kw_gosub, <label>  - return lands on the word after the label
kw_gosub:
			POP r4
			ldr r3, =ntc_gsp
			ldr r5, [r3]
			str r10, [r5, #-4]!
			str r5, [r3]
			mov r10, r4
			NEXT
			.ltorg

;## kw_return ntc_gstack
;kw_return
kw_return:
			ldr r3, =ntc_gsp
			ldr r5, [r3]
			ldr r10, [r5], #4
			str r5, [r3]
			NEXT
			.ltorg

;## ntc_for_jump
; tails for the FOR / NEXT keywords: r10 = thread at the label word
ntc_for_take:
			ldr r10, [r10]
			NEXT
ntc_for_skip:
			add r10, r10, #4
			NEXT

;## kw_forupl ntc_for_jump
;kw_forupl, <var>, <literal limit>, <endlabel>
;  FOR entry, counting up: skip the loop if var > limit
kw_forupl:
			POP r4
			POP r1
			sxth r1, r1
			ldrsh r0, [r4]
			cmp r1, r0
			blt ntc_for_take		; limit < var
			b ntc_for_skip

;## kw_forupv ntc_for_jump
;kw_forupv, <var>, <limit var>, <endlabel>
kw_forupv:
			POP r4
			POP r5
			ldrsh r1, [r5]
			ldrsh r0, [r4]
			cmp r1, r0
			blt ntc_for_take
			b ntc_for_skip

;## kw_fordnl ntc_for_jump
;kw_fordnl, <var>, <literal limit>, <endlabel>
;  FOR entry, counting down: skip the loop if var < limit
kw_fordnl:
			POP r4
			POP r1
			sxth r1, r1
			ldrsh r0, [r4]
			cmp r1, r0
			bgt ntc_for_take		; limit > var
			b ntc_for_skip

;## kw_fordnv ntc_for_jump
;kw_fordnv, <var>, <limit var>, <endlabel>
kw_fordnv:
			POP r4
			POP r5
			ldrsh r1, [r5]
			ldrsh r0, [r4]
			cmp r1, r0
			bgt ntc_for_take
			b ntc_for_skip

;## kw_next1l ntc_for_jump
;kw_next1l, <var>, <literal limit>, <toplabel>
;  NEXT for STEP 1: inc var, back to the top while var <= limit (past 32767: ends)
kw_next1l:
			POP r4
			POP r1
			sxth r1, r1
			ldrsh r0, [r4]
			add r0, r0, #1
			strh r0, [r4]
			cmp r0, #32768
			beq ntc_for_skip
			cmp r1, r0
			bge ntc_for_take		; limit >= var
			b ntc_for_skip

;## kw_next1v ntc_for_jump
;kw_next1v, <var>, <limit var>, <toplabel>
kw_next1v:
			POP r4
			POP r5
			ldrsh r0, [r4]
			add r0, r0, #1
			strh r0, [r4]
			cmp r0, #32768
			beq ntc_for_skip
			ldrsh r1, [r5]
			cmp r1, r0
			bge ntc_for_take
			b ntc_for_skip

; ============================================================
; Assignment and arithmetic (Integer)
; ============================================================

;## kw_ltov
;kw_ltov, <literal>, <destvar>
kw_ltov:
			POP r0
			POP r4
			strh r0, [r4]
			NEXT

;## kw_mulvv
;kw_mulvv, <var1>, <var2>, <destvar>  - low 16 bits
kw_mulvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			mul r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

; ============================================================
; Console output
; ============================================================

;## ntc_printbuf ntc_data ntc_plat_screen
; print the 0 terminated text at r4, then NEXT. ntc_puts: the same as a routine (bl), r4 = the
; text; keeps every register but r0 and r4
ntc_printbuf:
			bl ntc_puts
			NEXT
ntc_puts:
			push {lr}
ntc_pb_lp:
			ldrb r0, [r4], #1
			cmp r0, #0
			beq ntc_pb_end
			bl ntc_plat_putc
			b ntc_pb_lp
ntc_pb_end:
			pop {pc}

;## kw_printstrvar ntc_printbuf
;kw_printstrvar, <straddr>
kw_printstrvar:
			POP r4
			b ntc_printbuf

;## ntc_itoa ntc_data
; ntc_itoa - r0 (signed, 32 bits) as decimal text at r5, 0 ended. A routine (bl). Uses r0-r4;
; r5 = the 0 at the end
ntc_itoa:
			cmp r0, #0
			bge ntc_ia_pos
			mov r1, #'-'
			strb r1, [r5], #1
			rsb r0, r0, #0
ntc_ia_pos:
			mov r2, #10
			ldr r4, =ntc_ia_tmp+11	; digits kept in ntc_ia_tmp backwards
			mov r3, #0
			strb r3, [r4]
ntc_ia_div:
			udiv r1, r0, r2
			mls r3, r1, r2, r0		; the remainder
			add r3, r3, #'0'
			strb r3, [r4, #-1]!
			mov r0, r1
			cmp r0, #0
			bne ntc_ia_div
ntc_ia_cp:
			ldrb r3, [r4], #1
			strb r3, [r5], #1
			cmp r3, #0
			bne ntc_ia_cp
			sub r5, r5, #1
			bx lr
			.ltorg
;@ram
ntc_ia_tmp:	.space 12
;@rom

;## kw_printint ntc_printbuf ntc_itoa
;kw_printint, <var>  - signed decimal
kw_printint:
			POP r4
			ldrsh r0, [r4]
ntc_pi_r0:
			ldr r5, =ntc_numbuf
			bl ntc_itoa
			ldr r4, =ntc_numbuf
			b ntc_printbuf
			.ltorg

;## kw_printnl ntc_data ntc_plat_screen
kw_printnl:
			bl ntc_plat_newline
			NEXT

;## kw_bssinit ntc_data ntc_plat_screen
;kw_bssinit, <start>, <size>  - the start of the main thread: the program's arrays live after
;  the RAM variables. Check they fit under the end of the variables' 64K, then clear them.
;  Too big: a message, the program stops.
kw_bssinit:
			POP r5
			POP r1
			uxth r1, r1
			add r0, r5, r1
			ldr r2, =NTC_RAMEND
			cmp r0, r2
			bhi kw_bs_big
			mov r0, #0
			cmp r1, #0
			beq kw_bs_e
kw_bs_cl:
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_bs_cl
kw_bs_e:
			NEXT
kw_bs_big:
			ldr r4, =kw_bs_txt
			bl ntc_puts
			bl ntc_plat_exit
kw_bs_stop:
			b kw_bs_stop
			.ltorg
kw_bs_txt:	.asciz "Out of memory: arrays"
			.balign 2

;## ntc_capfind ntc_data
; ntc_capfind - the body of a class's Capability(name) keyword. r4 = the name asked for
;   (0 ended), r5 = the result's address, r6 = the class's table: name (capitals, 0
;   ended, then .balign 2), .short value, ..., .byte 0. Matched without regard to case. Found:
;   the value, Z set (true). Not found: 0, NZ. Ends the keyword (NEXT).
ntc_capfind:
ntc_cf_entry:
			ldrb r0, [r6]
			cmp r0, #0
			beq ntc_cf_none
			mov r1, r4
			mov r2, r6
ntc_cf_cmp:
			ldrb r0, [r1], #1
			cmp r0, #'a'
			blo ntc_cf_up
			cmp r0, #'z'
			bhi ntc_cf_up
			sub r0, r0, #32
ntc_cf_up:
			ldrb r3, [r2], #1
			cmp r0, r3
			bne ntc_cf_next
			cmp r0, #0
			bne ntc_cf_cmp
			add r2, r2, #1			; matched: the value after the name (on an even address)
			bic r2, r2, #1
			ldrh r0, [r2]
			strh r0, [r5]
			b ntc_true
ntc_cf_next:
			ldrb r0, [r2, #-1]		; to the end of this name
			cmp r0, #0
			beq ntc_cf_skip
ntc_cf_to0:
			ldrb r0, [r2], #1
			cmp r0, #0
			bne ntc_cf_to0
ntc_cf_skip:
			add r2, r2, #1
			bic r2, r2, #1
			add r6, r2, #2			; past the value
			b ntc_cf_entry
ntc_cf_none:
			mov r0, #0
			strh r0, [r5]
			b ntc_false

;## kw_printnl0 ntc_data ntc_plat_screen
;kw_printnl0  - new line unless the cursor is at the start of a line
kw_printnl0:
			ldr r3, =ntc_curx
			ldrb r0, [r3]
			cmp r0, #0
			beq kw_pn0_end
			bl ntc_plat_newline
kw_pn0_end:
			NEXT
			.ltorg

;## kw_ztov
;kw_ztov, <destvar>
kw_ztov:
			POP r4
			mov r0, #0
			strh r0, [r4]
			NEXT

;## kw_inc
kw_inc:
			POP r4
			ldrh r0, [r4]
			add r0, r0, #1
			strh r0, [r4]
			NEXT

;## kw_dec
kw_dec:
			POP r4
			ldrh r0, [r4]
			sub r0, r0, #1
			strh r0, [r4]
			NEXT

;## kw_vtov
;kw_vtov, <sourcevar>, <destvar>
kw_vtov:
			POP r4
			POP r5
			ldrh r0, [r4]
			strh r0, [r5]
			NEXT

;## kw_cpeqvv
kw_cpeqvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			cmp r0, r1
			NEXT

;## kw_cpeqvl
kw_cpeqvl:
			POP r4
			POP r1
			uxth r1, r1
			ldrh r0, [r4]
			cmp r1, r0
			NEXT

;## ntc_cmp
; tails: r0 = a, r1 = b (16 bits each, any extension), test a <rel> b. Z = true
ntc_cmp_slt:
			sxth r0, r0
			sxth r1, r1
			cmp r0, r1
			blt ntc_true
			b ntc_false
ntc_cmp_sle:
			sxth r0, r0
			sxth r1, r1
			cmp r0, r1
			ble ntc_true
			b ntc_false
ntc_cmp_sgt:
			sxth r0, r0
			sxth r1, r1
			cmp r0, r1
			bgt ntc_true
			b ntc_false
ntc_cmp_sge:
			sxth r0, r0
			sxth r1, r1
			cmp r0, r1
			bge ntc_true
			b ntc_false
ntc_cmp_ult:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			blo ntc_true
			b ntc_false
ntc_cmp_ule:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			bls ntc_true
			b ntc_false
ntc_cmp_ugt:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			bhi ntc_true
			b ntc_false
ntc_cmp_uge:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			bhs ntc_true
			b ntc_false
ntc_cmp_eq:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			NEXT
ntc_cmp_ne:
			uxth r0, r0
			uxth r1, r1
			cmp r0, r1
			bne ntc_true
			b ntc_false

;## kw_cpnevl ntc_cmp
kw_cpnevl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_ne

;## kw_cpnevv ntc_cmp
kw_cpnevv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_ne

;## kw_add
;kw_add, <var1>, <var2>, <destvar>
kw_add:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			add r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_addl
;kw_addl, <var>, <literal>, <destvar>
kw_addl:
			POP r4
			POP r0
			ldrh r1, [r4]
			add r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_mulvl
;kw_mulvl, <var>, <literal>, <destvar>
kw_mulvl:
			POP r4
			POP r0
			ldrh r1, [r4]
			mul r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_subvv
;kw_subvv, <var1>, <var2>, <destvar>  - var1 - var2
kw_subvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			sub r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_sublv
;kw_sublv, <literal>, <var>, <destvar>  - literal - var
kw_sublv:
			POP r0
			POP r5
			ldrh r1, [r5]
			sub r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_negv
kw_negv:
			POP r4
			ldrh r0, [r4]
			rsb r0, r0, #0
			POP r4
			strh r0, [r4]
			NEXT

;## kw_2x
kw_2x:
			POP r4
			ldrh r0, [r4]
			add r0, r0, r0
			POP r4
			strh r0, [r4]
			NEXT

;## kw_4x
kw_4x:
			POP r4
			ldrh r0, [r4]
			lsl r0, r0, #2
			POP r4
			strh r0, [r4]
			NEXT

;## kw_scpgtvl ntc_cmp
kw_scpgtvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_sgt

;## kw_scpltvl ntc_cmp
kw_scpltvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_slt

;## kw_scpltvv ntc_cmp
kw_scpltvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_slt

;## kw_scplevv ntc_cmp
kw_scplevv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_sle

;## kw_scplevl ntc_cmp
kw_scplevl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_sle

;## kw_scpgtvv ntc_cmp
kw_scpgtvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_sgt

;## kw_scpgevl ntc_cmp
kw_scpgevl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_sge

;## kw_scpgevv ntc_cmp
kw_scpgevv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_sge

;## kw_andvv
kw_andvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			and r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_orvv
kw_orvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			orr r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_xorvv
kw_xorvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			eor r0, r0, r1
			POP r4
			strh r0, [r4]
			NEXT

;## kw_notv
kw_notv:
			POP r4
			ldrh r0, [r4]
			mvn r0, r0
			POP r4
			strh r0, [r4]
			NEXT

;## ntc_div
; r0 / r1 (16 bits each, any extension) signed, truncating: r0 = quotient, r2 = remainder (the
; dividend's sign). Divide by zero: quotient 0, remainder = dividend. -32768 / -1: quotient
; -32768, remainder 0 (as the Z80 library). A routine (bl); uses r3
ntc_div:
			sxth r0, r0
			sxth r1, r1
			cmp r1, #0
			beq ntc_div_z
			sdiv r3, r0, r1
			mls r2, r3, r1, r0
			mov r0, r3				; (-32768 / -1 = 32768: -32768 as 16 bits, the remainder 0)
			bx lr
ntc_div_z:
			mov r2, r0
			mov r0, #0
			bx lr

;## kw_modvv ntc_div
;kw_modvv, <var1>, <var2>, <destvar>  - var1 MOD var2
kw_modvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
kw_mod_go:
			bl ntc_div
			POP r4
			strh r2, [r4]
			NEXT

;## kw_modvl ntc_div kw_modvv
kw_modvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b kw_mod_go

;## kw_divvv ntc_div
;kw_divvv, <var1>, <var2>, <destvar>  - var1 \ var2
kw_divvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
kw_div_go:
			bl ntc_div
			POP r4
			strh r0, [r4]
			NEXT

;## kw_divvl ntc_div kw_divvv
;kw_divvl, <var>, <literal>, <destvar>
kw_divvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b kw_div_go

;## kw_ftov
;kw_ftov, <destvar>  - Z flag to var: true = -1, false = 0
kw_ftov:
			ite eq
			mvneq r0, #0
			movne r0, #0
			POP r4
			strh r0, [r4]
			NEXT

;## kw_cls ntc_data ntc_plat_screen
kw_cls:
			bl ntc_plat_cls
			NEXT

;## kw_ticks ntc_data ntc_plat_ticks
;kw_ticks, <destvar>  - the tick count (frames)
kw_ticks:
			POP r4
			bl ntc_plat_ticks
			strh r0, [r4]
			NEXT

;## kw_nextupl ntc_for_jump
;kw_nextupl, <var>, <literal step>, <literal limit>, <toplabel>
;  NEXT for a positive STEP: add, back to the top while var <= limit
kw_nextupl:
			POP r4
			POP r0
			POP r1
			sxth r0, r0
			sxth r1, r1
			ldrsh r2, [r4]
			add r2, r2, r0
			strh r2, [r4]
			sxth r3, r2
			cmp r3, r2
			bne ntc_for_skip		; past 32767 / -32768: ends
			cmp r1, r2
			bge ntc_for_take
			b ntc_for_skip

;## kw_nextdnl ntc_for_jump
;kw_nextdnl, <var>, <literal step>, <literal limit>, <toplabel>
;  NEXT for a negative STEP: add, back to the top while var >= limit
kw_nextdnl:
			POP r4
			POP r0
			POP r1
			sxth r0, r0
			sxth r1, r1
			ldrsh r2, [r4]
			add r2, r2, r0
			strh r2, [r4]
			sxth r3, r2
			cmp r3, r2
			bne ntc_for_skip
			cmp r1, r2
			ble ntc_for_take
			b ntc_for_skip

;## kw_fornext ntc_for_jump
;kw_fornext, <var>, <stepvar>, <limvar>, <toplabel>
;  var += step, loop back while var has not passed lim
kw_fornext:
			POP r4
			POP r5
			POP r6
			ldrsh r0, [r5]
			ldrsh r2, [r4]
			add r2, r2, r0
			strh r2, [r4]
			sxth r3, r2
			cmp r3, r2
			bne ntc_for_skip
			ldrsh r1, [r6]
			cmp r0, #0
			blt kw_fn_neg
			cmp r1, r2
			bge ntc_for_take		; lim >= var
			b ntc_for_skip
kw_fn_neg:
			cmp r1, r2
			ble ntc_for_take		; lim <= var
			b ntc_for_skip

;## kw_forentry ntc_for_jump
;kw_forentry, <var>, <stepvar>, <limvar>, <endlabel>
;  skip the loop if var is already past lim for the step sign
kw_forentry:
			POP r4
			POP r5
			POP r6
			ldrsh r1, [r6]			; lim
			ldrsh r2, [r4]
			ldrsh r0, [r5]
			cmp r0, #0
			blt kw_fe_neg
			cmp r1, r2
			blt ntc_for_take		; lim < var
			b ntc_for_skip
kw_fe_neg:
			cmp r1, r2
			bgt ntc_for_take		; lim > var
			b ntc_for_skip

;## kw_printtab ntc_data ntc_plat_screen
;kw_printtab, <nvar>  - Tab(n) in Print: spaces up to column n (1 based),
;  a new line first when the cursor is already past it. n off the line: nothing
kw_printtab:
			POP r4
			ldrh r5, [r4]
			sub r5, r5, #1
			uxth r5, r5
ntc_pt_go:						; r5 = the column (0 based)
			ldr r6, =ntc_scols
			ldrb r0, [r6]
			cmp r5, r0
			bhs ntc_pt_end			; (also below 0: unsigned)
			ldr r6, =ntc_curx
			ldrb r0, [r6]
			cmp r5, r0
			bhs ntc_pt_lp
			bl ntc_plat_newline
ntc_pt_lp:
			ldrb r0, [r6]
			cmp r5, r0
			bls ntc_pt_end
			mov r0, #' '
			bl ntc_plat_putc
			b ntc_pt_lp
ntc_pt_end:
			NEXT

; ------------------------------------------------------------
; Strings (0 ended; a string variable has its capacity in the byte before it)
; ------------------------------------------------------------

;## kw_strcpy
;kw_strcpy, <destaddr>, <srcaddr>  - cut at the destination's capacity byte
kw_strcpy:
			POP r5
			POP r4
			ldrb r1, [r5, #-1]
ntc_strcpy_lp:						; r4 -> r5, at most r1 chars, then the 0. Ends the keyword
			bl ntc_strcpy_r
			NEXT
ntc_strcpy_r:						; the same as a routine (bl): uses r0, r1, r4, r5; r5 = the 0 at the end
			cmp r1, #0
			beq ntc_strcpy_cut
ntc_strcpy_l2:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #0
			beq ntc_strcpy_z
			subs r1, r1, #1
			bne ntc_strcpy_l2
ntc_strcpy_cut:
			mov r0, #0
			strb r0, [r5]
			bx lr
ntc_strcpy_z:
			sub r5, r5, #1
			bx lr

;## kw_strcpyn kw_strcpy
;kw_strcpyn, <destaddr>, <srcaddr>, <capacity>  - into an array element (no capacity byte)
kw_strcpyn:
			POP r5
			POP r4
			POP r1
			and r1, r1, #0xFF
			b ntc_strcpy_lp

;## kw_strcat kw_strcpy
;kw_strcat, <destaddr>, <srcaddr>  - cut at the destination's capacity byte
kw_strcat:
			POP r5
			POP r4
			ldrb r1, [r5, #-1]
kw_sc_end:
			ldrb r0, [r5]
			cmp r0, #0
			beq ntc_strcpy_lp
			add r5, r5, #1
			subs r1, r1, #1
			bgt kw_sc_end
			NEXT

;## kw_strcmpeq
;kw_strcmpeq, <addr1>, <addr2>  - Z if equal
kw_strcmpeq:
			POP r4
			POP r5
kw_seq_lp:
			ldrb r0, [r4], #1
			ldrb r1, [r5], #1
			cmp r0, r1
			bne kw_seq_no
			cmp r0, #0
			bne kw_seq_lp
kw_seq_no:
			NEXT

;## ntc_strcmp
; r4 = a, r5 = b: compare; back (bl) with the flags of a - b (unsigned bytes): eq equal, lo a < b,
; hi a > b. Uses r0, r1
ntc_strcmp:
			ldrb r0, [r4], #1
			ldrb r1, [r5], #1
			cmp r0, r1
			bne ntc_scm_e
			cmp r0, #0
			bne ntc_strcmp
ntc_scm_e:
			bx lr

;## kw_strcmplt ntc_strcmp
;kw_strcmplt, <a>, <b>  - Z if a < b
kw_strcmplt:
			POP r4
			POP r5
			bl ntc_strcmp
			blo ntc_true
			b ntc_false

;## kw_strcmpgt ntc_strcmp
kw_strcmpgt:
			POP r4
			POP r5
			bl ntc_strcmp
			bhi ntc_true
			b ntc_false

;## kw_strcmple ntc_strcmp
kw_strcmple:
			POP r4
			POP r5
			bl ntc_strcmp
			bls ntc_true
			b ntc_false

;## kw_strcmpge ntc_strcmp
kw_strcmpge:
			POP r4
			POP r5
			bl ntc_strcmp
			bhs ntc_true
			b ntc_false

;## kw_strcmpne ntc_strcmp
kw_strcmpne:
			POP r4
			POP r5
			bl ntc_strcmp
			bne ntc_true
			b ntc_false

;## kw_strucase
;kw_strucase, <dest>, <src>  - UCase$
kw_strucase:
			POP r5
			POP r4
kw_uc_lp:
			ldrb r0, [r4], #1
			cmp r0, #'a'
			blo kw_uc_put
			cmp r0, #'z'
			bhi kw_uc_put
			sub r0, r0, #32
kw_uc_put:
			strb r0, [r5], #1
			cmp r0, #0
			bne kw_uc_lp
			NEXT

;## kw_strlcase
;kw_strlcase, <dest>, <src>  - LCase$
kw_strlcase:
			POP r5
			POP r4
kw_lc_lp:
			ldrb r0, [r4], #1
			cmp r0, #'A'
			blo kw_lc_put
			cmp r0, #'Z'
			bhi kw_lc_put
			add r0, r0, #32
kw_lc_put:
			strb r0, [r5], #1
			cmp r0, #0
			bne kw_lc_lp
			NEXT

;## kw_strlen
;kw_strlen, <straddr>, <destvar>
kw_strlen:
			POP r4
			mov r0, #0
kw_sl_lp:
			ldrb r1, [r4, r0]
			cmp r1, #0
			beq kw_sl_e
			add r0, r0, #1
			b kw_sl_lp
kw_sl_e:
			POP r5
			strh r0, [r5]
			NEXT

;## kw_strcstr ntc_itoa
;kw_strcstr, <dest>, <nvar>  - number to text (CStr, "x" & n)
kw_strcstr:
			POP r5
			POP r4
			ldrsh r0, [r4]
			bl ntc_itoa
			NEXT

;## ntc_getn
; r4 = address of a word: r0 = its value limited to 0..255. A routine (bl). Keeps others.
ntc_getn:
			ldrsh r0, [r4]
			cmp r0, #0
			it lt
			movlt r0, #0
			cmp r0, #255
			it gt
			movgt r0, #255
			bx lr

;## kw_strleft ntc_getn
;kw_strleft, <dest>, <src>, <nvar>  - Left$(src, n)
kw_strleft:
			POP r5
			POP r6
			POP r4
			bl ntc_getn
			mov r4, r6
; copy up to r0 chars from r4 to r5, then the 0. Ends the keyword
ntc_strncpy:
			mov r1, r0
			cmp r1, #0
			beq ntc_sn_end
ntc_sn_lp:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #0
			beq ntc_sn_z
			subs r1, r1, #1
			bne ntc_sn_lp
ntc_sn_end:
			mov r0, #0
			strb r0, [r5]
ntc_sn_z:
			NEXT

;## kw_strmid ntc_getn kw_strleft
;kw_strmid, <dest>, <src>, <startvar>, <lenvar>  - Mid$(src, start, len)
kw_strmid:
			POP r5
			POP r6
			POP r4
			bl ntc_getn
			cmp r0, #0
			it ne
			subne r0, r0, #1
kw_sm_s1:
			cmp r0, #0
			beq kw_sm_len
			ldrb r1, [r6]
			cmp r1, #0
			beq kw_sm_len
			add r6, r6, #1
			sub r0, r0, #1
			b kw_sm_s1
kw_sm_len:
			POP r4
			bl ntc_getn
			mov r4, r6
			b ntc_strncpy

;## kw_strright ntc_getn kw_strleft
;kw_strright, <dest>, <src>, <nvar>  - Right$(src, n)
kw_strright:
			POP r5
			POP r6
			POP r4
			bl ntc_getn
			mov r1, #0
kw_sr_len:
			ldrb r2, [r6, r1]
			cmp r2, #0
			beq kw_sr_got
			add r1, r1, #1
			b kw_sr_len
kw_sr_got:
			subs r1, r1, r0				; len - n
			it mi
			movmi r1, #0
			add r4, r6, r1
			mov r0, #255
			b ntc_strncpy

;## kw_strltrim kw_strleft
;kw_strltrim, <dest>, <src>  - LTrim$
kw_strltrim:
			POP r5
			POP r4
kw_lt_skip:
			ldrb r0, [r4]
			cmp r0, #' '
			bne kw_lt_copy
			add r4, r4, #1
			b kw_lt_skip
kw_lt_copy:
			mov r0, #255
			b ntc_strncpy

;## kw_strrtrim
;kw_strrtrim, <dest>, <src>  - RTrim$
kw_strrtrim:
			POP r5
			POP r4
ntc_rt_go:
			mov r6, r5					; the start
ntc_rt_copy:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #0
			bne ntc_rt_copy
			sub r5, r5, #1				; on the 0
ntc_rt_lp:
			cmp r5, r6
			beq ntc_rt_e
			ldrb r0, [r5, #-1]
			cmp r0, #' '
			bne ntc_rt_e
			mov r0, #0
			strb r0, [r5, #-1]!
			b ntc_rt_lp
ntc_rt_e:
			NEXT

;## kw_strtrim kw_strrtrim
;kw_strtrim, <dest>, <src>  - Trim$
kw_strtrim:
			POP r5
			POP r4
kw_tr_skip:
			ldrb r0, [r4]
			cmp r0, #' '
			bne ntc_rt_go
			add r4, r4, #1
			b kw_tr_skip

;## kw_strspace ntc_getn
;kw_strspace, <dest>, <nvar>  - Space$(n)
kw_strspace:
			POP r5
			POP r4
			bl ntc_getn
			mov r1, #' '
; r0 = count (NTC_STRMAX at most), r1 = char, r5 = dest. Ends the keyword
ntc_strfill:
			cmp r0, #NTC_STRMAX
			it hi
			movhi r0, #NTC_STRMAX
			cmp r0, #0
			beq ntc_sf_e
ntc_sf_lp:
			strb r1, [r5], #1
			subs r0, r0, #1
			bne ntc_sf_lp
ntc_sf_e:
			mov r0, #0
			strb r0, [r5]
			NEXT

;## kw_strstring kw_strspace ntc_getn
;kw_strstring, <dest>, <nvar>, <charvar>  - String$(n, char code)
kw_strstring:
			POP r5
			POP r4
			bl ntc_getn
			POP r4
			ldrb r1, [r4]
			b ntc_strfill

;## kw_strrev
;kw_strrev, <dest>, <src>  - StrReverse
kw_strrev:
			POP r5
			POP r4
			cmp r5, r4
			beq kw_rv_go
			mov r6, r5
kw_rv_cl:
			ldrb r0, [r4], #1
			strb r0, [r6], #1
			cmp r0, #0
			bne kw_rv_cl
kw_rv_go:
			mov r4, r5
kw_rv_end:
			ldrb r0, [r4], #1
			cmp r0, #0
			bne kw_rv_end
			sub r4, r4, #2
kw_rv_sw:
			cmp r5, r4
			bhs kw_rv_done
			ldrb r0, [r5]
			ldrb r1, [r4]
			strb r1, [r5], #1
			strb r0, [r4], #-1
			b kw_rv_sw
kw_rv_done:
			NEXT

;## kw_strreplace
;kw_strreplace, <dest>, <text>, <find>, <with>  - Replace (NTC_STRMAX characters at most)
kw_strreplace:
			POP r7						; dest
			POP r6						; text
			POP r3						; find
			POP r12						; with
			ldr r5, =ntc_rpbuf
			mov r1, #NTC_STRMAX			; room
			ldrb r0, [r3]
			cmp r0, #0
			beq kw_rp_rest
kw_rp_lp:
			ldrb r0, [r6]
			cmp r0, #0
			beq kw_rp_done
			mov r4, #0
kw_rp_m:
			ldrb r0, [r3, r4]
			cmp r0, #0
			beq kw_rp_hit
			ldrb r2, [r6, r4]
			cmp r0, r2
			bne kw_rp_miss
			add r4, r4, #1
			b kw_rp_m
kw_rp_miss:						; one char across
			cmp r1, #0
			beq kw_rp_done
			ldrb r0, [r6], #1
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_rp_lp
kw_rp_hit:
			add r6, r6, r4
			mov r4, r12
kw_rp_w:
			ldrb r0, [r4], #1
			cmp r0, #0
			beq kw_rp_lp
			cmp r1, #0
			beq kw_rp_done
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_rp_w
kw_rp_rest:
			ldrb r0, [r6], #1
			cmp r0, #0
			beq kw_rp_done
			cmp r1, #0
			beq kw_rp_done
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_rp_rest
kw_rp_done:
			mov r0, #0
			strb r0, [r5]
			ldr r4, =ntc_rpbuf
kw_rp_out:
			ldrb r0, [r4], #1
			strb r0, [r7], #1
			cmp r0, #0
			bne kw_rp_out
			NEXT
;@ram
ntc_rpbuf:	.space NTC_STRMAX+1
			.balign 2
;@rom

;## kw_stroct
;kw_stroct, <dest>, <var>  - Oct$ (16 bit unsigned, no leading zeros)
kw_stroct:
			POP r5
			POP r4
			ldrh r0, [r4]
			mov r1, #15					; the digits' shifts: 15 (1 bit), 12, 9, 6, 3, 0
			mov r3, #0					; digit seen
kw_oc_lp:
			lsr r2, r0, r1
			ands r2, r2, #7
			bne kw_oc_out
			cmp r3, #0
			bne kw_oc_out
			cmp r1, #0
			bne kw_oc_skip
kw_oc_out:
			mov r3, #1
			add r2, r2, #'0'
			strb r2, [r5], #1
kw_oc_skip:
			subs r1, r1, #3
			bpl kw_oc_lp
			mov r0, #0
			strb r0, [r5]
			NEXT

;## kw_strhex
;kw_strhex, <dest>, <nvar>  - Hex$(n), no leading zeros
kw_strhex:
			POP r5
			POP r4
			ldrh r0, [r4]
			mov r1, #12					; 4 digits: the shifts 12, 8, 4, 0
			mov r3, #0					; seen
kw_hx_lp:
			lsr r2, r0, r1
			ands r2, r2, #15
			bne kw_hx_out
			cmp r3, #0
			bne kw_hx_out
			cmp r1, #0
			bne kw_hx_next
kw_hx_out:
			mov r3, #1
			add r2, r2, #'0'
			cmp r2, #'9'
			it hi
			addhi r2, r2, #7
			strb r2, [r5], #1
kw_hx_next:
			subs r1, r1, #4
			bpl kw_hx_lp
			mov r0, #0
			strb r0, [r5]
			NEXT

;## kw_strasc
;kw_strasc, <src>, <destvar>  - Asc(src), 0 if empty
kw_strasc:
			POP r4
			ldrb r0, [r4]
			POP r4
			strh r0, [r4]
			NEXT

;## kw_strmidset
;kw_strmidset, <textvar>, <startvar>, <lenvar>, <src>  - Mid$(s, start, len) = src
kw_strmidset:
			POP r5						; text
			POP r4
			ldrsh r0, [r4]				; start
			POP r4
			ldrh r1, [r4]				; len
			POP r4						; src
			cmp r0, #0
			ble kw_ms_e
			cmp r0, #255
			bhi kw_ms_e
			subs r0, r0, #1
			beq kw_ms_at
kw_ms_adv:
			ldrb r2, [r5]
			cmp r2, #0
			beq kw_ms_e
			add r5, r5, #1
			subs r0, r0, #1
			bne kw_ms_adv
kw_ms_at:
			cmp r1, #255
			it hi
			movhi r1, #255
			cmp r1, #0
			beq kw_ms_e
kw_ms_cp:
			ldrb r2, [r5]
			cmp r2, #0
			beq kw_ms_e
			ldrb r0, [r4], #1
			cmp r0, #0
			beq kw_ms_e
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_ms_cp
kw_ms_e:
			NEXT

;## kw_strinstr ntc_getn
;kw_strinstr, <startvar>, <s1>, <s2>, <destvar>  - InStr(start, s1, s2)
kw_strinstr:
			POP r4
			bl ntc_getn
			cmp r0, #0
			it eq
			moveq r0, #1
			POP r6						; s1
			POP r3						; s2
			mov r1, r0
kw_in_adv:
			subs r1, r1, #1
			beq kw_in_try
			ldrb r2, [r6], #1
			cmp r2, #0
			bne kw_in_adv
			b kw_in_nf
kw_in_try:
			mov r4, r6
			mov r5, r3
kw_in_cmp:
			ldrb r1, [r5], #1
			cmp r1, #0
			beq kw_in_found
			ldrb r2, [r4], #1
			cmp r1, r2
			beq kw_in_cmp
			ldrb r2, [r6], #1
			cmp r2, #0
			beq kw_in_nf
			add r0, r0, #1
			b kw_in_try
kw_in_nf:
			mov r0, #0
kw_in_found:
			POP r4
			strh r0, [r4]
			NEXT

;## kw_strinstrrev
;kw_strinstrrev, <text>, <find>, <startvar>, <destvar>  - InStrRev (start -1 = from the end)
kw_strinstrrev:
			POP r6						; text
			POP r3						; find
			POP r4
			ldrsh r7, [r4]				; start
			mov r1, #0
kw_ir_l1:
			ldrb r2, [r6, r1]
			cmp r2, #0
			beq kw_ir_g1
			add r1, r1, #1
			b kw_ir_l1					; r1 = len(text)
kw_ir_g1:
			mov r0, #0
kw_ir_l2:
			ldrb r2, [r3, r0]
			cmp r2, #0
			beq kw_ir_g2
			add r0, r0, #1
			b kw_ir_l2					; r0 = len(find)
kw_ir_g2:
			sub r1, r1, r0
			add r1, r1, #1				; last place it can start (1 based)
			cmp r7, #0
			ble kw_ir_lp
			cmp r7, r1
			bge kw_ir_lp
			mov r1, r7
kw_ir_lp:
			cmp r1, #0
			ble kw_ir_none
			add r4, r6, r1
			sub r4, r4, #1
			mov r5, r3
kw_ir_cmp:
			ldrb r0, [r5], #1
			cmp r0, #0
			beq kw_ir_found
			ldrb r2, [r4], #1
			cmp r0, r2
			beq kw_ir_cmp
			sub r1, r1, #1
			b kw_ir_lp
kw_ir_none:
			mov r1, #0
kw_ir_found:
			POP r4
			strh r1, [r4]
			NEXT

;## ntc_atoi ntc_data
; text at r4 to a number into the var at (ntc_ivar). Spaces first, then - , then
; digits (or &H hex). Ends the keyword.
ntc_atoi:
			mov r0, #0					; value
			mov r2, #0					; minus
ntc_at_sp:
			ldrb r1, [r4]
			cmp r1, #' '
			bne ntc_at_sg
			add r4, r4, #1
			b ntc_at_sp
ntc_at_sg:
			cmp r1, #'-'
			bne ntc_at_amp
			mov r2, #1
			ldrb r1, [r4, #1]!
ntc_at_amp:
			cmp r1, #'&'
			bne ntc_at_dec
			ldrb r1, [r4, #1]
			add r4, r4, #2
			orr r1, r1, #0x20
			cmp r1, #'h'
			bne ntc_at_done
ntc_at_hex:
			ldrb r1, [r4], #1
			subs r1, r1, #'0'
			blo ntc_at_done
			cmp r1, #10
			blo ntc_at_hd
			add r1, r1, #'0'
			orr r1, r1, #0x20
			subs r1, r1, #'a'
			blo ntc_at_done
			cmp r1, #6
			bhs ntc_at_done
			add r1, r1, #10
ntc_at_hd:
			orr r0, r1, r0, lsl #4
			b ntc_at_hex
ntc_at_dec:
			ldrb r1, [r4], #1
			subs r1, r1, #'0'
			blo ntc_at_done
			cmp r1, #10
			bhs ntc_at_done
			add r0, r0, r0, lsl #2		; x 10
			add r0, r1, r0, lsl #1
			b ntc_at_dec
ntc_at_done:
			cmp r2, #0
			it ne
			rsbne r0, r0, #0
			ldr r3, =ntc_ivar
			ldr r4, [r3]
			strh r0, [r4]
			NEXT

;## kw_strval ntc_atoi
;kw_strval, <src>, <destvar>  - Val(src): decimal or &H hex
kw_strval:
			POP r4
			POP r0
			ldr r3, =ntc_ivar
			str r0, [r3]
			b ntc_atoi

; ------------------------------------------------------------
; Arrays
; ------------------------------------------------------------

;## kw_aset
;kw_aset, <arraybase>, <indexvar>, <sourcevar>
kw_aset:
			POP r5
			POP r4
			ldrsh r0, [r4]
			POP r4
			ldrh r1, [r4]
			strh r1, [r5, r0, lsl #1]
			NEXT

;## kw_asetl
;kw_asetl, <arraybase>, <indexvar>, <literal>
kw_asetl:
			POP r5
			POP r4
			ldrsh r0, [r4]
			POP r1
			strh r1, [r5, r0, lsl #1]
			NEXT

;## kw_aget
;kw_aget, <arraybase>, <indexvar>, <destvar>
kw_aget:
			POP r4
			POP r5
			ldrsh r0, [r5]
			POP r5
			ldrh r1, [r4, r0, lsl #1]
			strh r1, [r5]
			NEXT

;## kw_aset8
;kw_aset8, <arraybase>, <indexvar>, <sourcevar>  - set a Byte array element (low byte)
kw_aset8:
			POP r5
			POP r4
			ldrsh r0, [r4]
			POP r4
			ldrb r1, [r4]
			strb r1, [r5, r0]
			NEXT

;## kw_aget8
;kw_aget8, <arraybase>, <indexvar>, <destvar>  - Byte array element (0 .. 255)
kw_aget8:
			POP r4
			POP r5
			ldrsh r0, [r5]
			POP r5
			ldrb r1, [r4, r0]
			strh r1, [r5]
			NEXT

;## kw_l_aset
;kw_l_aset, <arraybase>, <indexvar>, <src>  - set a Long array element
kw_l_aset:
			POP r5
			POP r4
			ldrsh r0, [r4]
			POP r4
			ldr r1, [r4]
			str r1, [r5, r0, lsl #2]
			NEXT

;## kw_l_aget
;kw_l_aget, <arraybase>, <indexvar>, <dest>  - Long array element
kw_l_aget:
			POP r4
			POP r5
			ldrsh r0, [r5]
			POP r5
			ldr r1, [r4, r0, lsl #2]
			str r1, [r5]
			NEXT

;## kw_ubound
;kw_ubound, <descriptor + 2 * (dimension - 1)>, <dest>  - UBound = lower bound + count - 1
kw_ubound:
			POP r4
			ldrh r0, [r4, #2]
			ldrh r1, [r4, #6]
			add r0, r0, r1
			sub r0, r0, #1
			POP r5
			strh r0, [r5]
			NEXT

;## kw_lbound
;kw_lbound, <descriptor + 2 * (dimension - 1)>, <dest>  - LBound
kw_lbound:
			POP r4
			POP r5
			ldrh r0, [r4, #2]
			strh r0, [r5]
			NEXT

;## kw_erase
;kw_erase, <base>, <bytes>  - Erase of a fixed size array: zero it
kw_erase:
			POP r5
			POP r1
			uxth r1, r1
			bl ntc_zerofill
			NEXT
ntc_zerofill:						; r5 = start, r1 = bytes. A routine (bl): uses r0; r5 = the end, r1 = 0
			mov r0, #0
			cmp r1, #0
			beq ntc_zf_e
ntc_zf_lp:
			strb r0, [r5], #1
			subs r1, r1, #1
			bne ntc_zf_lp
ntc_zf_e:
			bx lr

;## kw_redim kw_erase
;kw_redim, <descriptor>, <base>, <lower>, <size>, <count>, <clear>  - ReDim: fill the
;  descriptor (1 dimension); clear <> 0: zero the elements. Descriptor (12 bytes):
;  base (16 bits: from ntc_ram), lower 1, lower 2, count 1, count 2, element size
kw_redim:
			POP r4
			POP r5						; base
			POP r0						; lower
			POP r2						; size
			POP r1						; count
			POP r3						; clear
			sub r6, r5, r9
			strh r6, [r4]
			strh r0, [r4, #2]
			mov r0, #0
			strh r0, [r4, #4]
			strh r1, [r4, #6]
			mov r0, #1
			strh r0, [r4, #8]
			strh r2, [r4, #10]
			uxth r3, r3
			cmp r3, #0
			beq kw_rd_end
			uxth r1, r1
			uxth r2, r2
			mul r1, r1, r2
			bl ntc_zerofill
kw_rd_end:
			NEXT

;## kw_sset kw_strcpy
;kw_sset, <arraybase>, <indexvar>, <src>, <element size>  - array(index) = src, cut at the element
kw_sset:
			POP r5
			POP r4
			ldrh r0, [r4]
			POP r4						; src
			POP r1						; size
			uxth r1, r1
			mla r5, r0, r1, r5
			sub r1, r1, #1				; capacity
			b ntc_strcpy_lp

;## kw_sget
;kw_sget, <arraybase>, <indexvar>, <dest>, <element size>  - dest = array(index)
kw_sget:
			POP r4
			POP r5
			ldrh r0, [r5]
			POP r5						; dest
			POP r1						; size
			uxth r1, r1
			mla r4, r0, r1, r4
			bl ntc_copy
			NEXT
ntc_copy:							; r1 bytes from r4 to r5. A routine (bl): uses r0; r4, r5 past them, r1 = 0
			cmp r1, #0
			beq ntc_cp_e
ntc_cp_lp:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			subs r1, r1, #1
			bne ntc_cp_lp
ntc_cp_e:
			bx lr

; ------------------------------------------------------------
; Array parameters and dynamic arrays. A procedure gets the address of a
; 12 byte descriptor: .short base (16 bits: from ntc_ram), lower bound 1,
; lower bound 2, count 1, count 2, element size.
; ------------------------------------------------------------

;## ntc_paddr
; r4 = descriptor, r5 = index var: r4 = element address, r1 = element size. A routine (bl); uses r0, r2
ntc_paddr:
			ldrh r0, [r5]
			ldrh r2, [r4, #2]
			sub r0, r0, r2				; element number
ntc_pa_tail:						; r0 = element number, r4 = descriptor
			sxth r0, r0
			ldrh r1, [r4, #10]
			ldrh r4, [r4]
			add r4, r4, r9
			mla r4, r0, r1, r4
			bx lr

;## kw_psets ntc_paddr kw_strcpy
;kw_psets, <descriptor>, <indexvar>, <src>  - String parameter array(index) = src
kw_psets:
			POP r4
			POP r5
			bl ntc_paddr
			mov r5, r4
			POP r4
			sub r1, r1, #1
			b ntc_strcpy_lp

;## kw_pset ntc_paddr kw_sget
;kw_pset, <descriptor>, <indexvar>, <src>  - parameter array(index) = src
;  (a Byte element: the Integer's low byte, which is its first)
kw_pset:
			POP r4
			POP r5
			bl ntc_paddr
kw_ps_a:
			mov r5, r4
			POP r4
			bl ntc_copy
			NEXT

;## kw_pget ntc_paddr kw_sget
;kw_pget, <descriptor>, <indexvar>, <dest>  - dest = parameter array(index)
kw_pget:
			POP r4
			POP r5
			bl ntc_paddr
kw_pg_a:
			POP r5
			cmp r1, #1					; a Byte element: into the Integer's low byte
			bne kw_pg_n1
			mov r0, #0
			strb r0, [r5, #1]
kw_pg_n1:
			bl ntc_copy
			NEXT

;## ntc_paddr2 ntc_paddr
; r4 = descriptor, r5 / r6 = the 2 index vars: r4 = element address, r1 = size. A routine (bl)
ntc_paddr2:
			ldrh r0, [r5]
			ldrh r2, [r4, #2]
			sub r0, r0, r2
			ldrh r2, [r4, #8]
			mul r0, r0, r2				; (i - lo1) * count 2
			ldrh r1, [r6]
			ldrh r2, [r4, #4]
			sub r1, r1, r2
			add r0, r0, r1
			b ntc_pa_tail

;## kw_pset2 ntc_paddr2 kw_pset
;kw_pset2, <descriptor>, <index1var>, <index2var>, <src>  - array(i, j) = src
kw_pset2:
			POP r4
			POP r5
			POP r6
			bl ntc_paddr2
			b kw_ps_a

;## kw_pget2 ntc_paddr2 kw_pget
;kw_pget2, <descriptor>, <index1var>, <index2var>, <dest>  - dest = array(i, j)
kw_pget2:
			POP r4
			POP r5
			POP r6
			bl ntc_paddr2
			b kw_pg_a

;## kw_callp
;kw_callp, <addressvar>, <arg>, ...  - CallAddr: jump to the procedure call stub whose
;  number (AddressOf: its place in the program's ntc_aptab) is in the var
kw_callp:
			POP r4
			ldrh r0, [r4]
			ldr r3, =ntc_aptab
			ldr pc, [r3, r0, lsl #2]

;## kw_ltolptr8
;kw_ltolptr8, <literal>, <literaladdr>  - POKE literal, literal
kw_ltolptr8:
			POP r0
			POP r5
			cmp r5, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r5, r5, r9
			strb r0, [r5]
			NEXT

;## kw_lptrtov8
;kw_lptrtov8, <literaladdr>, <destvar>  - PEEK(literal)
kw_lptrtov8:
			POP r4
			cmp r4, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r4, r4, r9
			ldrb r0, [r4]
			POP r5
			strh r0, [r5]
			NEXT

;## ntc_gets ntc_data ntc_plat_screen ntc_plat_key
; line input with echo and backspace. A routine (bl). r6 = buffer (its capacity in the byte
; before it). 0 terminated, then a new line. Uses r0, r1, r3
ntc_gets:
			push {lr}
			ldrb r3, [r6, #-1]			; capacity
			mov r1, #0					; typed
ntc_gs_wait:
			bl ntc_plat_getkey
			cmp r0, #13
			beq ntc_gs_done
			cmp r0, #127
			beq ntc_gs_del
			cmp r0, #8
			beq ntc_gs_del
			cmp r0, #32
			blo ntc_gs_wait
			cmp r1, r3
			bhs ntc_gs_wait
			strb r0, [r6, r1]
			add r1, r1, #1
			bl ntc_plat_putc
			b ntc_gs_wait
ntc_gs_del:
			cmp r1, #0
			beq ntc_gs_wait
			sub r1, r1, #1
			bl ntc_plat_backspace
			b ntc_gs_wait
ntc_gs_done:
			mov r0, #0
			strb r0, [r6, r1]
			bl ntc_plat_newline
			pop {pc}

;## kw_inputstr ntc_gets
;kw_inputstr, <straddr>
kw_inputstr:
			POP r6
			bl ntc_gets
			NEXT

;## kw_inkeys ntc_data ntc_plat_key
;kw_inkeys, <dest>  - Inkey$: the new key press as a string, "" if none
kw_inkeys:
			POP r6
			bl ntc_plat_scankey
			strb r0, [r6]
			mov r0, #0
			strb r0, [r6, #1]
			NEXT

;## kw_sqr
;kw_sqr, <var>, <destvar>  - Sqr: whole number square root (negative gives 0)
kw_sqr:
			POP r4
			ldrsh r0, [r4]
			mov r1, #0
			cmp r0, #0
			blt kw_sq_done
			mov r2, #1
kw_sq_lp:
			subs r0, r0, r2
			blo kw_sq_done
			add r1, r1, #1
			add r2, r2, #2
			b kw_sq_lp
kw_sq_done:
			POP r5
			strh r1, [r5]
			NEXT

;## kw_pow
;kw_pow, <basevar>, <expvar>, <destvar>  - base ^ exp (Integer, low 16 bits; exp < 0 gives 0)
kw_pow:
			POP r4
			ldrh r1, [r4]				; base
			POP r4
			ldrsh r2, [r4]				; exp
			mov r0, #1
			cmp r2, #0
			bge kw_pw_lp
			mov r0, #0
			b kw_pw_st
kw_pw_lp:
			cmp r2, #0
			beq kw_pw_st
			mul r0, r0, r1
			sub r2, r2, #1
			b kw_pw_lp
kw_pw_st:
			POP r5
			strh r0, [r5]
			NEXT

; ------------------------------------------------------------
; Long (32 bit signed, little endian). Every argument is an address
; (a literal is a .long in the program).
; ------------------------------------------------------------

;## kw_l_mov
kw_l_mov:
			POP r4
			POP r5
			ldr r0, [r4]
			str r0, [r5]
			NEXT

;## kw_l_print ntc_itoa ntc_printbuf
kw_l_print:
			POP r4
			ldr r0, [r4]
			ldr r5, =ntc_numbuf
			bl ntc_itoa
			ldr r4, =ntc_numbuf
			b ntc_printbuf

;## kw_l_ltoi
;kw_l_ltoi, <long>, <intdest>  - Long to Integer (low 16 bits)
kw_l_ltoi:
			POP r4
			POP r5
			ldrh r0, [r4]
			strh r0, [r5]
			NEXT

;## kw_l_itol
;kw_l_itol, <intvar>, <dest>  - Integer to Long (sign extended)
kw_l_itol:
			POP r4
			ldrsh r0, [r4]
			POP r5
			str r0, [r5]
			NEXT

;## ntc_ldiv
; r0 / r1 signed, truncating: r0 = quotient, r2 = remainder (the dividend's
; sign). Divide by 0: quotient 0, remainder = dividend. -2147483648 / -1: the
; quotient is -2147483648, remainder 0. A routine (bl); uses r3
ntc_ldiv:
			cmp r1, #0
			beq ntc_ld_z
			sdiv r3, r0, r1
			mls r2, r3, r1, r0
			mov r0, r3
			bx lr
ntc_ld_z:
			mov r2, r0
			mov r0, #0
			bx lr

;## kw_l_mul
kw_l_mul:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			mul r0, r0, r1
kw_lmu_b:
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_div ntc_ldiv kw_l_mul
kw_l_div:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			bl ntc_ldiv
			b kw_lmu_b

;## kw_l_mod ntc_ldiv
kw_l_mod:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			bl ntc_ldiv
			POP r5
			str r2, [r5]
			NEXT

;## kw_l_cpeq
kw_l_cpeq:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			NEXT

;## kw_l_cplt ntc_data
kw_l_cplt:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			blt ntc_true
			b ntc_false

;## kw_l_cple ntc_data
kw_l_cple:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			ble ntc_true
			b ntc_false

;## kw_l_cpgt ntc_data
kw_l_cpgt:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			bgt ntc_true
			b ntc_false

;## kw_l_cpge ntc_data
kw_l_cpge:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			bge ntc_true
			b ntc_false

;## kw_l_cpne ntc_data
kw_l_cpne:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			cmp r0, r1
			bne ntc_true
			b ntc_false

;## kw_l_add
kw_l_add:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			add r0, r0, r1
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_sub
kw_l_sub:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			sub r0, r0, r1
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_and
kw_l_and:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			and r0, r0, r1
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_or
kw_l_or:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			orr r0, r0, r1
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_xor
kw_l_xor:
			POP r4
			POP r5
			ldr r0, [r4]
			ldr r1, [r5]
			eor r0, r0, r1
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_not
kw_l_not:
			POP r4
			ldr r0, [r4]
			mvn r0, r0
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_neg
kw_l_neg:
			POP r4
			ldr r0, [r4]
			rsb r0, r0, #0
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_abs
kw_l_abs:
			POP r4
			ldr r0, [r4]
			cmp r0, #0
			it lt
			rsblt r0, r0, #0
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_sgn
;kw_l_sgn, <a>, <intdest>  - -1, 0 or 1
kw_l_sgn:
			POP r4
			ldr r1, [r4]
ntc_sgn_r1:
			mov r0, #0
			cmp r1, #0
			it gt
			movgt r0, #1
			it lt
			mvnlt r0, #0
			POP r5
			strh r0, [r5]
			NEXT

;## kw_l_pow
;kw_l_pow, <base>, <exp>, <dest>  - Long ^ (low 32 bits; exp < 0 gives 0)
kw_l_pow:
			POP r4
			ldr r1, [r4]				; base
			POP r4
			ldr r2, [r4]				; exp
			mov r0, #1
			cmp r2, #0
			bge kw_lpw_lp
			mov r0, #0
			b kw_lpw_st
kw_lpw_lp:
			cmp r2, #0
			beq kw_lpw_st
			mul r0, r0, r1
			sub r2, r2, #1
			b kw_lpw_lp
kw_lpw_st:
			POP r5
			str r0, [r5]
			NEXT

;## kw_l_val
;kw_l_val, <src>, <destlong>  - Val() to a Long (decimal)
kw_l_val:
			POP r4
			POP r5
ntc_lv_go:
			mov r0, #0
			mov r2, #0
ntc_lv_sp:
			ldrb r1, [r4]
			cmp r1, #' '
			bne ntc_lv_sg
			add r4, r4, #1
			b ntc_lv_sp
ntc_lv_sg:
			cmp r1, #'-'
			bne ntc_lv_dig
			mov r2, #1
			add r4, r4, #1
ntc_lv_dig:
			ldrb r1, [r4], #1
			subs r1, r1, #'0'
			blo ntc_lv_done
			cmp r1, #10
			bhs ntc_lv_done
			add r0, r0, r0, lsl #2
			add r0, r1, r0, lsl #1
			b ntc_lv_dig
ntc_lv_done:
			cmp r2, #0
			it ne
			rsbne r0, r0, #0
			str r0, [r5]
			NEXT

;## kw_l_str ntc_itoa
kw_l_str:
			POP r5
			POP r4
			ldr r0, [r4]
			cmp r0, #0
			blt kw_lst_go
			mov r1, #' '
			strb r1, [r5], #1
kw_lst_go:
			bl ntc_itoa
			NEXT

;## kw_l_cstr ntc_itoa
kw_l_cstr:
			POP r5
			POP r4
			ldr r0, [r4]
			bl ntc_itoa
			NEXT

;## kw_l_hex
;kw_l_hex, <dest>, <long>  - Hex$(Long): upper case, no leading zeros
kw_l_hex:
			POP r5
			POP r4
			ldr r0, [r4]
			mov r1, #28
			mov r3, #0
kw_lhx_lp:
			lsr r2, r0, r1
			ands r2, r2, #15
			bne kw_lhx_out
			cmp r3, #0
			bne kw_lhx_out
			cmp r1, #0
			bne kw_lhx_next
kw_lhx_out:
			mov r3, #1
			add r2, r2, #'0'
			cmp r2, #'9'
			it hi
			addhi r2, r2, #7
			strb r2, [r5], #1
kw_lhx_next:
			subs r1, r1, #4
			bpl kw_lhx_lp
			mov r0, #0
			strb r0, [r5]
			NEXT

; ------------------------------------------------------------
; More integer keywords
; ------------------------------------------------------------

;## kw_absv
kw_absv:
			POP r4
			ldrsh r0, [r4]
			cmp r0, #0
			it lt
			rsblt r0, r0, #0
			POP r5
			strh r0, [r5]
			NEXT

;## kw_sgnv kw_l_sgn
;kw_sgnv, <var>, <destvar>  - -1, 0 or 1
kw_sgnv:
			POP r4
			ldrsh r1, [r4]
			b ntc_sgn_r1

;## kw_andvl
kw_andvl:
			POP r4
			POP r0
			ldrh r1, [r4]
			and r0, r0, r1
			POP r5
			strh r0, [r5]
			NEXT

;## kw_orvl
kw_orvl:
			POP r4
			POP r0
			ldrh r1, [r4]
			orr r0, r0, r1
			POP r5
			strh r0, [r5]
			NEXT

;## kw_xorvl
kw_xorvl:
			POP r4
			POP r0
			ldrh r1, [r4]
			eor r0, r0, r1
			POP r5
			strh r0, [r5]
			NEXT

;## kw_cpgevl ntc_cmp
kw_cpgevl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_uge

;## kw_cpgevv ntc_cmp
kw_cpgevv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_uge

;## kw_cpgtvl ntc_cmp
kw_cpgtvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_ugt

;## kw_cpgtvv ntc_cmp
kw_cpgtvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_ugt

;## kw_cplevl ntc_cmp
kw_cplevl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_ule

;## kw_cplevv ntc_cmp
kw_cplevv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_ule

;## kw_cpltvl ntc_cmp
kw_cpltvl:
			POP r4
			ldrh r0, [r4]
			POP r1
			b ntc_cmp_ult

;## kw_cpltvv ntc_cmp
kw_cpltvv:
			POP r4
			POP r5
			ldrh r0, [r4]
			ldrh r1, [r5]
			b ntc_cmp_ult

;## kw_divlv ntc_div kw_divvv
;kw_divlv, <literal>, <var>, <destvar>
kw_divlv:
			POP r0
			POP r5
			ldrh r1, [r5]
			b kw_div_go

;## kw_modlv ntc_div kw_modvv
kw_modlv:
			POP r0
			POP r5
			ldrh r1, [r5]
			b kw_mod_go

;## kw_nextupv ntc_for_jump
;kw_nextupv, <var>, <literal step>, <limit var>, <toplabel>
kw_nextupv:
			POP r4
			POP r0
			POP r5
			sxth r0, r0
			ldrsh r2, [r4]
			add r2, r2, r0
			strh r2, [r4]
			sxth r3, r2
			cmp r3, r2
			bne ntc_for_skip
			ldrsh r1, [r5]
			cmp r1, r2
			bge ntc_for_take
			b ntc_for_skip

;## kw_nextdnv ntc_for_jump
;kw_nextdnv, <var>, <literal step>, <limit var>, <toplabel>
kw_nextdnv:
			POP r4
			POP r0
			POP r5
			sxth r0, r0
			ldrsh r2, [r4]
			add r2, r2, r0
			strh r2, [r4]
			sxth r3, r2
			cmp r3, r2
			bne ntc_for_skip
			ldrsh r1, [r5]
			cmp r1, r2
			ble ntc_for_take
			b ntc_for_skip

;## kw_callv
;kw_callv, <addrvar>  - run machine code at the address in the var (16 bits: from ntc_ram, the
;  variables' block; Thumb code that ends NEXT)
kw_callv:
			POP r4
			ldrh r0, [r4]
			add r0, r0, r9
			orr r0, r0, #1
			bx r0

;## kw_frame ntc_data ntc_plat_frame
;kw_frame  - wait for the start of the next frame (vertical blank)
kw_frame:
			bl ntc_plat_frame
			NEXT

;## kw_inkey ntc_data ntc_plat_key
;kw_inkey, <destvar>  - new key press or 0, no wait
kw_inkey:
			POP r4
			bl ntc_plat_scankey
			and r0, r0, #0xFF
			strh r0, [r4]
			NEXT

;## kw_inp
;kw_inp, <portvar>, <dest>  - Inp(n): an ARM has no I/O ports - 0
kw_inp:
			POP r4
			POP r5
			mov r0, #0
			strh r0, [r5]
			NEXT

;## kw_out
;kw_out, <portvar>, <valuevar>  - Out n, v: an ARM has no I/O ports - nothing
kw_out:
			POP r4
			POP r4
			NEXT

;## kw_inputint ntc_gets ntc_atoi ntc_d_inbuf
;kw_inputint, <var>  - signed decimal, stops at the first non digit
kw_inputint:
			POP r0
			ldr r3, =ntc_ivar
			str r0, [r3]
			ldr r6, =ntc_inbuf
			bl ntc_gets
			ldr r4, =ntc_inbuf
			b ntc_atoi

;## kw_l_input ntc_gets kw_l_val ntc_d_inbuf
;kw_l_input, <destlong>  - Input to a Long
kw_l_input:
			POP r5
			ldr r6, =ntc_inbuf
			bl ntc_gets
			ldr r4, =ntc_inbuf
			b ntc_lv_go

;## kw_l_printvb ntc_itoa ntc_printbuf
kw_l_printvb:
			POP r4
			ldr r0, [r4]
kw_lpv_go:
			ldr r5, =ntc_numbuf
			cmp r0, #0
			blt kw_lpv_neg
			mov r1, #' '
			strb r1, [r5], #1
kw_lpv_neg:
			bl ntc_itoa
			mov r0, #' '				; a space, then the 0
			strb r0, [r5]
			mov r0, #0
			strb r0, [r5, #1]
			ldr r4, =ntc_numbuf
			b ntc_printbuf

;## kw_printintvb ntc_printbuf ntc_itoa kw_l_printvb
;kw_printintvb, <var>  - Option VBPrint: a space (or the -), the digits, a space
kw_printintvb:
			POP r4
			ldrsh r0, [r4]
			b kw_lpv_go

;## kw_printzone kw_printtab
;kw_printzone  - Option VBPrint: a comma in Print moves to the next 14 column zone
kw_printzone:
			ldr r3, =ntc_curx
			ldrb r0, [r3]
			mov r5, #14
kw_pz_find:
			cmp r5, r0
			bhi kw_pz_got
			add r5, r5, #14
			b kw_pz_find
kw_pz_got:
			ldr r3, =ntc_scols
			ldrb r0, [r3]
			cmp r5, r0
			blo ntc_pt_go
			bl ntc_plat_newline
			NEXT

;## kw_locatell ntc_data ntc_plat_screen
;kw_locatell, <x>, <y>  - 1 based
kw_locatell:
			POP r0
			POP r1
			sxth r0, r0
			sxth r1, r1
			bl ntc_plat_locate
			NEXT

;## kw_locatevv ntc_data ntc_plat_screen
;kw_locatevv, <xvar>, <yvar>
kw_locatevv:
			POP r4
			ldrsh r0, [r4]
			POP r4
			ldrsh r1, [r4]
			bl ntc_plat_locate
			NEXT

;## kw_model ntc_data ntc_plat_screen
;kw_model, <literal>  - clears the screen
kw_model:
			POP r0
			bl ntc_plat_mode
			NEXT

;## kw_modev ntc_data ntc_plat_screen
kw_modev:
			POP r4
			ldrsh r0, [r4]
			bl ntc_plat_mode
			NEXT

;## kw_scrinit ntc_data ntc_plat_screen
kw_scrinit:
			NEXT

;## kw_psets2 ntc_paddr2 kw_psets
;kw_psets2, <descriptor>, <index1var>, <index2var>, <src>  - array(i, j) = src (String)
kw_psets2:
			POP r4
			POP r5
			POP r6
			bl ntc_paddr2
			mov r5, r4
			POP r4
			sub r1, r1, #1
			b ntc_strcpy_lp

; ------------------------------------------------------------
; Peek / Poke / Deek / Doke: a 16 bit address is a place in the variables' 64K
; (from ntc_ram: r9), as VarPtr gives. A literal address the compiler wrote (a Byte
; array's element) is a whole address: anything from 64K up is taken as it is
; ------------------------------------------------------------

;## kw_lptrtov
;kw_lptrtov, <literaladdr>, <destvar>  - DEEK(literal)
kw_lptrtov:
			POP r4
			cmp r4, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r4, r4, r9
			POP r5
			ldrh r0, [r4]
			strh r0, [r5]
			NEXT

;## kw_ltolptr
;kw_ltolptr, <literal>, <literaladdr>  - DOKE literal, literal
kw_ltolptr:
			POP r0
			POP r5
			cmp r5, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r5, r5, r9
			strh r0, [r5]
			NEXT

;## kw_ltovptr
;kw_ltovptr, <literal>, <addrvar>  - DOKE var, literal
kw_ltovptr:
			POP r0
			POP r4
			ldrh r5, [r4]
			strh r0, [r9, r5]
			NEXT

;## kw_ltovptr8
;kw_ltovptr8, <literal>, <addrvar>  - POKE var, literal
kw_ltovptr8:
			POP r0
			POP r4
			ldrh r5, [r4]
			strb r0, [r9, r5]
			NEXT

;## kw_vptrtov
;kw_vptrtov, <addrvar>, <destvar>  - DEEK(var)
kw_vptrtov:
			POP r4
			ldrh r4, [r4]
			POP r5
			ldrh r0, [r9, r4]
			strh r0, [r5]
			NEXT

;## kw_vptrtov8
;kw_vptrtov8, <addrvar>, <destvar>  - PEEK(var)
kw_vptrtov8:
			POP r4
			ldrh r4, [r4]
			ldrb r0, [r9, r4]
			POP r5
			strh r0, [r5]
			NEXT

;## kw_vtolptr
;kw_vtolptr, <sourcevar>, <literaladdr>  - DOKE literal, var
kw_vtolptr:
			POP r4
			POP r5
			cmp r5, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r5, r5, r9
			ldrh r0, [r4]
			strh r0, [r5]
			NEXT

;## kw_vtolptr8
;kw_vtolptr8, <sourcevar>, <literaladdr>  - POKE literal, var
kw_vtolptr8:
			POP r4
			POP r5
			cmp r5, #0x10000			; a number: a place in the variables' 64K; else an address as it is
			it lo
			addlo r5, r5, r9
			ldrb r0, [r4]
			strb r0, [r5]
			NEXT

;## kw_vtovptr
;kw_vtovptr, <sourcevar>, <addrvar>  - DOKE var, var
kw_vtovptr:
			POP r4
			POP r5
			ldrh r5, [r5]
			ldrh r0, [r4]
			strh r0, [r9, r5]
			NEXT

;## kw_vtovptr8
;kw_vtovptr8, <sourcevar>, <addrvar>  - POKE var, var
kw_vtovptr8:
			POP r4
			POP r5
			ldrh r5, [r5]
			ldrb r0, [r4]
			strb r0, [r9, r5]
			NEXT

; ------------------------------------------------------------
; Random (16 bit xorshift 7,9,8 - the Z80 library's sequence)
; ------------------------------------------------------------

;## ntc_rnd_seed
;@ram
ntc_rnd_seed:	.short 1
;@rom

;## kw_rndl ntc_rnd_seed ntc_div
;kw_rndl, <literal>, <destvar>
kw_rndl:
			POP r1
ntc_rnd:
			ldr r3, =ntc_rnd_seed
			ldrb r4, [r3]				; l
			ldrb r5, [r3, #1]			; h
			and r0, r5, #1				; h' = ((h & 1) << 7 | l >> 1) xor h
			lsl r0, r0, #7
			orr r0, r0, r4, lsr #1
			eor r6, r0, r5
			and r0, r4, #1				; l' = ((l & 1) << 7 | h' >> 1) xor l
			lsl r0, r0, #7
			orr r0, r0, r6, lsr #1
			eor r4, r0, r4
			eor r6, r6, r4				; h'' = l' xor h'
			strb r4, [r3]
			strb r6, [r3, #1]
			sxth r1, r1
			cmp r1, #0
			ble ntc_rnd_zero
			orr r0, r4, r6, lsl #8
			bic r0, r0, #0x8000
			bl ntc_div
			POP r5
			strh r2, [r5]
			NEXT
ntc_rnd_zero:
			POP r5
			mov r0, #0
			strh r0, [r5]
			NEXT

;## kw_rndv ntc_rnd_seed ntc_div kw_rndl
;kw_rndv, <nvar>, <destvar>  - 0 .. n-1 (0 if n <= 0)
kw_rndv:
			POP r4
			ldrh r1, [r4]
			b ntc_rnd

;## kw_seedl ntc_rnd_seed
;kw_seedl, <literal>
kw_seedl:
			POP r0
kw_sd_go:
			uxth r0, r0
			cmp r0, #0
			it eq
			moveq r0, #1
			ldr r3, =ntc_rnd_seed
			strh r0, [r3]
			NEXT

;## kw_seedv ntc_rnd_seed kw_seedl
;kw_seedv, <var>  - RANDOMIZE var (0 becomes 1)
kw_seedv:
			POP r4
			ldrh r0, [r4]
			b kw_sd_go

; ------------------------------------------------------------
; More string keywords
; ------------------------------------------------------------

;## kw_strchr
;kw_strchr, <dest>, <nvar>  - Chr$(n)
kw_strchr:
			POP r5
			POP r4
			ldrb r0, [r4]
			strb r0, [r5]
			mov r0, #0
			strb r0, [r5, #1]
			NEXT

;## kw_strstr ntc_itoa
;kw_strstr, <dest>, <nvar>  - Str$(n): a space before 0 and positives
kw_strstr:
			POP r5
			POP r4
			ldrsh r0, [r4]
			cmp r0, #0
			blt kw_st_go
			mov r1, #' '
			strb r1, [r5], #1
kw_st_go:
			bl ntc_itoa
			NEXT

;## kw_strfix
;kw_strfix, <var>, <n>  - String * n after a change: pad with spaces / cut to n
kw_strfix:
			POP r5
			POP r1
			ands r1, r1, #0xFF
			beq kw_sf_end
kw_sf_len:
			ldrb r0, [r5]
			cmp r0, #0
			beq kw_sf_pad
			add r5, r5, #1
			subs r1, r1, #1
			bne kw_sf_len
			b kw_sf_end
kw_sf_pad:
			mov r0, #' '
kw_sf_pl:
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_sf_pl
kw_sf_end:
			mov r0, #0
			strb r0, [r5]
			NEXT

;## ntc_fmt ntc_data
; Format$ with a number pattern. ntc_fmbuf holds "-123"; the thread has
; <mindigits>, <group>, <prefix>, <suffix>. r5 = the dest. Ends the keyword
ntc_fm_common:
			POP r6						; mindigits
			POP r3						; group
			POP r1						; prefix
			ldr r4, =ntc_fmbuf
			ldrb r0, [r4]
			cmp r0, #'-'
			bne ntc_fm_pre
			strb r0, [r5], #1
			add r4, r4, #1
ntc_fm_pre:
			ldrb r0, [r1], #1
			cmp r0, #0
			beq ntc_fm_cnt
			strb r0, [r5], #1
			b ntc_fm_pre
ntc_fm_cnt:
			mov r0, #0					; the digits counted
ntc_fm_c1:
			ldrb r2, [r4, r0]
			cmp r2, #0
			beq ntc_fm_c2
			add r0, r0, #1
			b ntc_fm_c1
ntc_fm_c2:
			mov r1, #0					; zeros in front
			and r6, r6, #0xFF
			cmp r6, r0
			it hi
			subhi r1, r6, r0
			add r6, r0, r1				; digits to write
			mov r7, r6
ntc_fm_mod:
			cmp r7, #4
			blo ntc_fm_out
			sub r7, r7, #3
			b ntc_fm_mod				; r7 = digits before the first comma
ntc_fm_out:
			cmp r6, #0
			beq ntc_fm_suf
			cmp r1, #0
			beq ntc_fm_d
			sub r1, r1, #1
			mov r0, #'0'
			strb r0, [r5], #1
			b ntc_fm_nx
ntc_fm_d:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
ntc_fm_nx:
			sub r6, r6, #1
			subs r7, r7, #1
			bne ntc_fm_out
			mov r7, #3
			cmp r6, #0
			beq ntc_fm_suf
			cmp r3, #0
			beq ntc_fm_out
			mov r0, #','
			strb r0, [r5], #1
			b ntc_fm_out
ntc_fm_suf:
			POP r4						; suffix
ntc_fm_s2:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			cmp r0, #0
			bne ntc_fm_s2
			NEXT
;@ram
ntc_fmbuf:	.space 16
;@rom

;## kw_strfmt ntc_fmt ntc_itoa
;kw_strfmt, <dest>, <var>, <mindigits>, <group>, <prefix>, <suffix>  - Format$(n, "0,000")
kw_strfmt:
			POP r7
			POP r4
			ldrsh r0, [r4]
kw_sfm_go:
			ldr r5, =ntc_fmbuf
			bl ntc_itoa
			mov r5, r7
			b ntc_fm_common

;## kw_l_strfmt ntc_fmt ntc_itoa kw_strfmt
;kw_l_strfmt, <dest>, <long>, <mindigits>, <group>, <prefix>, <suffix>  - Format$ of a Long
kw_l_strfmt:
			POP r7
			POP r4
			ldr r0, [r4]
			b kw_sfm_go

;## kw_strjoin
;kw_strjoin, <dest>, <descriptor>, <sep>  - Join(stringarray, sep), NTC_STRMAX characters at most
kw_strjoin:
			POP r7						; dest
			POP r4						; descriptor
			ldrh r6, [r4]				; base (from ntc_ram)
			add r6, r6, r9
			ldrh r3, [r4, #6]			; count
			ldrh r12, [r4, #10]			; element size
			POP r2						; sep
			ldr r5, =ntc_jnbuf
			mov r1, #NTC_STRMAX
			cmp r3, #0
			beq kw_jn_done
kw_jn_el:
			mov r4, r6
kw_jn_c1:
			ldrb r0, [r4], #1
			cmp r0, #0
			beq kw_jn_eend
			cmp r1, #0
			beq kw_jn_done
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_jn_c1
kw_jn_eend:
			add r6, r6, r12
			subs r3, r3, #1
			beq kw_jn_done
			mov r4, r2
kw_jn_c2:
			ldrb r0, [r4], #1
			cmp r0, #0
			beq kw_jn_el
			cmp r1, #0
			beq kw_jn_done
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_jn_c2
kw_jn_done:
			mov r0, #0
			strb r0, [r5]
			ldr r4, =ntc_jnbuf
kw_jn_out:
			ldrb r0, [r4], #1
			strb r0, [r7], #1
			cmp r0, #0
			bne kw_jn_out
			NEXT
;@ram
ntc_jnbuf:	.space NTC_STRMAX+1
			.balign 2
;@rom

;## kw_strlike ntc_data
;kw_strlike, <text>, <pattern>  - Z if text Like pattern: * any run, ? one char,
;  # one digit, [abc] / [a-z] one of, [!abc] none of. Case matters
kw_strlike:
			POP r5						; text
			POP r4						; pattern
			mov r6, #0					; the last * (pattern after it), 0 none
			mov r7, #0					; where the text was then
kw_lk_lp:
			ldrb r2, [r5]				; r2 = the text's character
			cmp r2, #0
			beq kw_lk_end
			ldrb r0, [r4]
			cmp r0, #'*'
			bne kw_lk_one
			add r4, r4, #1
			mov r6, r4
			mov r7, r5
			b kw_lk_lp
kw_lk_one:
			cmp r0, #0
			beq kw_lk_back
			cmp r0, #'?'
			beq kw_lk_ok1
			cmp r0, #'#'
			bne kw_lk_br
			cmp r2, #'0'
			blo kw_lk_back
			cmp r2, #'9'
			bhi kw_lk_back
kw_lk_ok1:
			add r4, r4, #1
			add r5, r5, #1
			b kw_lk_lp
kw_lk_br:
			cmp r0, #'['
			bne kw_lk_lit
			add r4, r4, #1
			mov r1, #0					; r1: ! = 1, r3: hit
			mov r3, #0
			ldrb r0, [r4]
			cmp r0, #'!'
			bne kw_lk_cl
			mov r1, #1
			add r4, r4, #1
kw_lk_cl:
			ldrb r0, [r4]				; r0 = low, r12 = high
			cmp r0, #0
			beq kw_lk_back
			cmp r0, #']'
			beq kw_lk_clend
			mov r12, r0
			add r4, r4, #1
			ldrb lr, [r4]
			cmp lr, #'-'
			bne kw_lk_cmp
			ldrb lr, [r4, #1]
			cmp lr, #']'
			beq kw_lk_cmp				; (a - last in the set: the next turn takes it as a character)
			cmp lr, #0
			beq kw_lk_back
			mov r12, lr
			add r4, r4, #2
kw_lk_cmp:
			cmp r2, r0
			blo kw_lk_cl
			cmp r2, r12
			bhi kw_lk_cl
			mov r3, #1
			b kw_lk_cl
kw_lk_clend:
			add r4, r4, #1
			cmp r3, r1
			beq kw_lk_back
			add r5, r5, #1
			b kw_lk_lp
kw_lk_lit:
			cmp r2, r0
			bne kw_lk_back
			add r4, r4, #1
			add r5, r5, #1
			b kw_lk_lp
kw_lk_back:
			cmp r6, #0
			beq ntc_false
			add r7, r7, #1
			mov r5, r7
			mov r4, r6
			b kw_lk_lp
kw_lk_end:
			ldrb r0, [r4], #1
			cmp r0, #'*'
			beq kw_lk_end
			cmp r0, #0
			NEXT

;## kw_strlset
;kw_strlset, <dest>, <src>  - LSet dest = src: src left in dest's length, spaces after
kw_strlset:
			POP r5
			POP r4
			mov r1, #0
kw_ls_len:
			ldrb r0, [r5, r1]
			cmp r0, #0
			beq kw_ls_go
			add r1, r1, #1
			b kw_ls_len
kw_ls_go:
			cmp r1, #0
			beq kw_ls_e
kw_ls_cp:
			ldrb r0, [r4]
			cmp r0, #0
			beq kw_ls_pad
			add r4, r4, #1
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_ls_cp
kw_ls_e:
			NEXT
kw_ls_pad:
			mov r0, #' '
kw_ls_pl:
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_ls_pl
			NEXT

;## kw_strrset
;kw_strrset, <dest>, <src>  - RSet dest = src: src right in dest's length, spaces before
kw_strrset:
			POP r5
			POP r4
			mov r1, #0
kw_rs_len:
			ldrb r0, [r5, r1]
			cmp r0, #0
			beq kw_rs_l2
			add r1, r1, #1
			b kw_rs_len
kw_rs_l2:
			mov r2, #0
kw_rs_len2:
			ldrb r0, [r4, r2]
			cmp r0, #0
			beq kw_rs_go
			add r2, r2, #1
			b kw_rs_len2
kw_rs_go:
			cmp r1, #0
			beq kw_rs_e
			cmp r2, r1
			bhs kw_rs_cp				; the source as long or longer: its first characters
			sub r1, r1, r2
			mov r0, #' '
kw_rs_pl:
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_rs_pl
			mov r1, r2
			cmp r1, #0
			beq kw_rs_e
kw_rs_cp:
			ldrb r0, [r4], #1
			strb r0, [r5], #1
			subs r1, r1, #1
			bne kw_rs_cp
kw_rs_e:
			NEXT

;## kw_strsplit
;kw_strsplit, <descriptor>, <base>, <capacity>, <text>, <sep>, <element size>  - a() = Split(text, sep)
kw_strsplit:
			ldr r12, =ntc_sp_desc
			POP r0
			str r0, [r12]				; the descriptor
			POP r0
			str r0, [r12, #4]			; the base
			str r0, [r12, #8]			; the element being filled
			POP r0
			uxth r0, r0
			str r0, [r12, #12]			; capacity (elements)
			POP r6						; text
			POP r3						; sep
			POP r0
			uxth r0, r0
			str r0, [r12, #16]			; the element size
			mov r7, #0					; count
			ldrb r0, [r6]
			cmp r0, #0
			beq kw_sp_fin
kw_sp_elem:
			ldr r0, [r12, #12]
			cmp r7, r0
			bhs kw_sp_fin
			add r7, r7, #1
			ldr r5, [r12, #8]
			ldr r1, [r12, #16]
			sub r1, r1, #1				; room in the element
kw_sp_ch:
			ldrb r0, [r6]
			cmp r0, #0
			beq kw_sp_last
			ldrb r0, [r3]
			cmp r0, #0
			beq kw_sp_nosep
			mov r4, #0
kw_sp_m:
			ldrb r0, [r3, r4]
			cmp r0, #0
			beq kw_sp_hit
			ldrb r2, [r6, r4]
			cmp r0, r2
			bne kw_sp_nosep
			add r4, r4, #1
			b kw_sp_m
kw_sp_nosep:
			ldrb r0, [r6], #1
			cmp r1, #0
			beq kw_sp_ch
			strb r0, [r5], #1
			sub r1, r1, #1
			b kw_sp_ch
kw_sp_hit:
			add r6, r6, r4
			mov r0, #0
			strb r0, [r5]
			ldr r0, [r12, #8]
			ldr r1, [r12, #16]
			add r0, r0, r1
			str r0, [r12, #8]
			b kw_sp_elem
kw_sp_last:
			mov r0, #0
			strb r0, [r5]
kw_sp_fin:
			ldr r4, [r12]
			ldr r0, [r12, #4]
			sub r0, r0, r9
			strh r0, [r4]				; the base (from ntc_ram)
			mov r0, #0
			strh r0, [r4, #2]
			strh r0, [r4, #4]
			strh r7, [r4, #6]
			mov r0, #1
			strh r0, [r4, #8]
			ldr r0, [r12, #16]
			strh r0, [r4, #10]
			NEXT
;@ram
			.balign 4
ntc_sp_desc:	.long 0
ntc_sp_base:	.long 0
ntc_sp_el:		.long 0
ntc_sp_cap:		.long 0
ntc_sp_size:	.long 0
;@rom
