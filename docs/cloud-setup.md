# Tạo mã ứng dụng Google và Microsoft

Chỉ người phát hành app làm việc này, một lần. Người dùng chỉ cần bấm "Connect".

## Google Drive

1. Vào <https://console.cloud.google.com>, tạo dự án mới tên `KeeWeb Nobi`.
2. **APIs & Services → Library**: bật **Google Drive API** và **Google Picker API**.
3. **Google Auth Platform → Branding**: điền tên app và email hỗ trợ. **Audience**: chọn **External**.
4. **Data Access**: chỉ thêm quyền `https://www.googleapis.com/auth/drive.file`. Đừng thêm quyền Drive nào khác, vì các quyền rộng hơn phải qua kiểm định bảo mật.
5. **Clients → Create client**: loại **Desktop app**. Lưu lại **Client ID** và **Client secret**.
6. Khi đã thử xong: **Audience → Publish app**. Nếu để ở chế độ Testing, đăng nhập sẽ hết hạn sau 7 ngày.

## OneDrive

1. Vào <https://entra.microsoft.com> → **App registrations → New registration**.
2. Tên `KeeWeb Nobi`. Loại tài khoản: **mọi tổ chức và tài khoản Microsoft cá nhân**.
3. **Redirect URI**: nền tảng **Public client/native (mobile & desktop)**, địa chỉ `http://localhost`.
4. **API permissions → Microsoft Graph → Delegated**: thêm `Files.ReadWrite` và `offline_access`.
5. Lưu lại **Application (client) ID**. Không tạo client secret.

## Đưa mã vào app

**Để thử ngay, không cần dựng lại:** tạo file `~/.config/io.github.keewebnobi.app/oauth.json` rồi mở lại app:

```json
{
  "google": { "id": "….apps.googleusercontent.com", "secret": "…" },
  "microsoft": { "id": "…" }
}
```

**Để phát hành:** đặt biến môi trường trước khi dựng:

```sh
NOBI_GOOGLE_CLIENT_ID=… NOBI_GOOGLE_CLIENT_SECRET=… NOBI_MICROSOFT_CLIENT_ID=… npx tauri build
```

Với app cài trên máy, Google không coi client secret là bí mật (ai cũng trích được từ file cài). Dù vậy đừng đưa nó lên kho mã công khai, để tránh bị quét và khóa tự động.
