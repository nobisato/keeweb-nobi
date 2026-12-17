# Phát hành

## Chuẩn bị một lần

1. **Trang giới thiệu:** GitHub → Settings → Pages → Source: *Deploy from a branch*, nhánh `main`, thư mục `/docs`. Trang sẽ ở <https://nobisato.github.io/keeweb-nobi/>.
2. **Báo lỗi bảo mật kín:** Settings → Advanced Security (hoặc Code security) → bật *Private vulnerability reporting*.
3. **Mã đăng nhập:** Settings → Secrets and variables → Actions → *New repository secret*:
   - `NOBI_GOOGLE_CLIENT_ID`, `NOBI_GOOGLE_CLIENT_SECRET` (bắt buộc)
   - `NOBI_MICROSOFT_CLIENT_ID` (không có thì bản phát hành không có OneDrive)
4. **Google Cloud** → Google Auth Platform → Branding:
   - Trang chủ: `https://nobisato.github.io/keeweb-nobi/`
   - Chính sách riêng tư: `https://nobisato.github.io/keeweb-nobi/privacy.html`
   - Tên miền được phép: `nobisato.github.io`

   Rồi vào Audience → *Publish app*.

## Mỗi lần phát hành

1. Đổi số phiên bản ở `package.json`, `src-tauri/Cargo.toml` và `src-tauri/tauri.conf.json` cho giống nhau. Ghi thay đổi vào `CHANGELOG.md`.
2. Nếu đã đổi thư viện: `npm ci && python3 scripts/licenses.py`.
3. Commit, push, rồi gắn thẻ: `git tag v0.2.0 && git push origin v0.2.0`.
4. GitHub tự chạy test, đóng gói và tạo một **bản nháp** ở mục Releases.
5. Dựng APK trên máy có khóa ký: `scripts/apk.sh` (xem [android.md](android.md)), đổi tên thành `keeweb-nobi-<phiên bản>.apk` rồi kéo vào bản nháp. Khóa ký không đưa lên GitHub.
6. Tải file trong bản nháp về, cài thử, đăng nhập thử, rồi bấm *Publish release*.
