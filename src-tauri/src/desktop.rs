//! What only the Linux app has: file dialogs, the system keyring, its clipboard and its lock screen signals.
use crate::{files, text, App, Res};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_dialog::DialogExt;

const KEYRING_SERVICE: &str = "keeweb-nobi";

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn pick_vault(handle: &AppHandle) -> Res<Option<(String, PathBuf)>> {
    let Some(p) = handle.dialog().file().add_filter("KeePass", &["kdbx"]).blocking_pick_file() else { return Ok(None) };
    let path = p.into_path().map_err(text)?;
    Ok(Some((name_of(&path), path)))
}

/// Writes a new file where the person chooses. `ext` is "kdbx", "keyx", or empty for any kind.
pub fn create_file(handle: &AppHandle, name: &str, ext: &str, data: &[u8], _lasting: bool) -> Res<Option<(String, PathBuf)>> {
    let mut dialog = handle.dialog().file().set_file_name(name);
    if !ext.is_empty() {
        dialog = dialog.add_filter("KeePass", &[ext]);
    }
    let Some(p) = dialog.blocking_save_file() else { return Ok(None) };
    let mut path = p.into_path().map_err(text)?;
    if !ext.is_empty() && path.extension().is_none_or(|e| e != ext) {
        path.as_mut_os_string().push(format!(".{ext}"));
    }
    files::write_new(&path, data).map_err(files::exists_as("exists"))?;
    Ok(Some((name_of(&path), path)))
}

pub fn pick_file(handle: &AppHandle, max: usize) -> Res<Option<(String, Vec<u8>)>> {
    let Some(p) = handle.dialog().file().blocking_pick_file() else { return Ok(None) };
    let path = p.into_path().map_err(text)?;
    // Reads at most one byte too many: special files such as pipes report no size, and a file can grow meanwhile.
    let mut data = Vec::new();
    std::fs::File::open(&path).and_then(|f| f.take(max as u64 + 1).read_to_end(&mut data)).map_err(text)?;
    if data.len() > max {
        return Err("file-too-large".into());
    }
    Ok(Some((name_of(&path), data)))
}

pub fn read(path: &Path) -> Res<Option<Vec<u8>>> {
    crate::read_opt(path)
}

pub fn write_if(path: &Path, data: &[u8], rev: &str) -> Res<()> {
    files::write_if(path, data, rev).map_err(files::exists_as("conflict"))
}

pub fn open_url(u: &str) -> Res<()> {
    tauri_plugin_opener::open_url(u, None::<&str>).map_err(text)
}

pub use open_url as open_sign_in;

pub const SIGNED_IN: (&str, &str) = ("text/plain", "You can close this tab and return to KeeWeb Nobi.");

pub fn come_back() {}

pub fn sign_in_over() {}

#[derive(Default)]
pub struct Clipboard(Mutex<Option<arboard::Clipboard>>);

impl Clipboard {
    pub fn copy(&self, value: &str, secret: bool, _: u32) -> Res<()> {
        use arboard::SetExtLinux;
        let mut slot = self.0.lock().unwrap();
        if slot.is_none() {
            *slot = Some(arboard::Clipboard::new().map_err(text)?);
        }
        let set = slot.as_mut().unwrap().set();
        let set = if secret { set.exclude_from_history() } else { set };
        set.text(value).map_err(text)
    }

    /// The picture in the clipboard as RGBA pixels, shrunk to at most `max` pixels a side. The web view gets none when
    /// a picture is pasted, so a QR code screenshot is read from here.
    pub fn image(&self, max: usize) -> Res<Option<(usize, usize, Vec<u8>)>> {
        let mut slot = self.0.lock().unwrap();
        if slot.is_none() {
            *slot = Some(arboard::Clipboard::new().map_err(text)?);
        }
        let picture = match slot.as_mut().unwrap().get_image() {
            Ok(p) => p,
            Err(arboard::Error::ContentNotAvailable | arboard::Error::ConversionFailure) => return Ok(None),
            Err(e) => return Err(text(e)),
        };
        Ok(Some(shrink(picture.width, picture.height, &picture.bytes, max)))
    }

    /// Clears the clipboard if it still holds the text with this revision.
    pub fn clear(&self, ours: &str) {
        if let Some(c) = self.0.lock().unwrap().as_mut() {
            if c.get_text().is_ok_and(|t| files::rev_of(t.as_bytes()) == ours) {
                let _ = c.clear();
            }
        }
    }
}

/// Every `step`th pixel, so the larger side is at most `max`. Enough for a QR code, and keeps the answer small.
fn shrink(w: usize, h: usize, rgba: &[u8], max: usize) -> (usize, usize, Vec<u8>) {
    let step = w.max(h).div_ceil(max).max(1);
    let (nw, nh) = (w.div_ceil(step), h.div_ceil(step));
    let mut out = Vec::with_capacity(nw * nh * 4);
    for y in (0..h).step_by(step) {
        for x in (0..w).step_by(step) {
            let i = (y * w + x) * 4;
            out.extend_from_slice(rgba.get(i..i + 4).unwrap_or(&[255; 4]));
        }
    }
    (nw, nh, out)
}

#[cfg(test)]
#[test]
fn shrinks_pictures() {
    let rgba: Vec<u8> = (0..5 * 3).flat_map(|n| [n as u8, 0, 0, 255]).collect();
    assert_eq!(shrink(5, 3, &rgba, 10), (5, 3, rgba.clone()));
    let (w, h, small) = shrink(5, 3, &rgba, 2);
    assert_eq!((w, h), (2, 1));
    assert_eq!(small, [0, 0, 0, 255, 3, 0, 0, 255]);
}

fn entry(name: &str) -> Res<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, name).map_err(|_| "keyring".into())
}

pub fn load_token(name: &str) -> Res<Option<String>> {
    match entry(name)?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("keyring".into()),
    }
}

pub fn store_token(name: &str, token: &str) -> Res<()> {
    entry(name)?.set_password(token).map_err(|_| "keyring".into())
}

pub fn forget_token(name: &str) -> Res<()> {
    match entry(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("keyring".into()),
    }
}

pub fn http() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
}

pub fn is_interface(url: &url::Url) -> bool {
    url.scheme() == "tauri"
}

pub fn prepare(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    no_core_dumps();
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
}

pub fn watch(handle: AppHandle) {
    tauri::async_runtime::spawn(watch_screen(handle));
}

/// Tells the interface to lock when the screen locks or the computer sleeps.
async fn watch_screen(handle: AppHandle) {
    use futures_util::{future::join_all, StreamExt};
    const LOGIND: &str = "org.freedesktop.login1";
    let watch = |conn: zbus::Result<zbus::Connection>, sender: Option<&'static str>, iface: &'static str, member: &'static str| {
        let handle = handle.clone();
        async move {
            let mut rule = zbus::MatchRule::builder()
                .msg_type(zbus::message::Type::Signal)
                .interface(iface)?
                .member(member)?;
            // Other users can send signals on the system bus too.
            if let Some(s) = sender {
                rule = rule.sender(s)?;
            }
            let mut s = zbus::MessageStream::for_match_rule(rule.build(), &conn?, None).await?;
            while let Some(Ok(msg)) = s.next().await {
                let on = handle.state::<App>().config.lock().unwrap().settings.lock_with_screen;
                // "Lock" carries no value; the others say whether the lock or the sleep begins or ends.
                if on && (member == "Lock" || msg.body().deserialize::<bool>().unwrap_or(false)) {
                    let _ = handle.emit("lock", ());
                }
            }
            zbus::Result::Ok(())
        }
    };
    let (session, system) = (zbus::Connection::session().await, zbus::Connection::system().await);
    let savers = [
        "org.gnome.ScreenSaver",
        "org.freedesktop.ScreenSaver",
        "org.cinnamon.ScreenSaver",
        "org.mate.ScreenSaver",
        "org.xfce.ScreenSaver",
    ];
    let mut all: Vec<_> = savers.iter().map(|i| watch(session.clone(), None, i, "ActiveChanged")).collect();
    all.push(watch(system.clone(), Some(LOGIND), "org.freedesktop.login1.Manager", "PrepareForSleep"));
    all.push(watch(system, Some(LOGIND), "org.freedesktop.login1.Session", "Lock"));
    join_all(all).await;
}

/// Keeps open vaults out of crash reports. 1 instead of 0, because 0 does not stop the kernel from handing the memory
/// to a crash reporter such as apport. The web process inherits this.
fn no_core_dumps() {
    use rustix::process::{getrlimit, setrlimit, Resource, Rlimit};
    let maximum = getrlimit(Resource::Core).maximum;
    let _ = setrlimit(Resource::Core, Rlimit { current: Some(maximum.map_or(1, |m| m.min(1))), maximum });
}

#[cfg(test)]
mod tests {
    /// Read-only check against the real keyring: cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn system_keyring_answers() {
        let r = tokio::task::spawn_blocking(|| super::load_token("onedrive")).await.unwrap();
        assert!(r.is_ok(), "{r:?}");
    }
}
