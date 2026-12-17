use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
    CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, SelectObject,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumWindows, GetForegroundWindow,
    GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, KillTimer, PeekMessageW,
    PostQuitMessage, RegisterClassExW, SetTimer, SetWindowPos, ShowWindow, TranslateMessage,
    UpdateLayeredWindow, HWND_TOPMOST, MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
    SW_SHOWNOACTIVATE, ULW_ALPHA, WM_DESTROY, WM_ERASEBKGND, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use crate::bitmap::render_badge_bitmap;
use crate::config::{load_overlay_config, to_wide_null};
use crate::dx11_hook::DX11_PRESENT_COUNT;

struct EnumTarget {
    pid: u32,
    overlay_hwnd: HWND,
    found: HWND,
}

unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let target = unsafe { &mut *(lparam as *mut EnumTarget) };
    if hwnd == target.overlay_hwnd {
        return 1;
    }

    let mut win_pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut win_pid) };
    if win_pid != target.pid {
        return 1;
    }

    if unsafe { IsWindowVisible(hwnd) } == 0 || unsafe { IsIconic(hwnd) } != 0 {
        return 1;
    }

    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if unsafe { GetWindowRect(hwnd, &mut rect) } != 0
        && (rect.right - rect.left) >= 200
        && (rect.bottom - rect.top) >= 150
    {
        target.found = hwnd;
        return 0;
    }

    1
}

fn find_game_window(overlay_hwnd: HWND) -> Option<HWND> {
    let mut state = EnumTarget {
        pid: unsafe { GetCurrentProcessId() },
        overlay_hwnd,
        found: null_mut(),
    };
    unsafe {
        EnumWindows(Some(enum_windows_cb), &mut state as *mut EnumTarget as LPARAM);
    }
    if state.found.is_null() {
        None
    } else {
        Some(state.found)
    }
}

struct OverlayWindowState {
    width: i32,
    height: i32,
    splash_seconds: f32,
    show_corner_watermark: bool,
    start_time: Instant,
    corner_visible: bool,
    was_hotkey_down: bool,
}

static OVERLAY_STATE_PTR: AtomicUsize = AtomicUsize::new(0);
static FALLBACK_STARTED: AtomicBool = AtomicBool::new(false);

fn apply_per_pixel_badge(hwnd: HWND, credits_text: &str) -> (i32, i32) {
    let Some(badge) = render_badge_bitmap(credits_text, -15) else {
        return (220, 38);
    };
    let w = badge.width as i32;
    let h = badge.height as i32;
    let hdc = unsafe { CreateCompatibleDC(null_mut()) };
    if hdc.is_null() {
        return (w, h);
    }

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [Default::default()],
    };

    let mut bits_ptr: *mut c_void = null_mut();
    let dib = unsafe { CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits_ptr, null_mut(), 0) };
    if !dib.is_null() && !bits_ptr.is_null() {
        let old_bmp = unsafe { SelectObject(hdc, dib) };
        let total = (badge.width * badge.height) as usize;
        let dst = unsafe { std::slice::from_raw_parts_mut(bits_ptr as *mut u8, total * 4) };
        for i in 0..total {
            let p = i * 4;
            let a = badge.bgra_pixels[p + 3] as u32;
            dst[p] = ((badge.bgra_pixels[p] as u32 * a) / 255) as u8;
            dst[p + 1] = ((badge.bgra_pixels[p + 1] as u32 * a) / 255) as u8;
            dst[p + 2] = ((badge.bgra_pixels[p + 2] as u32 * a) / 255) as u8;
            dst[p + 3] = a as u8;
        }
        let dst_pt = POINT { x: 0, y: 0 };
        let src_pt = POINT { x: 0, y: 0 };
        let sz = SIZE { cx: w, cy: h };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        unsafe {
            UpdateLayeredWindow(
                hwnd,
                null_mut(),
                &dst_pt,
                &sz,
                hdc,
                &src_pt,
                0,
                &blend,
                ULW_ALPHA,
            );
            SelectObject(hdc, old_bmp);
            DeleteObject(dib);
        }
    }
    unsafe { DeleteDC(hdc) };
    (w, h)
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_ERASEBKGND => 1,
        WM_TIMER => {
            // Chỉ ẩn cửa sổ Win32 dự phòng nếu hook DirectX 11 đã thực sự vẽ khung hình trên SwapChain
            if DX11_PRESENT_COUNT.load(Ordering::Acquire) > 0 {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
                return 0;
            }

            let state_ptr = OVERLAY_STATE_PTR.load(Ordering::Acquire) as *mut OverlayWindowState;
            if !state_ptr.is_null() {
                let state = unsafe { &mut *state_ptr };

                let shift_down =
                    unsafe { (GetAsyncKeyState(VK_SHIFT as i32) as u16 & 0x8000) != 0 };
                let v_down = unsafe { (GetAsyncKeyState(b'V' as i32) as u16 & 0x8000) != 0 };
                let combo_down = shift_down && v_down;
                if combo_down && !state.was_hotkey_down {
                    state.corner_visible = !state.corner_visible;
                }
                state.was_hotkey_down = combo_down;

                let elapsed = state.start_time.elapsed().as_secs_f32();
                let is_splash = elapsed < state.splash_seconds;
                let should_show = is_splash || (state.show_corner_watermark && state.corner_visible);

                if !should_show {
                    unsafe { ShowWindow(hwnd, SW_HIDE) };
                    return 0;
                }

                if let Some(game_hwnd) = find_game_window(hwnd) {
                    let fg = unsafe { GetForegroundWindow() };
                    let mut fg_pid: u32 = 0;
                    if !fg.is_null() {
                        unsafe { GetWindowThreadProcessId(fg, &mut fg_pid) };
                    }
                    let my_pid = unsafe { GetCurrentProcessId() };
                    if fg != game_hwnd && fg_pid != my_pid && !is_splash {
                        unsafe { ShowWindow(hwnd, SW_HIDE) };
                        return 0;
                    }

                    let mut game_rect = RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    };
                    if unsafe { GetWindowRect(game_hwnd, &mut game_rect) } != 0 {
                        let (x, y) = if is_splash {
                            let cx =
                                game_rect.left + (game_rect.right - game_rect.left - state.width) / 2;
                            (cx, game_rect.top + 36)
                        } else {
                            (
                                game_rect.right - state.width - 18,
                                game_rect.bottom - state.height - 16,
                            )
                        };

                        unsafe {
                            SetWindowPos(
                                hwnd,
                                HWND_TOPMOST,
                                x,
                                y,
                                state.width,
                                state.height,
                                SWP_NOACTIVATE | SWP_SHOWWINDOW,
                            );
                            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        }
                    }
                } else {
                    unsafe { ShowWindow(hwnd, SW_HIDE) };
                }
            }
            0
        }
        WM_DESTROY => {
            unsafe {
                KillTimer(hwnd, 1);
                PostQuitMessage(0);
            }
            0
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

pub fn run_win32_fallback_loop() {
    if FALLBACK_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }

    let config = load_overlay_config();
    let badge_preview = render_badge_bitmap(&config.credits_text, -15);
    let width = badge_preview.as_ref().map(|b| b.width as i32).unwrap_or(220);
    let height = badge_preview.as_ref().map(|b| b.height as i32).unwrap_or(38);
    drop(badge_preview);

    let state = Box::new(OverlayWindowState {
        width,
        height,
        splash_seconds: config.splash_seconds,
        show_corner_watermark: config.show_corner_watermark,
        start_time: Instant::now(),
        corner_visible: true,
        was_hotkey_down: false,
    });
    OVERLAY_STATE_PTR.store(Box::into_raw(state) as usize, Ordering::Release);

    let class_name = to_wide_null("HOKAVH_OverlayWindowClass");
    let hinstance = unsafe { GetModuleHandleW(null()) };

    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: 0,
        lpfnWndProc: Some(overlay_wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinstance,
        hIcon: null_mut(),
        hCursor: null_mut(),
        hbrBackground: null_mut(),
        lpszMenuName: null(),
        lpszClassName: class_name.as_ptr(),
        hIconSm: null_mut(),
    };

    unsafe { RegisterClassExW(&wc) };

    let title_wide = to_wide_null("HOKAVH Overlay");
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class_name.as_ptr(),
            title_wide.as_ptr(),
            WS_POPUP,
            0,
            0,
            width,
            height,
            null_mut(),
            null_mut(),
            hinstance,
            null(),
        )
    };

    if hwnd.is_null() {
        return;
    }

    let (real_w, real_h) = apply_per_pixel_badge(hwnd, &config.credits_text);
    let state_ptr = OVERLAY_STATE_PTR.load(Ordering::Acquire) as *mut OverlayWindowState;
    if !state_ptr.is_null() {
        unsafe {
            (*state_ptr).width = real_w;
            (*state_ptr).height = real_h;
        }
    }

    unsafe {
        SetTimer(hwnd, 1, 100, None);
    }

    let mut msg: MSG = unsafe { std::mem::zeroed() };
    loop {
        while unsafe { PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) } != 0 {
            if msg.message == 0x0012 {
                return;
            }
            unsafe {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        if DX11_PRESENT_COUNT.load(Ordering::Acquire) > 0 {
            return;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}
