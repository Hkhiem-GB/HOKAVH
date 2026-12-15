use std::ffi::c_void;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use windows::core::{Interface, HRESULT};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::{
    D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0, D3D_PRIMITIVE_TOPOLOGY,
    D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDeviceAndSwapChain, ID3D11BlendState, ID3D11Buffer, ID3D11DepthStencilState,
    ID3D11Device, ID3D11DeviceContext, ID3D11InputLayout, ID3D11PixelShader,
    ID3D11RasterizerState, ID3D11RenderTargetView, ID3D11SamplerState, ID3D11ShaderResourceView,
    ID3D11Texture2D, ID3D11VertexShader, D3D11_BIND_CONSTANT_BUFFER, D3D11_BIND_SHADER_RESOURCE,
    D3D11_BLEND_DESC, D3D11_BLEND_INV_SRC_ALPHA, D3D11_BLEND_OP_ADD, D3D11_BLEND_SRC_ALPHA,
    D3D11_BLEND_ONE, D3D11_COLOR_WRITE_ENABLE_ALL, D3D11_COMPARISON_ALWAYS,
    D3D11_CPU_ACCESS_WRITE, D3D11_CREATE_DEVICE_FLAG, D3D11_CULL_NONE, D3D11_FILL_SOLID,
    D3D11_FILTER_MIN_MAG_MIP_LINEAR, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_WRITE_DISCARD,
    D3D11_RASTERIZER_DESC, D3D11_RENDER_TARGET_BLEND_DESC, D3D11_SAMPLER_DESC,
    D3D11_SDK_VERSION, D3D11_SUBRESOURCE_DATA, D3D11_TEXTURE2D_DESC, D3D11_TEXTURE_ADDRESS_CLAMP,
    D3D11_USAGE_DYNAMIC, D3D11_USAGE_IMMUTABLE, D3D11_VIEWPORT,
    D3D11_BUFFER_DESC,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_MODE_DESC,
    DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGISwapChain, IDXGISwapChain1, DXGI_PRESENT, DXGI_SWAP_CHAIN_DESC,
    DXGI_SWAP_EFFECT_DISCARD, DXGI_USAGE_RENDER_TARGET_OUTPUT,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassExW, UnregisterClassW,
    WNDCLASSEXW, WS_OVERLAPPEDWINDOW,
};

use crate::bitmap::render_badge_bitmap;
use crate::config::{load_overlay_config, to_wide_null, OverlayConfig};
use crate::detour::install_inline_hook;

pub static DX11_HOOK_ACTIVE: AtomicBool = AtomicBool::new(false);
pub static DX11_PRESENT_COUNT: AtomicUsize = AtomicUsize::new(0);

static ORIG_PRESENT: AtomicUsize = AtomicUsize::new(0);
static ORIG_PRESENT1: AtomicUsize = AtomicUsize::new(0);
static ORIG_RESIZE_BUFFERS: AtomicUsize = AtomicUsize::new(0);

type PresentFn = unsafe extern "system" fn(*mut c_void, u32, u32) -> i32;
type Present1Fn = unsafe extern "system" fn(*mut c_void, u32, u32, *const c_void) -> i32;
type ResizeBuffersFn = unsafe extern "system" fn(*mut c_void, u32, u32, u32, u32, u32) -> i32;

const HLSL_SHADER: &str = r#"
cbuffer QuadBounds : register(b0) {
    float4 bounds; // x, y (NDC top-left), width, height (NDC)
};

struct VSOut {
    float4 pos : SV_POSITION;
    float2 uv  : TEXCOORD0;
};

VSOut vs_main(uint vid : SV_VertexID) {
    float2 corner = float2((vid & 1) ? 1.0 : 0.0, (vid & 2) ? 1.0 : 0.0);
    VSOut o;
    o.pos = float4(bounds.x + corner.x * bounds.z, bounds.y - corner.y * bounds.w, 0.0, 1.0);
    o.uv  = corner;
    return o;
}

Texture2D badgeTex : register(t0);
SamplerState badgeSamp : register(s0);

float4 ps_main(VSOut i) : SV_TARGET {
    return badgeTex.Sample(badgeSamp, i.uv);
}
"#;

#[repr(C)]
struct QuadBounds {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

struct Dx11RendererState {
    config: OverlayConfig,
    start_time: Instant,
    corner_visible: bool,
    was_hotkey_down: bool,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    rtv: Option<ID3D11RenderTargetView>,
    srv: ID3D11ShaderResourceView,
    tex_width: u32,
    tex_height: u32,
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
    cb: ID3D11Buffer,
    blend: ID3D11BlendState,
    rasterizer: ID3D11RasterizerState,
    sampler: ID3D11SamplerState,
}

unsafe impl Send for Dx11RendererState {}

static DX11_STATE: Mutex<Option<Dx11RendererState>> = Mutex::new(None);

fn create_rtv_for_swapchain(
    swap_chain: &IDXGISwapChain,
    device: &ID3D11Device,
) -> Option<ID3D11RenderTargetView> {
    let back_buffer: ID3D11Texture2D = unsafe { swap_chain.GetBuffer(0).ok()? };
    let mut rtv: Option<ID3D11RenderTargetView> = None;
    unsafe {
        device
            .CreateRenderTargetView(&back_buffer, None, Some(&mut rtv))
            .ok()?;
    }
    rtv
}

fn init_dx11_state(swap_chain: &IDXGISwapChain) -> Option<Dx11RendererState> {
    let device: ID3D11Device = unsafe { swap_chain.GetDevice().ok()? };
    let context: ID3D11DeviceContext = unsafe { device.GetImmediateContext().ok()? };
    let config = load_overlay_config();
    let badge = render_badge_bitmap(&config.credits_text, -15)?;

    let tex_desc = D3D11_TEXTURE2D_DESC {
        Width: badge.width,
        Height: badge.height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_IMMUTABLE,
        BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    };

    let init_data = D3D11_SUBRESOURCE_DATA {
        pSysMem: badge.bgra_pixels.as_ptr().cast(),
        SysMemPitch: badge.width * 4,
        SysMemSlicePitch: 0,
    };

    let mut tex: Option<ID3D11Texture2D> = None;
    unsafe {
        device
            .CreateTexture2D(&tex_desc, Some(&init_data), Some(&mut tex))
            .ok()?;
    }
    let tex = tex?;

    let mut srv: Option<ID3D11ShaderResourceView> = None;
    unsafe {
        device
            .CreateShaderResourceView(&tex, None, Some(&mut srv))
            .ok()?;
    }
    let srv = srv?;

    // Biên dịch shader đơn giản bằng D3DCompile (d3dcompiler_47.dll có sẵn trên Windows)
    let mut vs_blob = None;
    let mut ps_blob = None;
    unsafe {
        D3DCompile(
            HLSL_SHADER.as_ptr().cast(),
            HLSL_SHADER.len(),
            None,
            None,
            None,
            windows::core::s!("vs_main"),
            windows::core::s!("vs_4_0"),
            0,
            0,
            &mut vs_blob,
            None,
        )
        .ok()?;

        D3DCompile(
            HLSL_SHADER.as_ptr().cast(),
            HLSL_SHADER.len(),
            None,
            None,
            None,
            windows::core::s!("ps_main"),
            windows::core::s!("ps_4_0"),
            0,
            0,
            &mut ps_blob,
            None,
        )
        .ok()?;
    }

    let vs_blob = vs_blob?;
    let ps_blob = ps_blob?;

    let mut vs: Option<ID3D11VertexShader> = None;
    let mut ps: Option<ID3D11PixelShader> = None;
    unsafe {
        let vs_slice = std::slice::from_raw_parts(
            vs_blob.GetBufferPointer() as *const u8,
            vs_blob.GetBufferSize(),
        );
        let ps_slice = std::slice::from_raw_parts(
            ps_blob.GetBufferPointer() as *const u8,
            ps_blob.GetBufferSize(),
        );
        device.CreateVertexShader(vs_slice, None, Some(&mut vs)).ok()?;
        device.CreatePixelShader(ps_slice, None, Some(&mut ps)).ok()?;
    }

    let cb_desc = D3D11_BUFFER_DESC {
        ByteWidth: std::mem::size_of::<QuadBounds>() as u32,
        Usage: D3D11_USAGE_DYNAMIC,
        BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
        CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
        MiscFlags: 0,
        StructureByteStride: 0,
    };
    let mut cb: Option<ID3D11Buffer> = None;
    unsafe {
        device.CreateBuffer(&cb_desc, None, Some(&mut cb)).ok()?;
    }

    let mut blend_desc = D3D11_BLEND_DESC::default();
    blend_desc.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
        BlendEnable: true.into(),
        SrcBlend: D3D11_BLEND_SRC_ALPHA,
        DestBlend: D3D11_BLEND_INV_SRC_ALPHA,
        BlendOp: D3D11_BLEND_OP_ADD,
        SrcBlendAlpha: D3D11_BLEND_ONE,
        DestBlendAlpha: D3D11_BLEND_INV_SRC_ALPHA,
        BlendOpAlpha: D3D11_BLEND_OP_ADD,
        RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
    };
    let mut blend: Option<ID3D11BlendState> = None;
    unsafe {
        device.CreateBlendState(&blend_desc, Some(&mut blend)).ok()?;
    }

    let rast_desc = D3D11_RASTERIZER_DESC {
        FillMode: D3D11_FILL_SOLID,
        CullMode: D3D11_CULL_NONE,
        ScissorEnable: false.into(),
        DepthClipEnable: false.into(),
        ..Default::default()
    };
    let mut rasterizer: Option<ID3D11RasterizerState> = None;
    unsafe {
        device
            .CreateRasterizerState(&rast_desc, Some(&mut rasterizer))
            .ok()?;
    }

    let samp_desc = D3D11_SAMPLER_DESC {
        Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
        AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
        AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
        AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
        ComparisonFunc: D3D11_COMPARISON_ALWAYS,
        MaxLOD: f32::MAX,
        ..Default::default()
    };
    let mut sampler: Option<ID3D11SamplerState> = None;
    unsafe {
        device
            .CreateSamplerState(&samp_desc, Some(&mut sampler))
            .ok()?;
    }

    let rtv = create_rtv_for_swapchain(swap_chain, &device);

    Some(Dx11RendererState {
        config,
        start_time: Instant::now(),
        corner_visible: true,
        was_hotkey_down: false,
        device,
        context,
        rtv,
        srv,
        tex_width: badge.width,
        tex_height: badge.height,
        vs: vs?,
        ps: ps?,
        cb: cb?,
        blend: blend?,
        rasterizer: rasterizer?,
        sampler: sampler?,
    })
}

fn draw_overlay_dx11(swap_chain: &IDXGISwapChain) {
    let Ok(mut guard) = DX11_STATE.try_lock() else {
        return;
    };

    if guard.is_none() {
        *guard = init_dx11_state(swap_chain);
    }

    let Some(state) = guard.as_mut() else {
        return;
    };

    // Phím tắt Shift + V
    let shift_down = unsafe { (GetAsyncKeyState(VK_SHIFT as i32) as u16 & 0x8000) != 0 };
    let v_down = unsafe { (GetAsyncKeyState(b'V' as i32) as u16 & 0x8000) != 0 };
    let combo_down = shift_down && v_down;
    if combo_down && !state.was_hotkey_down {
        state.corner_visible = !state.corner_visible;
    }
    state.was_hotkey_down = combo_down;

    let elapsed = state.start_time.elapsed().as_secs_f32();
    let is_splash = elapsed < state.config.splash_seconds;
    if !is_splash && !(state.config.show_corner_watermark && state.corner_visible) {
        return;
    }

    if state.rtv.is_none() {
        state.rtv = create_rtv_for_swapchain(swap_chain, &state.device);
    }
    let Some(rtv) = state.rtv.as_ref() else {
        return;
    };

    let Ok(sc_desc) = (unsafe { swap_chain.GetDesc() }) else {
        return;
    };
    let screen_w = sc_desc.BufferDesc.Width.max(1) as f32;
    let screen_h = sc_desc.BufferDesc.Height.max(1) as f32;

    let tex_w = state.tex_width as f32;
    let tex_h = state.tex_height as f32;

    let (px_x, px_y) = if is_splash {
        ((screen_w - tex_w) * 0.5, 24.0)
    } else {
        (screen_w - tex_w - 18.0, screen_h - tex_h - 16.0)
    };

    let bounds = QuadBounds {
        x: (px_x / screen_w) * 2.0 - 1.0,
        y: 1.0 - (px_y / screen_h) * 2.0,
        w: (tex_w / screen_w) * 2.0,
        h: (tex_h / screen_h) * 2.0,
    };

    let ctx = &state.context;

    // Lưu trạng thái pipeline của game
    let mut old_rtvs: [Option<ID3D11RenderTargetView>; 1] = [None];
    let mut old_dsv = None;
    let mut old_vp_count: u32 = 1;
    let mut old_vps = [D3D11_VIEWPORT::default()];
    let mut old_blend: Option<ID3D11BlendState> = None;
    let mut old_blend_factor = [0.0f32; 4];
    let mut old_sample_mask: u32 = 0;
    let mut old_depth: Option<ID3D11DepthStencilState> = None;
    let mut old_stencil_ref: u32 = 0;
    let mut old_rast: Option<ID3D11RasterizerState> = None;
    let mut old_vs: Option<ID3D11VertexShader> = None;
    let mut old_ps: Option<ID3D11PixelShader> = None;
    let mut old_il: Option<ID3D11InputLayout> = None;
    let old_topo: D3D_PRIMITIVE_TOPOLOGY;
    let mut old_ps_srv: [Option<ID3D11ShaderResourceView>; 1] = [None];
    let mut old_ps_samp: [Option<ID3D11SamplerState>; 1] = [None];
    let mut old_vs_cb: [Option<ID3D11Buffer>; 1] = [None];

    unsafe {
        ctx.OMGetRenderTargets(Some(&mut old_rtvs), Some(&mut old_dsv));
        ctx.RSGetViewports(&mut old_vp_count, Some(old_vps.as_mut_ptr()));
        ctx.OMGetBlendState(
            Some(&mut old_blend),
            Some(&mut old_blend_factor),
            Some(&mut old_sample_mask),
        );
        ctx.OMGetDepthStencilState(Some(&mut old_depth), Some(&mut old_stencil_ref));
        ctx.RSGetState().ok().map(|r| old_rast = Some(r));
        ctx.VSGetShader(&mut old_vs, None, None);
        ctx.PSGetShader(&mut old_ps, None, None);
        ctx.IAGetInputLayout().ok().map(|il| old_il = Some(il));
        old_topo = ctx.IAGetPrimitiveTopology();
        ctx.PSGetShaderResources(0, Some(&mut old_ps_srv));
        ctx.PSGetSamplers(0, Some(&mut old_ps_samp));
        ctx.VSGetConstantBuffers(0, Some(&mut old_vs_cb));

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        if ctx
            .Map(&state.cb, 0, D3D11_MAP_WRITE_DISCARD, 0, Some(&mut mapped))
            .is_ok()
        {
            std::ptr::copy_nonoverlapping(
                &bounds as *const QuadBounds,
                mapped.pData as *mut QuadBounds,
                1,
            );
            ctx.Unmap(&state.cb, 0);
        }

        let vp = D3D11_VIEWPORT {
            TopLeftX: 0.0,
            TopLeftY: 0.0,
            Width: screen_w,
            Height: screen_h,
            MinDepth: 0.0,
            MaxDepth: 1.0,
        };

        let rtv_slice = [Some(rtv.clone())];
        ctx.OMSetRenderTargets(Some(&rtv_slice), None);
        ctx.RSSetViewports(Some(&[vp]));
        ctx.OMSetBlendState(&state.blend, None, 0xFFFFFFFF);
        ctx.OMSetDepthStencilState(None, 0);
        ctx.RSSetState(&state.rasterizer);
        ctx.IASetInputLayout(None);
        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
        ctx.VSSetShader(&state.vs, None);
        ctx.VSSetConstantBuffers(0, Some(&[Some(state.cb.clone())]));
        ctx.PSSetShader(&state.ps, None);
        ctx.PSSetShaderResources(0, Some(&[Some(state.srv.clone())]));
        ctx.PSSetSamplers(0, Some(&[Some(state.sampler.clone())]));

        ctx.Draw(4, 0);
        DX11_PRESENT_COUNT.fetch_add(1, Ordering::Relaxed);

        // Khôi phục toàn bộ trạng thái pipeline cho game
        ctx.OMSetRenderTargets(Some(&old_rtvs), old_dsv.as_ref());
        if old_vp_count > 0 {
            ctx.RSSetViewports(Some(&old_vps[..old_vp_count as usize]));
        }
        ctx.OMSetBlendState(old_blend.as_ref(), Some(&old_blend_factor), old_sample_mask);
        ctx.OMSetDepthStencilState(old_depth.as_ref(), old_stencil_ref);
        ctx.RSSetState(old_rast.as_ref());
        ctx.IASetInputLayout(old_il.as_ref());
        ctx.IASetPrimitiveTopology(old_topo);
        ctx.VSSetShader(old_vs.as_ref(), None);
        ctx.VSSetConstantBuffers(0, Some(&old_vs_cb));
        ctx.PSSetShader(old_ps.as_ref(), None);
        ctx.PSSetShaderResources(0, Some(&old_ps_srv));
        ctx.PSSetSamplers(0, Some(&old_ps_samp));
    }
}

unsafe extern "system" fn hooked_present(
    swap_chain_ptr: *mut c_void,
    sync_interval: u32,
    flags: u32,
) -> i32 {
    if !swap_chain_ptr.is_null() && (flags & DXGI_PRESENT_TEST_FLAG) == 0 {
        let borrowed = unsafe { IDXGISwapChain::from_raw_borrowed(&swap_chain_ptr) };
        if let Some(sc) = borrowed {
            draw_overlay_dx11(sc);
        }
    }

    let orig = ORIG_PRESENT.load(Ordering::Acquire);
    if orig == 0 {
        return 0;
    }
    let f: PresentFn = unsafe { std::mem::transmute(orig) };
    unsafe { f(swap_chain_ptr, sync_interval, flags) }
}

unsafe extern "system" fn hooked_present1(
    swap_chain_ptr: *mut c_void,
    sync_interval: u32,
    present_flags: u32,
    present_parameters: *const c_void,
) -> i32 {
    if !swap_chain_ptr.is_null() && (present_flags & DXGI_PRESENT_TEST_FLAG) == 0 {
        let borrowed = unsafe { IDXGISwapChain::from_raw_borrowed(&swap_chain_ptr) };
        if let Some(sc) = borrowed {
            draw_overlay_dx11(sc);
        }
    }

    let orig = ORIG_PRESENT1.load(Ordering::Acquire);
    if orig == 0 {
        return 0;
    }
    let f: Present1Fn = unsafe { std::mem::transmute(orig) };
    unsafe { f(swap_chain_ptr, sync_interval, present_flags, present_parameters) }
}

const DXGI_PRESENT_TEST_FLAG: u32 = DXGI_PRESENT(0x00000001).0;

unsafe extern "system" fn hooked_resize_buffers(
    swap_chain_ptr: *mut c_void,
    buffer_count: u32,
    width: u32,
    height: u32,
    new_format: u32,
    swap_chain_flags: u32,
) -> i32 {
    if let Ok(mut guard) = DX11_STATE.try_lock()
        && let Some(state) = guard.as_mut()
    {
        state.rtv = None;
    }

    let orig = ORIG_RESIZE_BUFFERS.load(Ordering::Acquire);
    if orig == 0 {
        return HRESULT(0).0;
    }
    let f: ResizeBuffersFn = unsafe { std::mem::transmute(orig) };
    unsafe {
        f(
            swap_chain_ptr,
            buffer_count,
            width,
            height,
            new_format,
            swap_chain_flags,
        )
    }
}

unsafe extern "system" fn dummy_wnd_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

/// Tạo thiết bị DX11 tạm để lấy địa chỉ hàm thật của IDXGISwapChain::Present & ResizeBuffers.
pub fn try_install_dx11_hook() -> bool {
    let class_name = to_wide_null("HOKAVH_DummyDX11");
    let hinstance = unsafe { GetModuleHandleW(null()) };

    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: 0,
        lpfnWndProc: Some(dummy_wnd_proc),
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

    let dummy_hwnd = unsafe {
        CreateWindowExW(
            0,
            class_name.as_ptr(),
            class_name.as_ptr(),
            WS_OVERLAPPEDWINDOW,
            0,
            0,
            100,
            100,
            null_mut(),
            null_mut(),
            hinstance,
            null(),
        )
    };

    if dummy_hwnd.is_null() {
        unsafe { UnregisterClassW(class_name.as_ptr(), hinstance) };
        return false;
    }

    let sc_desc = DXGI_SWAP_CHAIN_DESC {
        BufferDesc: DXGI_MODE_DESC {
            Width: 100,
            Height: 100,
            Format: DXGI_FORMAT(DXGI_FORMAT_R8G8B8A8_UNORM.0),
            ..Default::default()
        },
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
        BufferCount: 1,
        OutputWindow: HWND(dummy_hwnd as *mut c_void),
        Windowed: true.into(),
        SwapEffect: DXGI_SWAP_EFFECT_DISCARD,
        Flags: 0,
    };

    let mut swap_chain: Option<IDXGISwapChain> = None;
    let mut device: Option<ID3D11Device> = None;
    let feature_levels = [D3D_FEATURE_LEVEL_11_0];

    let hr = unsafe {
        D3D11CreateDeviceAndSwapChain(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            windows::Win32::Foundation::HMODULE(null_mut()),
            D3D11_CREATE_DEVICE_FLAG(0),
            Some(&feature_levels),
            D3D11_SDK_VERSION,
            Some(&sc_desc),
            Some(&mut swap_chain),
            Some(&mut device),
            None,
            None,
        )
    };

    let mut success = false;
    if hr.is_ok()
        && let Some(sc) = swap_chain
    {
        let vtable_ptr = unsafe { *(sc.as_raw() as *const *const usize) };
        let present_addr = unsafe { *vtable_ptr.add(8) };
        let resize_addr = unsafe { *vtable_ptr.add(13) };

        if let Some(tramp_present) =
            unsafe { install_inline_hook(present_addr, hooked_present as *const () as usize) }
        {
            ORIG_PRESENT.store(tramp_present, Ordering::Release);
            if let Some(tramp_resize) = unsafe {
                install_inline_hook(resize_addr, hooked_resize_buffers as *const () as usize)
            } {
                ORIG_RESIZE_BUFFERS.store(tramp_resize, Ordering::Release);
            }
            if let Ok(sc1) = sc.cast::<IDXGISwapChain1>() {
                let vtable1 = unsafe { *(sc1.as_raw() as *const *const usize) };
                let present1_addr = unsafe { *vtable1.add(22) };
                if let Some(tramp_present1) = unsafe {
                    install_inline_hook(present1_addr, hooked_present1 as *const () as usize)
                } {
                    ORIG_PRESENT1.store(tramp_present1, Ordering::Release);
                }
            }
            DX11_HOOK_ACTIVE.store(true, Ordering::Release);
            success = true;
        }
    }

    unsafe {
        DestroyWindow(dummy_hwnd);
        UnregisterClassW(class_name.as_ptr(), hinstance);
    }

    success
}
