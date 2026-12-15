use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    BeginPaint, CreatePen, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint, FillRect, GetDC,
    ReleaseDC, RoundRect, SelectObject, SetBkMode, SetTextColor, DT_CALCRECT, DT_CENTER,
    DT_SINGLELINE, DT_VCENTER, PAINTSTRUCT, PS_SOLID, TRANSPARENT,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumWindows, GetForegroundWindow,
    GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, KillTimer, PeekMessageW,
    PostQuitMessage, RegisterClassExW, SetLayeredWindowAttributes, SetTimer, SetWindowPos,
    ShowWindow, TranslateMessage, HWND_TOPMOST, LWA_ALPHA, MSG, PM_REMOVE, SWP_NOACTIVATE,
    SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, WM_DESTROY, WM_ERASEBKGND, WM_PAINT, WM_TIMER,
    WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT, WS_POPUP,
};

use crate::bitmap::create_segoe_font;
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
    text_wide: Vec<u16>,
    font: *mut c_void,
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

fn measure_pill_size(text_wide: &[u16], font: *mut c_void) -> (i32, i32) {
    let hdc = unsafe { GetDC(null_mut()) };
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if !hdc.is_null() {
        let old_font = unsafe { SelectObject(hdc, font) };
        let text_len = text_wide.len().saturating_sub(1) as i32;
        unsafe {
            DrawTextW(hdc, text_wide.as_ptr(), text_len, &mut rect, DT_CALCRECT | DT_SINGLELINE);
            SelectObject(hdc, old_font);
            ReleaseDC(null_mut(), hdc);
        }
    }
    let width = (rect.right - rect.left).max(160) + 32;
    let height = (rect.bottom - rect.top).max(22) + 16;
    (width, height)
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut ps: PAINTSTRUCT = unsafe { std::mem::zeroed() };
            let hdc = unsafe { BeginPaint(hwnd, &mut ps) };
            let state_ptr = OVERLAY_STATE_PTR.load(Ordering::Acquire) as *mut OverlayWindowState;
            if !hdc.is_null() && !state_ptr.is_null() {
                let state = unsafe { &*state_ptr };
                let mut client = RECT {
                    left: 0,
                    top: 0,
                    right: state.width,
                    bottom: state.height,
                };

                let bg_brush = unsafe { CreateSolidBrush(0x00181311) };
                let border_pen = unsafe { CreatePen(PS_SOLID as i32, 1, 0x004D48E5) };
                unsafe {
                    FillRect(hdc, &client, bg_brush);
                    let old_brush = SelectObject(hdc, bg_brush);
                    let old_pen = SelectObject(hdc, border_pen);
                    RoundRect(hdc, 0, 0, state.width, state.height, 8, 8);
                    SelectObject(hdc, old_pen);
                    SelectObject(hdc, old_brush);
                    DeleteObject(border_pen);
                    DeleteObject(bg_brush);

                    SetBkMode(hdc, TRANSPARENT as i32);
                    SetTextColor(hdc, 0x00F6F4F3);
                    let old_font = SelectObject(hdc, state.font);
                    let text_len = state.text_wide.len().saturating_sub(1) as i32;
                    DrawTextW(
                        hdc,
                        state.text_wide.as_ptr(),
                        text_len,
                        &mut client,
                        DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                    );
                    SelectObject(hdc, old_font);
                }
            }
            unsafe { EndPaint(hwnd, &ps) };
            0
        }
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
    let text_wide = to_wide_null(&config.credits_text);
    let font = create_segoe_font(-15);
    let (width, height) = measure_pill_size(&text_wide, font);

    let state = Box::new(OverlayWindowState {
        text_wide,
        font,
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

    unsafe {
        SetLayeredWindowAttributes(hwnd, 0, 228, LWA_ALPHA);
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
