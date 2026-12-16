# BÀN GIAO KẾT NỐI RUSTDESK 3 CHIỀU (ĐIỆN THOẠI ↔ MÁY NHÀ ↔ MÁY CÔNG TY)

- **Thời điểm lưu bàn giao:** `2026-12-16T09:17:00+07:00` từ **`Máy Công Ty - ALPHA Luân`** (`DESKTOP-ARH78EU`).
- **Quyết định của chủ dự án:** **Giữ nguyên 100% bản cài đặt RustDesk chính thức có chữ ký số EV (`CN=Purslane`)** tại `C:\Program Files\RustDesk\rustdesk.exe` (không ghi đè bằng bản unsigned tự build) để chạy Windows Service 24/7 ổn định và điều khiển xuyên hộp thoại UAC / màn hình khóa.
- **Trạng thái `Máy Công Ty - ALPHA Luân`:**
  - **ID RustDesk:** `39765282`
  - **Trạng thái:** Service `Running` (`Automatic` 24/7), Unattended `ready: true` (`approve-mode = password`, `use-permanent-password`, `direct-server = Y`), đã lưu vào `mcp/devices.json` và đăng ký `rustdesk` MCP.

## Việc AI trên `Máy Nhà - Luân` cần thực hiện ngay khi người dùng nhắc bàn giao

1. Kiểm tra thư mục `rustdesk` trên **Máy Nhà** (`D:\CLAUDE CURSO WEBSITE LUAN\rustdesk` hoặc `D:\CLAUDE CURSO LUAN\rustdesk`). Nếu chưa clone thì chạy:
   ```powershell
   git clone --depth 1 https://github.com/luanlengoc1991-art/rustdesk.git "D:\CLAUDE CURSO WEBSITE LUAN\rustdesk"
   ```
   Nếu đã có thì `git pull --ff-only origin master`.
2. Chạy `node mcp/register-mcp.cjs` để gắn `rustdesk` MCP vào Antigravity, Claude Code và Codex trên Máy Nhà.
3. Kích hoạt cài đặt 1 chạm trên Máy Nhà:
   - Gọi `node -e "require('./mcp/rustdesk-mcp.cjs').callTool('rustdesk_setup_unattended', { launch: true, autoPassword: true }).then(console.log)"` (hoặc chạy `mcp\CAI-DAT-1-CHAM.cmd`) để người dùng bấm **Yes** 1 lần trên UAC.
   - Script sẽ tự giữ/cài bản chính thức EV-signed `C:\Program Files\RustDesk\rustdesk.exe`, bật Service 24/7 + tắt AC Sleep, tạo mật khẩu cố định 10 ký tự hiện lên bảng nổi `TopMost`, **tự động ghim thẻ `Máy Công Ty - ALPHA Luân (39765282)` vào mục Favorites (Yêu thích)** của RustDesk trên Máy Nhà, và tự động ghi ID công khai của Máy Nhà vào `mcp/devices.json`.
   - *(Nếu Máy Nhà đã cài sẵn Unattended và người dùng muốn giữ mật khẩu cũ của Máy Nhà: chỉ cần chạy `node mcp/rustdesk-mcp.cjs --sync-mesh --role home` không cần UAC).*
4. Sau khi `mcp/devices.json` đã có `devices.home.id` của Máy Nhà:
   - Chạy `node --test mcp/rustdesk-mcp.test.cjs`
   - Commit & push `mcp/devices.json` lên `origin/master` và gọi `sync_project(project="luanlengoc1991-art/rustdesk")` để **Máy Công Ty** tự động ghim ngược thẻ **`Máy Nhà - Luân`** vào Favorites!
