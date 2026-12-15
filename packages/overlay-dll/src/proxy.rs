use std::arch::naked_asm;
use std::ffi::{c_void, CStr};
use std::sync::atomic::{AtomicUsize, Ordering};

use windows_sys::Win32::Foundation::MAX_PATH;
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

fn load_system_dll(dll_name: &str) -> isize {
    let mut sys_dir = [0u16; MAX_PATH as usize];
    let len = unsafe { GetSystemDirectoryW(sys_dir.as_mut_ptr(), MAX_PATH) } as usize;
    if len == 0 {
        return 0;
    }

    let mut path_w: Vec<u16> = sys_dir[..len].to_vec();
    path_w.push(b'\\' as u16);
    path_w.extend(dll_name.encode_utf16());
    path_w.push(0);

    unsafe { LoadLibraryW(path_w.as_ptr()) as isize }
}

fn resolve_system_proc(dll_handle: &AtomicUsize, dll_name: &str, proc_name: &CStr) -> usize {
    let mut module = dll_handle.load(Ordering::Acquire);
    if module == 0 {
        let loaded = load_system_dll(dll_name);
        if loaded != 0 {
            let _ = dll_handle.compare_exchange(
                0,
                loaded as usize,
                Ordering::AcqRel,
                Ordering::Acquire,
            );
            module = dll_handle.load(Ordering::Acquire);
        }
    }
    if module == 0 {
        return 0;
    }
    unsafe { GetProcAddress(module as *mut c_void, proc_name.as_ptr().cast()) }
        .map(|f| f as usize)
        .unwrap_or(0)
}

static REAL_VERSION_DLL: AtomicUsize = AtomicUsize::new(0);
static REAL_DXGI_DLL: AtomicUsize = AtomicUsize::new(0);

macro_rules! proxy_export {
    ($fn_name:ident, $cache_name:ident, $resolver_name:ident, $dll_handle:ident, $dll_str:literal, $proc_cstr:literal) => {
        static $cache_name: AtomicUsize = AtomicUsize::new(0);

        unsafe extern "C" fn $resolver_name() -> usize {
            let addr = resolve_system_proc(&$dll_handle, $dll_str, $proc_cstr);
            $cache_name.store(addr, Ordering::Release);
            addr
        }

        #[unsafe(no_mangle)]
        #[unsafe(naked)]
        pub unsafe extern "system" fn $fn_name() {
            naked_asm!(
                "mov rax, [rip + {cache}]",
                "test rax, rax",
                "jnz 2f",
                "push rcx",
                "push rdx",
                "push r8",
                "push r9",
                "sub rsp, 40",
                "call {resolver}",
                "add rsp, 40",
                "pop r9",
                "pop r8",
                "pop rdx",
                "pop rcx",
                "2:",
                "jmp rax",
                cache = sym $cache_name,
                resolver = sym $resolver_name,
            );
        }
    };
}

pub mod version_proxy {
    use super::*;
    proxy_export!(GetFileVersionInfoA, C1, r1, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoA");
    proxy_export!(GetFileVersionInfoByHandle, C2, r2, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoByHandle");
    proxy_export!(GetFileVersionInfoExA, C3, r3, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoExA");
    proxy_export!(GetFileVersionInfoExW, C4, r4, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoExW");
    proxy_export!(GetFileVersionInfoSizeA, C5, r5, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoSizeA");
    proxy_export!(GetFileVersionInfoSizeExA, C6, r6, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoSizeExA");
    proxy_export!(GetFileVersionInfoSizeExW, C7, r7, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoSizeExW");
    proxy_export!(GetFileVersionInfoSizeW, C8, r8, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoSizeW");
    proxy_export!(GetFileVersionInfoW, C9, r9, REAL_VERSION_DLL, "version.dll", c"GetFileVersionInfoW");
    proxy_export!(VerFindFileA, C10, r10, REAL_VERSION_DLL, "version.dll", c"VerFindFileA");
    proxy_export!(VerFindFileW, C11, r11, REAL_VERSION_DLL, "version.dll", c"VerFindFileW");
    proxy_export!(VerInstallFileA, C12, r12, REAL_VERSION_DLL, "version.dll", c"VerInstallFileA");
    proxy_export!(VerInstallFileW, C13, r13, REAL_VERSION_DLL, "version.dll", c"VerInstallFileW");
    proxy_export!(VerLanguageNameA, C14, r14, REAL_VERSION_DLL, "version.dll", c"VerLanguageNameA");
    proxy_export!(VerLanguageNameW, C15, r15, REAL_VERSION_DLL, "version.dll", c"VerLanguageNameW");
    proxy_export!(VerQueryValueA, C16, r16, REAL_VERSION_DLL, "version.dll", c"VerQueryValueA");
    proxy_export!(VerQueryValueW, C17, r17, REAL_VERSION_DLL, "version.dll", c"VerQueryValueW");
}

pub mod dxgi_proxy {
    use super::*;
    proxy_export!(CreateDXGIFactory, D1, dr1, REAL_DXGI_DLL, "dxgi.dll", c"CreateDXGIFactory");
    proxy_export!(CreateDXGIFactory1, D2, dr2, REAL_DXGI_DLL, "dxgi.dll", c"CreateDXGIFactory1");
    proxy_export!(CreateDXGIFactory2, D3, dr3, REAL_DXGI_DLL, "dxgi.dll", c"CreateDXGIFactory2");
    proxy_export!(DXGIDeclareAdapterRemovalSupport, D4, dr4, REAL_DXGI_DLL, "dxgi.dll", c"DXGIDeclareAdapterRemovalSupport");
    proxy_export!(DXGIGetDebugInterface1, D5, dr5, REAL_DXGI_DLL, "dxgi.dll", c"DXGIGetDebugInterface1");
}
