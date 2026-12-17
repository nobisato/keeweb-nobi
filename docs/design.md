# KeeWeb Nobi: bản thiết kế

Ngày: 2026-12-17. Trạng thái: người dùng đã chọn hướng và yêu cầu viết thiết kế rồi code luôn.

## Mục đích

Trình quản lý mật khẩu cho Linux (sau đó là Android), đọc và ghi file `.kdbx`, đồng bộ qua OneDrive và Google Drive. Thay cho KeeWeb 1.18.7, vốn chạy trên Electron đã hết hỗ trợ. Cùng một file phải mở được bằng Keepass2Android và các app KeePass trên iOS.

## Mục tiêu

- Không làm hỏng hay mất dữ liệu trong file `.kdbx`, kể cả phần app không hiển thị (đính kèm, trường riêng, lịch sử).
- Giao diện không có quyền chạy lệnh, đọc file tùy ý hay tự ra mạng.
- Người dùng phổ thông chỉ cần bấm "Connect", không phải tự tạo mã ứng dụng.
- Tiếng Anh mặc định, có tiếng Việt. Giao diện kiểu macOS (tự vẽ khung cửa sổ, góc bo), màu nhấn xanh dương, sáng/tối theo hệ thống.

## Không làm

Bản web, plugin, tiện ích trình duyệt, Dropbox, WebDAV, Teams, YubiKey, Windows, macOS. Auto-type để sau.

## Cách làm đã cân nhắc

| Cách | Kết luận |
|---|---|
| Tauri + `kdbxweb` | **Người dùng chọn.** Bỏ Node.js và Electron, giữ thư viện `.kdbx` KeeWeb đã dùng nhiều năm |
| Tauri + crate `keepass` | Loại: phần ghi file còn ghi là thử nghiệm |
| Electron mới + mã cũ | Loại: phải liên tục nâng Electron |

## Kiến trúc

```
Giao diện (Preact, WebKitGTK)          Phần nền (Rust)
  mở khóa, sửa, gộp, OTP      <-IPC->    file, bản sao, Argon2
  kdbxweb                                OAuth, OneDrive, Google Drive
  CSP: không có mạng                     clipboard, khóa theo màn hình
```

- Ngoài lệnh của app, giao diện chỉ được nghe sự kiện và điều khiển cửa sổ của chính nó (kéo, thu nhỏ, phóng to, đóng).
- Giao diện chỉ gửi **ID của két**. Đường dẫn file nằm trong Rust và chỉ được thêm qua hộp thoại của hệ thống, OneDrive hoặc Google Picker.
- Mọi kết nối mạng đi từ Rust. CSP chặn giao diện gọi ra ngoài.
- Refresh token nằm trong Secret Service (GNOME Keyring, KWallet). Access token chỉ ở trong bộ nhớ. Không ghi token hay mật khẩu vào log.

## Lưu và đồng bộ

1. Tuần tự hóa, rồi **mở lại chính dữ liệu vừa tạo** và so số mục trước khi ghi.
2. Ghi kèm phiên bản đã đọc (`rev`). File trên máy dùng SHA-256, OneDrive dùng eTag, Google Drive dùng `headRevisionId`.
3. Nếu bên kia đã đổi: tải về, gộp bằng `kdbxweb`, ghi lại (tối đa 3 lần).
4. Nếu mất mạng hoặc lỗi: cất bản đã mã hóa vào máy (`stash`), lần mở sau sẽ tự gộp.
5. File trên máy ghi qua file tạm, `fsync`, rồi đổi tên. Giữ 10 bản sao gần nhất, cùng mỗi ngày một bản trong 7 ngày gần nhất có lưu. Bản tải về từ cloud cũng được sao lưu bản cũ trước khi thay.

Giới hạn đã biết: Google Drive API v3 không có ghi có điều kiện, nên app kiểm tra phiên bản ngay trước khi tải lên. Vẫn còn một khoảng rất ngắn có thể ghi đè; bản sao trên máy là lưới an toàn.

## Đăng nhập cloud

- Authorization code + PKCE, nhận kết quả ở `127.0.0.1`, cổng ngẫu nhiên, kiểm tra `state`.
- **Google:** chỉ xin `drive.file`, dùng Google Picker cho desktop (`trigger_onepick=true`). App chỉ thấy file người dùng chọn.
- **Microsoft:** `Files.ReadWrite offline_access`. Microsoft không có quyền theo từng file cho file có sẵn, nên quyền này rộng hơn Google. Cần nói rõ với người dùng.

## Mật mã

- Két mới: KDBX4, Argon2id, 64 MiB, 10 vòng, 2 luồng. (`kdbxweb` mặc định chỉ 1 MiB, quá yếu.)
- Bộ sinh mật khẩu dùng `crypto.getRandomValues` và loại mẫu lệch. Không dùng `Math.random`.

## Các bước

1. Lõi TypeScript và Rust, kèm test.
2. Giao diện Linux, gói `.deb` và `.rpm`. Kiểm tra chéo bằng một thư viện KeePass độc lập.
3. Người dùng tạo mã ứng dụng Google và Microsoft, thử đồng bộ thật.
4. APK cơ bản, sau đó vân tay và tự điền (Kotlin).
5. Flatpak và phát hành công khai, ghi rõ "beta" cho tới khi có người độc lập audit.

## Tên và giấy phép

MIT. KeeWeb Nobi là dự án không chính thức, không thuộc nhóm KeeWeb; README phải nói rõ. Logo tự vẽ, không dùng logo KeeWeb.
