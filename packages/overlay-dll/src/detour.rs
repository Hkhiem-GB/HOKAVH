use std::ffi::c_void;
use std::ptr::null_mut;

use windows_sys::Win32::System::Memory::{
    MEM_COMMIT, MEM_RESERVE, PAGE_EXECUTE_READWRITE, VirtualAlloc, VirtualProtect,
};

fn modrm_len(bytes: &[u8], idx: usize, addr_size_32: bool) -> Option<(usize, bool)> {
    let modrm = *bytes.get(idx)?;
    let mod_bits = modrm >> 6;
    let rm = modrm & 0x07;

    if addr_size_32 {
        return None;
    }

    let mut len = 1usize; // byte ModRM
    let mut uses_rip = false;

    if mod_bits != 3 && rm == 4 {
        // Có byte SIB
        let sib = *bytes.get(idx + len)?;
        len += 1;
        if mod_bits == 0 && (sib & 0x07) == 5 {
            len += 4;
        }
    } else if mod_bits == 0 && rm == 5 {
        // [rip + disp32]
        len += 4;
        uses_rip = true;
    }

    match mod_bits {
        1 => len += 1,
        2 => len += 4,
        _ => {}
    }

    Some((len, uses_rip))
}

/// Giải mã độ dài 1 lệnh x86-64 thông dụng trong prologue hàm Windows.
/// Trả về `None` nếu gặp lệnh rẽ nhánh hoặc địa chỉ tương đối RIP chưa hỗ trợ để tránh hook sai.
fn decode_x64_insn_len(bytes: &[u8]) -> Option<usize> {
    let mut i = 0usize;

    // Legacy prefixes
    while let Some(&b) = bytes.get(i) {
        if matches!(b, 0x66 | 0x67 | 0xF0 | 0xF2 | 0xF3 | 0x2E | 0x36 | 0x3E | 0x26 | 0x64 | 0x65) {
            if b == 0x67 {
                return None;
            }
            i += 1;
        } else {
            break;
        }
    }

    // REX prefix (0x40..=0x4F)
    let mut rex_w = false;
    if let Some(&b) = bytes.get(i)
        && (0x40..=0x4F).contains(&b)
    {
        rex_w = (b & 0x08) != 0;
        i += 1;
    }

    let opcode = *bytes.get(i)?;
    i += 1;

    match opcode {
        // NOP, INT3, RET, PUSH/POP r64
        0x90 | 0xCC | 0xC3 | 0x50..=0x5F => Some(i),

        // MOV r64, imm64 (REX.W + B8..BF) hoặc MOV r32, imm32 (B8..BF)
        0xB8..=0xBF => Some(i + if rex_w { 8 } else { 4 }),

        // PUSH imm8 / imm32
        0x6A => Some(i + 1),
        0x68 => Some(i + 4),

        // ALU/MOV với ModRM (không có immediate)
        0x00..=0x03
        | 0x08..=0x0B
        | 0x10..=0x13
        | 0x18..=0x1B
        | 0x20..=0x23
        | 0x28..=0x2B
        | 0x30..=0x33
        | 0x38..=0x3B
        | 0x84..=0x8B
        | 0x8D => {
            let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
            if uses_rip {
                return None;
            }
            Some(i + mlen)
        }

        // Group 1 (80, 81, 83) + MOV r/m, imm (C6, C7) + TEST/Group 3 (F6, F7) + FF (call/jmp/inc/push)
        0x80 | 0x83 | 0xC6 => {
            let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
            if uses_rip {
                return None;
            }
            Some(i + mlen + 1)
        }
        0x81 | 0xC7 => {
            let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
            if uses_rip {
                return None;
            }
            Some(i + mlen + 4)
        }
        0xFF => {
            let modrm = *bytes.get(i)?;
            let reg = (modrm >> 3) & 0x07;
            // Không copy lệnh call/jmp trong prologue
            if reg == 2 || reg == 4 {
                return None;
            }
            let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
            if uses_rip {
                return None;
            }
            Some(i + mlen)
        }

        // Hai byte opcode (0x0F ...)
        0x0F => {
            let op2 = *bytes.get(i)?;
            i += 1;
            match op2 {
                // endbr64 / nop r/m (0F 1E, 0F 1F)
                0x1E | 0x1F => {
                    let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
                    if uses_rip {
                        return None;
                    }
                    Some(i + mlen)
                }
                // movups / movaps / movdqu / movdqa (0F 10, 0F 11, 0F 28, 0F 29, 0F 6F, 0F 7F)
                0x10 | 0x11 | 0x28 | 0x29 | 0x6F | 0x7F => {
                    let (mlen, uses_rip) = modrm_len(bytes, i, false)?;
                    if uses_rip {
                        return None;
                    }
                    Some(i + mlen)
                }
                _ => None,
            }
        }

        _ => None,
    }
}

fn write_abs_jump_x64(dst: *mut u8, target: usize) {
    // FF 25 00 00 00 00 <8-byte addr> (14 bytes)
    unsafe {
        *dst.add(0) = 0xFF;
        *dst.add(1) = 0x25;
        *dst.add(2) = 0x00;
        *dst.add(3) = 0x00;
        *dst.add(4) = 0x00;
        *dst.add(5) = 0x00;
        (dst.add(6) as *mut usize).write_unaligned(target);
    }
}

/// Cài inline hook 64-bit và trả về địa chỉ trampoline để gọi lại hàm gốc.
pub unsafe fn install_inline_hook(target: usize, detour: usize) -> Option<usize> {
    if target == 0 || detour == 0 {
        return None;
    }

    // Theo dõi nếu target mở đầu bằng jump stub (`E9 rel32` hoặc `FF 25 [rip+disp32]`)
    let mut real_target = target;
    for _ in 0..3 {
        let probe = unsafe { std::slice::from_raw_parts(real_target as *const u8, 16) };
        if probe[0] == 0xE9 {
            let rel = i32::from_le_bytes([probe[1], probe[2], probe[3], probe[4]]) as isize;
            real_target = (real_target as isize + 5 + rel) as usize;
        } else if probe[0] == 0xFF && probe[1] == 0x25 {
            let disp = i32::from_le_bytes([probe[2], probe[3], probe[4], probe[5]]) as isize;
            let ptr_addr = (real_target as isize + 6 + disp) as *const usize;
            real_target = unsafe { ptr_addr.read_unaligned() };
        } else {
            break;
        }
    }

    let code_slice = unsafe { std::slice::from_raw_parts(real_target as *const u8, 32) };
    let mut stolen_len = 0usize;
    while stolen_len < 14 {
        let step = decode_x64_insn_len(&code_slice[stolen_len..])?;
        stolen_len += step;
        if stolen_len > 28 {
            return None;
        }
    }

    let tramp_mem = unsafe {
        VirtualAlloc(
            null_mut(),
            stolen_len + 14,
            MEM_COMMIT | MEM_RESERVE,
            PAGE_EXECUTE_READWRITE,
        )
    } as *mut u8;

    if tramp_mem.is_null() {
        return None;
    }

    unsafe {
        std::ptr::copy_nonoverlapping(real_target as *const u8, tramp_mem, stolen_len);
        write_abs_jump_x64(tramp_mem.add(stolen_len), real_target + stolen_len);
    }

    let mut old_protect: u32 = 0;
    let ok = unsafe {
        VirtualProtect(
            real_target as *const c_void,
            stolen_len,
            PAGE_EXECUTE_READWRITE,
            &mut old_protect,
        )
    };
    if ok == 0 {
        return None;
    }

    unsafe {
        write_abs_jump_x64(real_target as *mut u8, detour);
        for pad in 14..stolen_len {
            *(real_target as *mut u8).add(pad) = 0x90;
        }
        let mut dummy: u32 = 0;
        VirtualProtect(
            real_target as *const c_void,
            stolen_len,
            old_protect,
            &mut dummy,
        );
    }

    Some(tramp_mem as usize)
}
