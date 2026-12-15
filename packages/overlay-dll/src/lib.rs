mod bitmap;
mod config;
mod detour;
mod dx11_hook;
pub mod proxy;
mod win32_overlay;

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::TRUE;
use windows_sys::Win32::System::Environment::GetCommandLineW;
use windows_sys::Win32::System::LibraryLoader::{DisableThreadLibraryCalls, GetModuleHandleA};
use windows_sys::Win32::System::SystemServices::DLL_PROCESS_ATTACH;

static INIT_STARTED: AtomicBool = AtomicBool::new(false);

fn current_command_line_lower() -> String {
    let ptr = unsafe { GetCommandLineW() };
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    unsafe {
        while *ptr.add(len) != 0 && len < 4096 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        String::from_utf16_lossy(slice).to_lowercase()
    }
}

fn start_overlay_bootstrap() {
    if INIT_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }

    std::thread::spawn(|| {
        let cmd = current_command_line_lower();
        let is_chromium_child = cmd.contains("--type=");
        let is_gpu_child = cmd.contains("--type=gpu-process");

        // Renderer/utility subprocess của Chromium không tạo cửa sổ hay SwapChain game
        if is_chromium_child && !is_gpu_child {
            return;
        }

        // Thử hook DirectX 11 (Present & Present1) trong tối đa 8 giây
        let mut dx11_hooked = false;
        for _ in 0..16 {
            let has_d3d11 = unsafe { !GetModuleHandleA(c"d3d11.dll".as_ptr().cast()).is_null() };
            if has_d3d11 {
                dx11_hooked = dx11_hook::try_install_dx11_hook();
                if dx11_hooked {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(500));
        }

        if is_gpu_child {
            return;
        }

        // Nếu đã gắn hook DX11 ở tiến trình chính, chờ kiểm chứng xem game có thực sự gọi Present không
        if dx11_hooked {
            for _ in 0..6 {
                if dx11_hook::DX11_PRESENT_COUNT.load(Ordering::Acquire) > 0 {
                    return;
                }
                std::thread::sleep(Duration::from_millis(300));
            }
        }

        // Với OpenGL/Vulkan/DX9/DX12 hoặc game đa tiến trình (NW.js / Chromium), dùng lớp phủ Win32
        if dx11_hook::DX11_PRESENT_COUNT.load(Ordering::Acquire) == 0 {
            win32_overlay::run_win32_fallback_loop();
        }
    });
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllMain(
    hinst_dll: *mut c_void,
    fdw_reason: u32,
    _lpv_reserved: *mut c_void,
) -> BOOL {
    if fdw_reason == DLL_PROCESS_ATTACH {
        unsafe { DisableThreadLibraryCalls(hinst_dll) };
        start_overlay_bootstrap();
    }
    TRUE
}
