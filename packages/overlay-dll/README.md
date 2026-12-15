# HOKAVH Universal Overlay Proxy DLL (Rust)

Crate Rust biên dịch ra `hokavh_overlay.dll` dùng làm Proxy DLL (`version.dll` hoặc `dxgi.dll`) để hiển thị dòng giới thiệu tiếng Việt (mặc định: `"Việt hóa bởi HOKAVH"`) khi khởi động game và ở góc màn hình game.

## Đặc điểm kỹ thuật
- **Proxy DLL kép:** Tự động chuyển tiếp các hàm hệ thống của `version.dll` (17 hàm) và `dxgi.dll` (5 hàm) sang DLL gốc trong `System32`.
- **Hook DirectX 11 (`IDXGISwapChain::Present` & `ResizeBuffers`):** Tự động dò `d3d11.dll`, cài inline trampoline x64 lên SwapChain để vẽ badge thẳng vào backbuffer DirectX 11 (hoạt động cả ở chế độ Exclusive Fullscreen).
- **Dự phòng Win32 Layered Overlay:** Tự động dùng cửa sổ lớp phủ trong suốt xuyên chuột (`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE`) cho các game không dùng DX11 (Unity DX12/DX9, OpenGL, Vulkan, Ren'Py, RPG Maker...), tự ẩn khi DX11 hook kích hoạt.
- **Hiển thị tiếng Việt sắc nét:** Dùng `Segoe UI` + `ClearType` qua Win32 GDI tạo bitmap 32-bit BGRA, bấm `Shift + V` để bật/tắt dòng góc màn hình.
- **Không cần internet khi build:** Chỉ dùng `serde`, `serde_json`, `windows`, `windows-core` và `windows-sys`.

## Biên dịch DLL

```powershell
cd "d:\My Projects\hokavh\packages\overlay-dll"
cargo build --release --offline
```

Chép tệp `.dll` sau khi biên dịch vào thư mục tài nguyên của HOKAVH:

```powershell
New-Item -ItemType Directory -Force "..\..\resources\overlay"
Copy-Item ".\target\release\hokavh_overlay.dll" "..\..\resources\overlay\hokavh_overlay.dll" -Force
```

> **Lưu ý an toàn:** Chỉ dùng cho game offline / singleplayer. Không đặt Proxy DLL vào game có Anti-Cheat (Easy Anti-Cheat, BattlEye, Vanguard).
