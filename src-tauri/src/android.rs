//! What only the Android app has. The other half is NobiPlugin.kt: Android's file picker, keystore, clipboard and
//! window only answer to Java.
use crate::{blocking, files, text, App, Res};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::{mobile::PluginInvokeError, PluginHandle};
use tauri::{AppHandle, Emitter, Manager, State, Wry};

static PLUGIN: OnceLock<PluginHandle<Wry>> = OnceLock::new();

/// Waits for the answer, so this must not run on Android's main thread.
fn call<T: DeserializeOwned>(command: &str, args: impl Serialize) -> Res<T> {
    let plugin = PLUGIN.get().ok_or("not ready")?;
    plugin.run_mobile_plugin(command, args).map_err(|e| match e {
        PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_default(),
        e => text(e),
    })
}

/// A document of another app, such as a file manager or a cloud storage app.
fn is_document(path: &Path) -> bool {
    path.starts_with("content:")
}

#[derive(Deserialize)]
struct Document {
    uri: String,
    name: String,
}

#[derive(Deserialize)]
struct Picked {
    file: Option<Document>,
}

#[derive(Deserialize)]
struct Content {
    data: Option<String>,
}

fn pick(lasting: bool) -> Res<Option<Document>> {
    Ok(call::<Picked>("pick", json!({ "lasting": lasting }))?.file)
}

pub fn pick_vault(_: &AppHandle) -> Res<Option<(String, PathBuf)>> {
    Ok(pick(true)?.map(|d| (d.name, d.uri.into())))
}

/// `lasting` keeps access to the file after the app restarts, as a vault needs.
pub fn create_file(_: &AppHandle, name: &str, _ext: &str, data: &[u8], lasting: bool) -> Res<Option<(String, PathBuf)>> {
    let Some(d) = call::<Picked>("create", json!({ "name": name, "lasting": lasting }))?.file else { return Ok(None) };
    let path = PathBuf::from(d.uri);
    // Android lets people choose a file that is already there.
    if read(&path)?.is_some_and(|old| !old.is_empty()) {
        return Err("exists".into());
    }
    put(&path, data)?;
    Ok(Some((d.name, path)))
}

pub fn pick_file(_: &AppHandle, max: usize) -> Res<Option<(String, Vec<u8>)>> {
    let Some(d) = pick(false)? else { return Ok(None) };
    let c: Content = call("read", json!({ "uri": d.uri, "max": max })).map_err(|e| if e == "too-large" { "file-too-large".into() } else { e })?;
    let data = STANDARD.decode(c.data.ok_or("not-found")?).map_err(text)?;
    Ok(Some((d.name, data)))
}

/// Gives back the lasting access to a vault's file.
pub fn release(path: &Path) -> Res<()> {
    if is_document(path) {
        call::<()>("release", json!({ "uri": path }))?;
    }
    Ok(())
}

pub fn read(path: &Path) -> Res<Option<Vec<u8>>> {
    if !is_document(path) {
        return crate::read_opt(path);
    }
    let c: Content = call("read", json!({ "uri": path }))?;
    c.data.map(|d| STANDARD.decode(d).map_err(text)).transpose()
}

/// Writes a document and reads it back, as another app does the actual writing.
fn put(path: &Path, data: &[u8]) -> Res<()> {
    call::<()>("write", json!({ "uri": path, "data": STANDARD.encode(data) }))?;
    if read(path)?.as_deref() == Some(data) { Ok(()) } else { Err("not-stored".into()) }
}

pub fn write_if(path: &Path, data: &[u8], rev: &str) -> Res<()> {
    if !is_document(path) {
        return files::write_if(path, data, rev).map_err(files::exists_as("conflict"));
    }
    let old = read(path)?.ok_or("not-found")?;
    if files::rev_of(&old) != rev {
        return Err("conflict".into());
    }
    // Documents cannot be replaced in one step, so a write that went wrong is undone.
    put(path, data).inspect_err(|_| {
        let _ = put(path, &old);
    })
}

pub fn open_url(u: &str) -> Res<()> {
    call("open", json!({ "url": u, "tab": false }))
}

/// The page after a sign-in. Its button is for browsers that Android does not let us close.
pub const SIGNED_IN: (&str, &str) = (
    "text/html",
    "<!doctype html><meta name=viewport content=width=device-width><title>KeeWeb Nobi</title>\
     <body style=\"font:18px sans-serif;text-align:center;padding:30vh 24px\"><p>You can return to the app now.</p>\
     <a style=\"display:inline-block;padding:14px 22px;border-radius:12px;background:#0a66e8;color:#fff;text-decoration:none\" \
     href=\"keewebnobi://back\">Return to KeeWeb Nobi</a>",
);

/// In a tab on top of the app, so that Android keeps the app running to receive the answer.
pub fn open_sign_in(u: &str) -> Res<()> {
    call("open", json!({ "url": u, "tab": true }))
}

/// Closes the sign-in tab. Waits for that, because Android gives apps in the background no network.
pub fn come_back() {
    let _ = call::<()>("front", ());
}

pub fn sign_in_over() {
    let _ = call::<()>("signInOver", ());
}

#[derive(Default)]
pub struct Clipboard;

impl Clipboard {
    /// Android's web view hands pasted pictures to the page itself.
    pub fn image(&self, _max: usize) -> Res<Option<(usize, usize, Vec<u8>)>> {
        Ok(None)
    }

    /// Android stops our own timers while another app is in front, so it is also asked to clear this after `seconds`.
    pub fn copy(&self, value: &str, secret: bool, seconds: u32) -> Res<()> {
        call("copy", json!({ "value": value, "secret": secret, "seconds": seconds }))
    }

    /// Clears the clipboard, unless it is known to hold something else by now.
    pub fn clear(&self, ours: &str) {
        let _ = call::<()>("clear", json!({ "rev": ours }));
    }
}

pub fn load_token(name: &str) -> Res<Option<String>> {
    Ok(call::<Content>("loadToken", json!({ "name": name })).map_err(|_| "keyring")?.data)
}

pub fn store_token(name: &str, token: &str) -> Res<()> {
    call("storeToken", json!({ "name": name, "token": token })).map_err(|_| "keyring".into())
}

pub fn forget_token(name: &str) -> Res<()> {
    call("forgetToken", json!({ "name": name })).map_err(|_| "keyring".into())
}

/// With Mozilla's list of certificate authorities. Certificates added to the phone are not trusted.
pub fn http() -> reqwest::ClientBuilder {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS;
    reqwest::Client::builder().tls_certs_only(roots.iter().filter_map(|c| reqwest::Certificate::from_der(c).ok()))
}

pub fn is_interface(url: &url::Url) -> bool {
    url.host_str() == Some("tauri.localhost")
}

pub fn prepare(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    builder.plugin(
        tauri::plugin::Builder::<Wry>::new("nobi")
            .setup(|_, api| {
                let _ = PLUGIN.set(api.register_android_plugin("io.github.nobisato.keewebnobi", "NobiPlugin")?);
                Ok(())
            })
            .build(),
    )
}

/// Passes on the screen turning off and the back button.
pub fn watch(handle: AppHandle) {
    let events = Channel::<()>::new(move |body| {
        let InvokeResponseBody::Json(event) = body else { return Ok(()) };
        if event.contains("back") {
            handle.emit("back", ())?;
        } else if handle.state::<App>().config.lock().unwrap().settings.lock_with_screen {
            handle.emit("lock", ())?;
        }
        Ok(())
    });
    tauri::async_runtime::spawn_blocking(move || call::<()>("watch", json!({ "events": events })));
}

/// The space that the status bar and the navigation bar take, in CSS pixels.
#[derive(Deserialize, Serialize)]
pub struct Insets {
    top: f32,
    right: f32,
    bottom: f32,
    left: f32,
}

#[tauri::command(async)]
pub fn insets() -> Res<Insets> {
    call("insets", ())
}

/// Whether the status bar lies on something dark.
#[tauri::command(async)]
pub fn bars(dark: bool) -> Res<()> {
    call("bars", json!({ "dark": dark }))
}

/// Back to the home screen. The app stays open, as with the home button.
#[tauri::command(async)]
pub fn leave() -> Res<()> {
    call("leave", ())
}

/// Whether a vault can be opened with a fingerprint.
#[derive(Deserialize, Serialize)]
pub struct Finger {
    /// "ready", "none" (no fingerprint on this phone yet) or "no".
    can: String,
    saved: bool,
}

#[tauri::command]
pub async fn finger(app: State<'_, App>, id: String) -> Res<Finger> {
    let id = app.vault(&id)?.id;
    blocking(move || call("fingerState", json!({ "id": id }))).await
}

/// Asks for a fingerprint, then keeps what opens the vault.
#[tauri::command]
pub async fn finger_save(app: State<'_, App>, id: String, key: String, title: String, cancel: String) -> Res<()> {
    let id = app.vault(&id)?.id;
    let args = json!({ "id": id, "key": key, "title": title, "cancel": cancel });
    blocking(move || call::<Content>("fingerSave", args)).await.map(|_| ())
}

#[tauri::command]
pub async fn finger_load(app: State<'_, App>, id: String, title: String, cancel: String) -> Res<String> {
    let id = app.vault(&id)?.id;
    let args = json!({ "id": id, "title": title, "cancel": cancel });
    blocking(move || call::<Content>("fingerLoad", args)).await?.data.ok_or("finger-failed".into())
}

pub fn forget_finger(id: &str) -> Res<()> {
    call("fingerForget", json!({ "id": id }))
}

#[tauri::command]
pub async fn finger_forget(app: State<'_, App>, id: String) -> Res<()> {
    let id = app.vault(&id)?.id;
    blocking(move || forget_finger(&id)).await
}
