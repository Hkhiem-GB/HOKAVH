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

    let text_w = (calc_rect.right - calc_rect.left).max(120);
    let left_pad = 32i32; // Dành chỗ cho chấm tròn trạng thái #E5484D bên trái
    let right_pad = 18i32;
    let width = (text_w + left_pad + right_pad) as u32;
    let height = ((calc_rect.bottom - calc_rect.top).max(20) + 18) as u32;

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
        left: left_pad,
        top: 0,
        right: (width as i32) - right_pad,
        bottom: height as i32,
    };

    unsafe {
        SetBkMode(hdc, TRANSPARENT as i32);
        SetTextColor(hdc, 0x00FFFFFF);
        DrawTextW(
            hdc,
            text_wide.as_ptr(),
            text_len,
            &mut draw_rect,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
    }

    // Dựng badge viên thuốc bo góc mềm mại: nền gradient tối, viền ánh hồng nhẹ + chấm đỏ phát sáng bên trái
    let mut out = vec![0u8; total_pixels * 4];
    let fw = width as f32;
    let fh = height as f32;
    let radius = (fh * 0.48).min(14.0);
    let half_w = fw * 0.5 - 0.5;
    let half_h = fh * 0.5 - 0.5;
    let dot_cx = 17.5f32;
    let dot_cy = fh * 0.5;

    for y in 0..height {
        let fy = y as f32 + 0.5;
        let t_y = (fy / fh).clamp(0.0, 1.0);
        // Gradient dọc từ #19202E xuống #0E121B
        let bg_r = 25.0 + (14.0 - 25.0) * t_y;
        let bg_g = 32.0 + (18.0 - 32.0) * t_y;
        let bg_b = 46.0 + (27.0 - 46.0) * t_y;

        for x in 0..width {
            let fx = x as f32 + 0.5;
            let idx = ((y * width + x) * 4) as usize;

            // Khoảng cách SDF tới hình bo tròn
            let qx = (fx - fw * 0.5).abs() - (half_w - radius);
            let qy = (fy - fh * 0.5).abs() - (half_h - radius);
            let ox = qx.max(0.0);
            let oy = qy.max(0.0);
            let dist = (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - radius;

            let shape_cov = (0.5 - dist).clamp(0.0, 1.0);
            if shape_cov <= 0.001 {
                continue;
            }

            // Viền ngoài tinh tế 1.25px (#E5484D nhẹ ở cạnh)
            let border_cov = if dist > -1.35 && dist <= 0.45 {
                ((dist + 1.35) / 1.35).clamp(0.0, 1.0)
            } else {
                0.0
            };

            let mut cur_r = bg_r;
            let mut cur_g = bg_g;
            let mut cur_b = bg_b;

            // Ánh sáng nhẹ trên viền trên
            if dist > -2.2 && dist <= -0.9 && t_y < 0.35 {
                cur_r += 16.0;
                cur_g += 20.0;
                cur_b += 28.0;
            }

            // Chấm tròn trạng thái #F0585D + quầng sáng dịu
            let dx = fx - dot_cx;
            let dy = fy - dot_cy;
            let d_dot = (dx * dx + dy * dy).sqrt();
            if d_dot < 7.5 {
                let glow = ((7.5 - d_dot) / 7.5).powf(2.0) * 0.35;
                cur_r = cur_r * (1.0 - glow) + 229.0 * glow;
                cur_g = cur_g * (1.0 - glow) + 72.0 * glow;
                cur_b = cur_b * (1.0 - glow) + 77.0 * glow;
            }
            if d_dot < 4.1 {
                let dot_cov = (4.1 - d_dot).clamp(0.0, 1.0);
                cur_r = cur_r * (1.0 - dot_cov) + 242.0 * dot_cov;
                cur_g = cur_g * (1.0 - dot_cov) + 86.0 * dot_cov;
                cur_b = cur_b * (1.0 - dot_cov) + 92.0 * dot_cov;
            }

            // Trộn viền đỏ dịu
            if border_cov > 0.0 {
                let b_blend = border_cov * 0.72;
                cur_r = cur_r * (1.0 - b_blend) + 229.0 * b_blend;
                cur_g = cur_g * (1.0 - b_blend) + 76.0 * b_blend;
                cur_b = cur_b * (1.0 - b_blend) + 84.0 * b_blend;
            }

            // Trộn chữ #F5F7FA lên trên
            let tr = pixel_slice[idx + 2] as f32;
            let tg = pixel_slice[idx + 1] as f32;
            let tb = pixel_slice[idx] as f32;
            let text_alpha = (tr.max(tg).max(tb) / 255.0).clamp(0.0, 1.0);
            if text_alpha > 0.0 {
                cur_r = cur_r * (1.0 - text_alpha) + 245.0 * text_alpha;
                cur_g = cur_g * (1.0 - text_alpha) + 247.0 * text_alpha;
                cur_b = cur_b * (1.0 - text_alpha) + 250.0 * text_alpha;
            }

            let base_alpha = 224.0 + text_alpha * 28.0 + border_cov * 16.0;
            let final_alpha = (base_alpha.min(252.0) * shape_cov).round().clamp(0.0, 255.0) as u8;

            out[idx] = cur_b.round().clamp(0.0, 255.0) as u8;
            out[idx + 1] = cur_g.round().clamp(0.0, 255.0) as u8;
            out[idx + 2] = cur_r.round().clamp(0.0, 255.0) as u8;
            out[idx + 3] = final_alpha;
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
