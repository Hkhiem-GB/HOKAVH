# HOKAVH — Công cụ Việt hóa Game PC

**HOKAVH** là ứng dụng desktop giúp bạn tự động hóa quy trình Việt hóa các trò chơi PC chưa hỗ trợ tiếng Việt — từ nhận diện thư mục game, trích xuất lời thoại & giao diện, dịch thuật bằng AI theo nhiều văn phong tự nhiên, cho đến đóng gói, cài đặt và sao lưu an toàn.

---

## Tải về máy tính (Windows)

Bạn không cần cài môi trường lập trình để sử dụng HOKAVH:

1. Truy cập mục **[Releases](https://github.com/Hkhiem-GB/HOKAVH/releases)** ở thanh bên phải (hoặc tab Releases).
2. Tải một trong hai tệp mới nhất:
   - **`HOKAVH-Installer-1.3.5.exe`** — Bộ cài đặt chuẩn có tạo lối tắt ngoài màn hình.
   - **`HOKAVH-Portable-1.3.5.exe`** — Bản chạy ngay không cần cài đặt.
3. Mở ứng dụng, thêm thư mục game của bạn (Steam, Epic Games, Xbox hoặc bản rời) rồi bấm **Bắt đầu** ở mục **Dự án Việt hóa**.

> [!NOTE]
> Khi tải bản mới về máy từ GitHub Releases, bạn có thể kiểm tra cập nhật trực tiếp ngay bên trong mục **Cài đặt** của ứng dụng.

---

## Tính năng chính

- **Tự động nhận diện đa nền tảng & đa cách đóng gói:**
  Quét trực tiếp thư mục cài đặt game Steam, Epic Games, Xbox / PC Game Pass hoặc bản rời (`.exe`, Unity, Unreal Engine, Godot, Ren’Py, RPG Maker, NW.js / Construct `package.nw`, Electron `app.asar`, LÖVE2D...). Tự động lấy tên game, phiên bản, ảnh đại diện hoặc cho phép thêm ảnh thủ công.
- **Trích xuất & Đóng gói bản Việt hóa:**
  Hỗ trợ trích xuất tệp ngôn ngữ mở (`.json`, `.po`, `.csv`, `.tsv`, `.txt`, `.ini`, `.xml`), tài nguyên Unity (`.assets`, `TextAsset`, `MonoBehaviour`), bảng ngôn ngữ Construct (`c2array` trong `package.nw`), Ren’Py (`.rpy`), RPG Maker (`System.json` / `Map*.json`), kèm bộ vá font tiếng Việt và xử lý mục chọn ngôn ngữ ngay trong game.
- **Dịch AI đa phong cách & Bảng thuật ngữ:**
  Hỗ trợ kết nối **Gemini AI** (qua API Key cá nhân hoặc đăng nhập Google) và **ChatGPT (OpenAI)** với nhiều hồ sơ dịch thuật (tự nhiên, hài hước, kiếm hiệp, hành động, kinh dị, tùy chỉnh...). Tự động giữ nguyên biến code và thuật ngữ cố định, tự bỏ qua các khối dữ liệu số/code không cần dịch.
- **Đóng gói, Chia sẻ & An toàn cho game bản quyền:**
  - Tự động quét Anti-Cheat (EasyAntiCheat, BattlEye, Vanguard...) và cảnh báo trước khi cài tệp nhạy cảm.
  - Tự động sao lưu tệp gốc trước khi cài đặt để có thể gỡ sạch về nguyên bản chỉ bằng một nút bấm.
  - Xuất / nhập gói chia sẻ `.zip` để gửi bản Việt hóa cho bạn bè cài nhanh.
- **Overlay giới thiệu trong game (tùy chọn cho game Offline):**
  Hỗ trợ chèn lớp phủ hiển thị dòng giới thiệu bản Việt hóa trên cửa sổ game và bật/tắt nhanh bằng phím tắt `Shift + V`.

---

## Cấu hình kết nối cá nhân (tùy chọn)

Khi sử dụng trực tiếp bản cài đặt, bạn có thể nhập API Key (Gemini hoặc ChatGPT) và tùy chỉnh thư mục làm việc ngay trong màn hình **Cài đặt** của ứng dụng. Mọi khóa cá nhân được lưu cục bộ trên máy của bạn và không chia sẻ ra ngoài.

Nếu bạn chạy từ mã nguồn và muốn dùng đồng bộ cơ sở dữ liệu hoặc cấu hình sẵn biến môi trường, hãy sao chép `.env.example` thành `.env` rồi điền thông tin tài khoản của riêng bạn (không chia sẻ hay đưa tệp `.env` lên GitHub).

---

## Dành cho lập trình viên (Chạy từ mã nguồn)

### Yêu cầu môi trường
- **Node.js** 20+ và **pnpm** 10+
- **Rust toolchain** (chỉ cần khi muốn biên dịch lại `packages/overlay-dll`)

### Các lệnh thường dùng

```bash
# Cài đặt phụ thuộc
cd apps/desktop
pnpm install

# Chạy ứng dụng ở chế độ phát triển
pnpm dev

# Kiểm tra TypeScript & ESLint
pnpm typecheck
pnpm lint

# Build bản sản xuất & đóng gói bộ cài Windows (.exe)
pnpm package:win
```

### Cấu trúc dự án

- `apps/desktop`: Ứng dụng Electron + React + TypeScript chính.
- `packages/database`: Tầng kết nối và mô hình lưu trữ MongoDB (Mongoose).
- `packages/overlay-dll`: Mã nguồn Rust biên dịch `hokavh_overlay.dll` hỗ trợ lớp phủ DirectX / Win32.
- `resources/overlay`: Thư viện DLL lớp phủ đóng gói kèm ứng dụng.
