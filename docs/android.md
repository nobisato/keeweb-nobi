# Bản Android

Dùng chung mã với bản Linux. Phần riêng: `src-tauri/src/android.rs`, `src/phone.ts` và `src-tauri/gen/android/app/src/main/java/.../{MainActivity,NobiPlugin}.kt`.

## Dựng APK

Cần Android SDK ở `~/Android/Sdk` (có NDK), JDK 17, Node, Rust và:

```sh
rustup target add aarch64-linux-android
scripts/apk.sh
```

Kết quả: `release/keeweb-nobi.apk` (điện thoại 64-bit, Android 8 trở lên).

Muốn có nút Google Drive và OneDrive thì phải có mã ứng dụng lúc dựng: đặt `NOBI_GOOGLE_CLIENT_ID`, `NOBI_GOOGLE_CLIENT_SECRET`, `NOBI_MICROSOFT_CLIENT_ID`, hoặc để sẵn `oauth.json` như trong [cloud-setup.md](cloud-setup.md).

Mỗi lần phát hành phải tăng số phiên bản (xem [release.md](release.md)), vì Android không cài đè bản có số thấp hơn.

## Khóa ký

Nằm ở `~/.keeweb-nobi/` (`release.keystore` và `keystore.properties` chứa mật khẩu), ngoài kho mã.

- **Sao lưu cả hai tệp** ra nơi khác. Mất khóa thì không cập nhật được app đã cài: người dùng phải gỡ ra cài lại.
- Không gửi cho ai và không đưa lên Git. Ai có khóa này có thể làm bản cập nhật giả.

## Khác với bản Linux

- Tệp `.kdbx` được mở qua trình chọn tệp của Android, nên dùng được cả tệp nằm trong app Google Drive hoặc OneDrive trên máy.
- Token đăng nhập được mã hóa bằng khóa trong Android Keystore. Không có gì vào bản sao lưu của Android.
- Trong lúc chờ đăng nhập trên trình duyệt (tối đa 5 phút), app chạy một dịch vụ nền (`SignInService`). Không có nó, Android đóng băng app và trình duyệt không trả được kết quả về.
- App chặn chụp màn hình và hiện trống trong danh sách app gần đây.
- Android cắt mạng của app khoảng 5 giây sau khi chuyển sang app khác. Thay đổi chưa tải lên kịp vẫn nằm (đã mã hóa) trên máy và được đồng bộ ở lần mở sau.
- Mở khóa bằng vân tay (`Fingerprint.kt`), bật riêng cho từng két trong Cài đặt > Bảo mật. App không lưu mật khẩu chính mà lưu khóa băm từ nó, mã hóa bằng một khóa trong Android Keystore chỉ dùng được ngay sau khi quét đúng vân tay. Thêm vân tay mới vào máy thì khóa này bị hủy và phải bật lại.
- Chưa có: tự điền mật khẩu.
