use std::ffi::c_void;
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS,
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DIB_RGB_COLORS, DeleteDC, DeleteObject,
    DrawTextW, FW_SEMIBOLD, OUT_DEFAULT_PRECIS, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
    DEFAULT_CHARSET, DEFAULT_PITCH, DT_CALCRECT, DT_CENTER, DT_SINGLELINE, DT_VCENTER, FF_DONTCARE,
};

use crate::config::to_wide_null;

pub struct BadgeBitmap {
    pub width: u32,
    pub height: u32,
    pub bgra_pixels: Vec<u8>,
}

pub fn create_segoe_font(pixel_height: i32) -> *mut c_void {
    let font_name = to_wide_null("Segoe UI");
    unsafe {
        CreateFontW(
            pixel_height,
            0,
            0,
            0,
            FW_SEMIBOLD as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET as u32,
            OUT_DEFAULT_PRECIS as u32,
            CLIP_DEFAULT_PRECIS as u32,
            CLEARTYPE_QUALITY as u32,
            (DEFAULT_PITCH | FF_DONTCARE) as u32,
            font_name.as_ptr(),
        )
    }
}

/// Dựng ảnh badge 32-bit BGRA (alpha chuẩn) cho chữ tiếng Việt để nạp thẳng vào DirectX 11 texture.
pub fn render_badge_bitmap(text: &str, font_height: i32) -> Option<BadgeBitmap> {
    let text_wide = to_wide_null(text);
    let font = create_segoe_font(font_height);
    if font.is_null() {
        return None;
    }

    let hdc = unsafe { CreateCompatibleDC(null_mut()) };
    if hdc.is_null() {
        unsafe { DeleteObject(font) };
        return None;
    }

    let old_font = unsafe { SelectObject(hdc, font) };
    let mut calc_rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let text_len = text_wide.len().saturating_sub(1) as i32;
    unsafe {
        DrawTextW(
            hdc,
            text_wide.as_ptr(),
            text_len,
            &mut calc_rect,
            DT_CALCRECT | DT_SINGLELINE,
        );
    }

    let width = ((calc_rect.right - calc_rect.left).max(160) + 32) as u32;
    let height = ((calc_rect.bottom - calc_rect.top).max(22) + 16) as u32;

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32), // Top-down DIB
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
    if dib.is_null() || bits_ptr.is_null() {
        unsafe {
            SelectObject(hdc, old_font);
            DeleteDC(hdc);
            DeleteObject(font);
        }
        return None;
    }

    let old_bmp = unsafe { SelectObject(hdc, dib) };
    let total_pixels = (width * height) as usize;
    let pixel_slice = unsafe { std::slice::from_raw_parts_mut(bits_ptr as *mut u8, total_pixels * 4) };
    pixel_slice.fill(0);

    let mut draw_rect = RECT {
        left: 0,
        top: 0,
        right: width as i32,
        bottom: height as i32,
    };

    unsafe {
        SetBkMode(hdc, TRANSPARENT as i32);
        SetTextColor(hdc, 0x00FFFFFF); // Trắng tinh trên nền đen để lấy mask độ sáng chữ
        DrawTextW(
            hdc,
            text_wide.as_ptr(),
            text_len,
            &mut draw_rect,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
    }

    // Chuyển mask chữ trắng/đen thành badge nền tối #111318, viền đỏ #E5484D và chữ #F3F4F6
    let mut out = vec![0u8; total_pixels * 4];
    for y in 0..height {
        for x in 0..width {
            let idx = ((y * width + x) * 4) as usize;
            let b = pixel_slice[idx] as u32;
            let g = pixel_slice[idx + 1] as u32;
            let r = pixel_slice[idx + 2] as u32;
            let text_alpha = r.max(g).max(b); // 0..255

            let is_border = x == 0 || y == 0 || x == width - 1 || y == height - 1;
            if is_border {
                // Viền #E5484D với alpha 220
                out[idx] = 0x4D;     // B
                out[idx + 1] = 0x48; // G
                out[idx + 2] = 0xE5; // R
                out[idx + 3] = 220;  // A
            } else if text_alpha > 0 {
                // Trộn chữ #F3F4F6 lên nền #111318
                let inv = 255 - text_alpha;
                let out_r = (0x11 * inv + 0xF3 * text_alpha) / 255;
                let out_g = (0x13 * inv + 0xF4 * text_alpha) / 255;
                let out_b = (0x18 * inv + 0xF6 * text_alpha) / 255;
                out[idx] = out_b as u8;
                out[idx + 1] = out_g as u8;
                out[idx + 2] = out_r as u8;
                out[idx + 3] = 240;
            } else {
                // Nền tối #111318 bán trong suốt
                out[idx] = 0x18;
                out[idx + 1] = 0x13;
                out[idx + 2] = 0x11;
                out[idx + 3] = 216;
            }
        }
    }

    unsafe {
        SelectObject(hdc, old_bmp);
        SelectObject(hdc, old_font);
        DeleteObject(dib);
        DeleteDC(hdc);
        DeleteObject(font);
    }

    Some(BadgeBitmap {
        width,
        height,
        bgra_pixels: out,
    })
}
