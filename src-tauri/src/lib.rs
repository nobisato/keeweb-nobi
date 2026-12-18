mod cloud;
mod config;
mod files;
mod kdf;
mod oauth;
#[cfg_attr(target_os = "android", path = "android.rs")]
#[cfg_attr(not(target_os = "android"), path = "desktop.rs")]
mod platform;

use base64::{engine::general_purpose::STANDARD, Engine};
use config::{Config, Provider, Settings, Source, Vault};
use futures_util::future::{select, Either};
use oauth::{Access, Clients, Endpoints};
use serde::Serialize;
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, WindowEvent};

type Res<T> = Result<T, String>;

struct App {
    config_path: PathBuf,
    data: PathBuf,
    config: Mutex<Config>,
    clients: Clients,
    http: reqwest::Client,
    access: tokio::sync::Mutex<HashMap<&'static str, Access>>,
    clipboard: platform::Clipboard,
    /// Revision of the secret we last copied, so that we only clear our own text.
    copied: Mutex<Option<String>>,
    copy_count: AtomicU64,
    busy: AtomicBool,
    closing: AtomicBool,
    /// Ends a sign-in that still waits for the browser.
    cancel: tokio::sync::Notify,
}

pub(crate) fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).expect("system random source");
    b.iter().map(|b| format!("{b:02x}")).collect()
}

fn key(p: Provider) -> &'static str {
    match p {
        Provider::OneDrive => "onedrive",
        Provider::GDrive => "gdrive",
    }
}

fn text<E: ToString>(e: E) -> String {
    e.to_string()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(text)?
}

impl App {
    fn vault(&self, id: &str) -> Res<Vault> {
        self.config.lock().unwrap().find(id)
    }

    fn edit_config<T>(&self, f: impl FnOnce(&mut Config) -> T) -> Res<T> {
        let mut c = self.config.lock().unwrap();
        let r = f(&mut c);
        c.save(&self.config_path)?;
        Ok(r)
    }

    /// `id` comes from our own list, never straight from the interface.
    fn cache(&self, v: &Vault, ext: &str) -> PathBuf {
        self.data.join("cache").join(format!("{}.{ext}", v.id))
    }

    fn backups(&self, v: &Vault) -> PathBuf {
        self.data.join("backups").join(&v.id)
    }

    /// The cached copy may be the last good one, so it is kept before it gets replaced or removed.
    fn backup_cache(&self, v: &Vault) -> Res<()> {
        match read_opt(&self.cache(v, "kdbx"))? {
            Some(old) => files::backup(&self.backups(v), &old).map_err(text),
            None => Ok(()),
        }
    }

    /// Copies that only this app can reach, see `vault_set_aside`.
    fn unsynced(&self) -> PathBuf {
        self.data.join("unsynced")
    }

    fn info(&self, v: Vault) -> VaultInfo {
        let own = matches!(&v.source, Source::File { path } if path.starts_with(self.unsynced()));
        let (kind, place) = match &v.source {
            // Android only has an opaque address here.
            Source::File { .. } if cfg!(target_os = "android") => ("file", v.name.clone()),
            Source::File { path } => ("file", path.display().to_string()),
            Source::OneDrive { .. } => ("onedrive", "OneDrive".into()),
            Source::GDrive { .. } => ("gdrive", "Google Drive".into()),
        };
        VaultInfo { id: v.id, name: v.name, kind, place, own }
    }

    async fn set_refresh(&self, p: Provider, token: String) -> Res<()> {
        blocking(move || platform::store_token(key(p), &token)).await
    }

    async fn api(&self, p: Provider) -> Res<cloud::Api<'_>> {
        let mut access = self.access.lock().await;
        let token = match access.get(key(p)) {
            Some(a) if a.until > Instant::now() => a.token.clone(),
            _ => {
                let saved = blocking(move || platform::load_token(key(p))).await?.ok_or("auth")?;
                let (a, rotated) =
                    oauth::refresh(&self.http, &Endpoints::of(p), self.clients.get(p), &saved).await?;
                if let Some(t) = rotated {
                    self.set_refresh(p, t).await?;
                }
                let token = a.token.clone();
                access.insert(key(p), a);
                token
            }
        };
        Ok(cloud::Api { http: &self.http, base: cloud::default_base(p).into(), token, provider: p })
    }
}

fn read_opt(p: &Path) -> Res<Option<Vec<u8>>> {
    match std::fs::read(p) {
        Ok(d) => Ok(Some(d)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(text(e)),
    }
}

/// Decodes vault data from the interface.
fn vault_data(data: &str) -> Res<Vec<u8>> {
    let data = STANDARD.decode(data).map_err(text)?;
    if files::is_vault(&data) { Ok(data) } else { Err("damaged".into()) }
}

fn remove(p: &Path) {
    let _ = std::fs::remove_file(p);
}

// ---- Vaults

#[derive(Serialize)]
struct VaultInfo {
    id: String,
    name: String,
    kind: &'static str,
    place: String,
    /// The only copy is inside this app, so removing the vault deletes it.
    own: bool,
}

#[tauri::command]
fn vaults(app: State<App>) -> Vec<VaultInfo> {
    app.config.lock().unwrap().vaults.iter().cloned().map(|v| app.info(v)).collect()
}

fn add_file(app: &App, (name, path): (String, PathBuf)) -> Res<VaultInfo> {
    Ok(app.info(app.edit_config(|c| c.add(name, Source::File { path }))?))
}

#[tauri::command]
async fn vault_pick(handle: AppHandle, app: State<'_, App>) -> Res<Option<VaultInfo>> {
    blocking(move || platform::pick_vault(&handle)).await?.map(|f| add_file(&app, f)).transpose()
}

/// Asks where to put a new vault, then writes it. Never replaces a file.
#[tauri::command]
async fn vault_create(handle: AppHandle, app: State<'_, App>, data: String) -> Res<Option<VaultInfo>> {
    let data = vault_data(&data)?;
    blocking(move || platform::create_file(&handle, "passwords.kdbx", "kdbx", &data, true)).await?.map(|f| add_file(&app, f)).transpose()
}

/// Saves a copy where the user wants it. Returns false if they changed their mind.
#[tauri::command]
async fn vault_export(handle: AppHandle, name: String, data: String) -> Res<bool> {
    let data = vault_data(&data)?;
    Ok(blocking(move || platform::create_file(&handle, &name, "kdbx", &data, false)).await?.is_some())
}

/// Saves a new key file where the person chooses. The app keeps no copy of it.
#[tauri::command]
async fn key_file_save(handle: AppHandle, name: String, data: String) -> Res<bool> {
    let data = STANDARD.decode(data).map_err(text)?;
    if data.len() > KEY_FILE_MAX {
        return Err("file-too-large".into());
    }
    Ok(blocking(move || platform::create_file(&handle, &name, "keyx", &data, false)).await?.is_some())
}

const KEY_FILE_MAX: usize = 1024 * 1024;
/// Every attachment makes each save and sync of the vault bigger.
const ATTACHMENT_MAX: usize = 10 * 1024 * 1024;

/// Saves an attachment where the person chooses. Returns false if they changed their mind.
#[tauri::command]
async fn file_save(handle: AppHandle, name: String, data: String) -> Res<bool> {
    let data = STANDARD.decode(data).map_err(text)?;
    if data.len() > ATTACHMENT_MAX {
        return Err("file-too-large".into());
    }
    Ok(blocking(move || platform::create_file(&handle, &name, "", &data, false)).await?.is_some())
}

/// Removes the vault from the list. The vault file itself stays where it is, unless only this app can reach it.
#[tauri::command(async)]
fn vault_forget(app: State<App>, id: String) -> Res<()> {
    let v = app.vault(&id)?;
    if app.cache(&v, "stash").exists() {
        return Err("unsynced".into());
    }
    app.backup_cache(&v)?;
    #[cfg(target_os = "android")]
    platform::forget_finger(&v.id)?;
    app.edit_config(|c| c.vaults.retain(|x| x.id != id))?;
    remove(&app.cache(&v, "kdbx"));
    remove(&app.cache(&v, "rev"));
    if let Source::File { path } = &v.source {
        if path.starts_with(app.unsynced()) {
            remove(path);
        }
        // Android keeps only so many grants; a forgotten vault should not hold one.
        #[cfg(target_os = "android")]
        let _ = platform::release(path);
    }
    Ok(())
}

#[derive(Serialize)]
struct ReadResult {
    data: String,
    rev: String,
    /// Why this is only the cached copy.
    offline: Option<String>,
    /// Encrypted changes that never reached the vault.
    stash: Option<String>,
}

fn store_cache(app: &App, v: &Vault, data: &[u8], rev: &str) -> Res<()> {
    files::write_atomic(&app.cache(v, "kdbx"), data).map_err(text)?;
    files::write_atomic(&app.cache(v, "rev"), rev.as_bytes()).map_err(text)
}

#[tauri::command]
async fn vault_read(app: State<'_, App>, id: String) -> Res<ReadResult> {
    let v = app.vault(&id)?;
    let (data, rev, offline) = match v.source.cloud() {
        None => {
            let Source::File { path } = &v.source else { unreachable!() };
            let path = path.clone();
            let stash = read_opt(&app.cache(&v, "stash"))?;
            let data = blocking(move || {
                let data = platform::read(&path)?.ok_or("not-found")?;
                match stash {
                    // A write that was cut off, which only documents on Android allow. Finish it.
                    Some(s) if files::is_torn(&data, &s) => {
                        platform::write_if(&path, &s, &files::rev_of(&data))?;
                        Ok(s)
                    }
                    _ => Ok(data),
                }
            })
            .await?;
            if !files::is_vault(&data) {
                return Err("damaged".into());
            }
            let rev = files::rev_of(&data);
            (data, rev, None)
        }
        Some((p, item)) => {
            let got = match app.api(p).await {
                Ok(api) => api.download(item).await,
                Err(e) => Err(e),
            };
            let got = match got {
                Ok((data, _)) if !files::is_vault(&data) => Err("damaged".into()),
                other => other,
            };
            match got {
                Ok((data, rev)) => {
                    if read_opt(&app.cache(&v, "kdbx"))?.is_some_and(|old| old != data) {
                        app.backup_cache(&v)?;
                    }
                    store_cache(&app, &v, &data, &rev)?;
                    (data, rev, None)
                }
                // The cached copy still opens, whatever is wrong with the cloud.
                Err(e) => {
                    let data = read_opt(&app.cache(&v, "kdbx"))?.ok_or(e.clone())?;
                    let rev = read_opt(&app.cache(&v, "rev"))?.unwrap_or_default();
                    (data, String::from_utf8_lossy(&rev).into_owned(), Some(e))
                }
            }
        }
    };
    let first = app.config.lock().unwrap().vaults.first().is_some_and(|f| f.id == id);
    if !first {
        app.edit_config(|c| c.touch(&id))?;
    }
    let stash = read_opt(&app.cache(&v, "stash"))?.map(|d| STANDARD.encode(d));
    Ok(ReadResult { data: STANDARD.encode(data), rev, offline, stash })
}

/// Current revision only, for cheap change checks.
#[tauri::command]
async fn vault_rev(app: State<'_, App>, id: String) -> Res<String> {
    let v = app.vault(&id)?;
    match (&v.source, v.source.cloud()) {
        (_, Some((p, item))) => Ok(app.api(p).await?.stat(item).await?.1),
        (Source::File { path }, _) => {
            let path = path.clone();
            Ok(files::rev_of(&blocking(move || platform::read(&path)).await?.ok_or("not-found")?))
        }
        _ => unreachable!(),
    }
}

/// Saves the vault if it is still at `rev`, after backing up what it replaces.
#[tauri::command]
async fn vault_write(app: State<'_, App>, id: String, data: String, rev: String) -> Res<String> {
    let v = app.vault(&id)?;
    let data = vault_data(&data)?;
    let new_rev = match v.source.cloud() {
        None => {
            let Source::File { path } = &v.source else { unreachable!() };
            let (path, backups) = (path.clone(), app.backups(&v));
            blocking(move || {
                if let Some(old) = platform::read(&path)? {
                    if files::rev_of(&old) != rev {
                        return Err("conflict".into());
                    }
                    files::backup(&backups, &old).map_err(text)?;
                }
                platform::write_if(&path, &data, &rev)?;
                Ok(files::rev_of(&data))
            })
            .await?
        }
        Some((p, item)) => {
            app.backup_cache(&v)?;
            let new_rev = app.api(p).await?.upload(item, data.clone(), &rev).await?;
            store_cache(&app, &v, &data, &new_rev)?;
            new_rev
        }
    };
    remove(&app.cache(&v, "stash"));
    Ok(new_rev)
}

#[tauri::command(async)]
fn vault_stash(app: State<App>, id: String, data: String) -> Res<()> {
    let v = app.vault(&id)?;
    let data = vault_data(&data)?;
    files::write_atomic(&app.cache(&v, "stash"), &data).map_err(text)
}

/// Turns changes that can no longer reach their vault into a vault of their own, so that nothing is lost. Without such
/// changes, takes the newest backup.
#[tauri::command(async)]
fn vault_set_aside(app: State<App>, id: String) -> Res<VaultInfo> {
    let v = app.vault(&id)?;
    let (data, label) = match read_opt(&app.cache(&v, "stash"))? {
        Some(d) => (d, "unsynced"),
        None => (files::newest_backup(&app.backups(&v)).ok_or("no-backup")?, "backup"),
    };
    let dir = app.unsynced();
    std::fs::create_dir_all(&dir).map_err(text)?;
    let path = dir.join(format!("{}.kdbx", random_hex(8)));
    files::write_atomic(&path, &data).map_err(text)?;
    let copy = app.edit_config(|c| c.add(format!("{} ({label})", v.name), Source::File { path }))?;
    remove(&app.cache(&v, "stash"));
    Ok(app.info(copy))
}

#[derive(Serialize)]
struct KeyFile {
    name: String,
    data: String,
}

#[tauri::command]
async fn key_file_pick(handle: AppHandle) -> Res<Option<KeyFile>> {
    let picked = blocking(move || platform::pick_file(&handle, KEY_FILE_MAX)).await?;
    Ok(picked.map(|(name, data)| KeyFile { name, data: STANDARD.encode(data) }))
}

/// Picks a file to attach to a login.
#[tauri::command]
async fn file_pick(handle: AppHandle) -> Res<Option<KeyFile>> {
    let picked = blocking(move || platform::pick_file(&handle, ATTACHMENT_MAX)).await?;
    Ok(picked.map(|(name, data)| KeyFile { name, data: STANDARD.encode(data) }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn argon2(
    password: String,
    salt: String,
    memory: u32,
    iterations: u32,
    length: usize,
    parallelism: u32,
    kind: u32,
    version: u32,
) -> Res<String> {
    blocking(move || {
        let (p, s) = (STANDARD.decode(password).map_err(text)?, STANDARD.decode(salt).map_err(text)?);
        kdf::hash(&p, &s, memory, iterations, length, parallelism, kind, version).map(|h| STANDARD.encode(h))
    })
    .await
}

// ---- Cloud accounts

#[derive(Serialize)]
struct CloudStatus {
    provider: Provider,
    configured: bool,
    connected: bool,
}

#[tauri::command]
async fn cloud_status(app: State<'_, App>) -> Res<Vec<CloudStatus>> {
    let mut out = vec![];
    for p in [Provider::OneDrive, Provider::GDrive] {
        let connected = blocking(move || Ok(matches!(platform::load_token(key(p)), Ok(Some(_))))).await?;
        out.push(CloudStatus { provider: p, configured: !app.clients.get(p).id.is_empty(), connected });
    }
    Ok(out)
}

/// Signs in. For Google Drive, also adds the vaults chosen in its picker.
#[tauri::command]
async fn cloud_connect(app: State<'_, App>, provider: Provider) -> Res<Vec<VaultInfo>> {
    // One at a time: a new one replaces one that was left behind.
    app.cancel.notify_waiters();
    let endpoints = Endpoints::of(provider);
    let client = app.clients.get(provider);
    let signed_in = oauth::sign_in(&app.http, provider, &endpoints, client, platform::open_sign_in, platform::come_back);
    let s = match select(pin!(signed_in), pin!(app.cancel.notified())).await {
        Either::Left((s, _)) => s?,
        Either::Right(_) => return Err("sign-in-cancelled".into()),
    };
    app.set_refresh(provider, s.refresh).await?;
    app.access.lock().await.insert(key(provider), s.access);
    let mut added = vec![];
    if provider == Provider::GDrive {
        let api = app.api(provider).await?;
        for id in s.picked {
            let (name, _) = api.stat(&id).await?;
            if name.to_lowercase().ends_with(".kdbx") {
                added.push(app.info(app.edit_config(|c| c.add(name, Source::GDrive { item: id }))?));
            }
        }
    }
    Ok(added)
}

#[tauri::command(async)]
fn cloud_cancel(app: State<App>) {
    app.cancel.notify_waiters();
    platform::sign_in_over();
}

#[tauri::command]
async fn cloud_disconnect(app: State<'_, App>, provider: Provider) -> Res<()> {
    // Held until the end, so that a running refresh cannot store a token again.
    let mut access = app.access.lock().await;
    access.remove(key(provider));
    blocking(move || platform::forget_token(key(provider))).await
}

#[tauri::command]
async fn onedrive_list(app: State<'_, App>, folder: Option<String>) -> Res<Vec<cloud::Item>> {
    app.api(Provider::OneDrive).await?.list(folder.as_deref()).await
}

#[tauri::command]
async fn onedrive_add(app: State<'_, App>, item: String) -> Res<VaultInfo> {
    let (name, _) = app.api(Provider::OneDrive).await?.stat(&item).await?;
    if !name.to_lowercase().ends_with(".kdbx") {
        return Err("damaged".into());
    }
    Ok(app.info(app.edit_config(|c| c.add(name, Source::OneDrive { item }))?))
}

// ---- Clipboard

fn clear_clipboard(app: &App) {
    let Some(ours) = app.copied.lock().unwrap().take() else { return };
    app.clipboard.clear(&ours);
}

#[derive(Serialize)]
struct Picture {
    width: usize,
    height: usize,
    /// RGBA pixels, base64.
    data: String,
}

/// The picture in the clipboard, for a pasted QR code: the Linux web view does not hand pictures to the page.
#[tauri::command(async)]
fn clipboard_image(app: State<App>) -> Res<Option<Picture>> {
    Ok(app.clipboard.image(1600)?.map(|(width, height, data)| Picture { width, height, data: STANDARD.encode(data) }))
}

/// Copies text. With `secret`, hides it from clipboard history and clears it after the set time.
#[tauri::command(async)]
fn copy(handle: AppHandle, app: State<App>, value: String, secret: bool) -> Res<u32> {
    let seconds = if secret { app.config.lock().unwrap().settings.clipboard_seconds } else { 0 };
    app.clipboard.copy(&value, secret, seconds)?;
    let n = app.copy_count.fetch_add(1, Ordering::SeqCst) + 1;
    if seconds == 0 {
        *app.copied.lock().unwrap() = None;
        return Ok(0);
    }
    *app.copied.lock().unwrap() = Some(files::rev_of(value.as_bytes()));
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(seconds.into())).await;
        let app = handle.state::<App>();
        if app.copy_count.load(Ordering::SeqCst) == n {
            clear_clipboard(&app);
        }
    });
    Ok(seconds)
}

// ---- Settings and system

#[tauri::command]
fn settings(app: State<App>) -> Settings {
    app.config.lock().unwrap().settings.clone()
}

#[tauri::command(async)]
fn settings_save(app: State<App>, value: Settings) -> Res<()> {
    app.edit_config(|c| c.settings = value)
}

#[tauri::command(async)]
fn open_url(address: String) -> Res<()> {
    let u = url::Url::parse(&address).map_err(text)?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("bad-address".into());
    }
    platform::open_url(u.as_str())
}

/// While a save runs, closing the window waits for it. If changes could not be kept anywhere (`lost`), the window
/// stays open to say so, and closes only when asked again.
#[tauri::command]
fn busy(handle: AppHandle, app: State<App>, value: bool, lost: bool) {
    app.busy.store(value, Ordering::SeqCst);
    if lost {
        app.closing.store(false, Ordering::SeqCst);
    }
    if !value && app.closing.load(Ordering::SeqCst) {
        handle.exit(0);
    }
}

#[cfg_attr(target_os = "android", tauri::mobile_entry_point)]
pub fn run() {
    // The interface never leaves the app: a page elsewhere could carry secrets in its address.
    let stay = tauri::plugin::Builder::<tauri::Wry>::new("stay")
        .on_navigation(|_, url| platform::is_interface(url) || tauri::is_dev())
        .build();
    platform::prepare(tauri::Builder::default().plugin(stay))
        .setup(|app| {
            let (conf, data) = (app.path().app_config_dir()?, app.path().app_local_data_dir()?);
            std::fs::create_dir_all(&conf)?;
            std::fs::create_dir_all(data.join("cache"))?;
            for dir in [&conf, &data] {
                std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
            }
            let config_path = conf.join("config.json");
            app.manage(App {
                config: Mutex::new(Config::load(&config_path)?),
                clients: Clients::load(&conf.join("oauth.json")),
                config_path,
                data,
                http: platform::http()
                    .user_agent("keeweb-nobi")
                    .https_only(true)
                    .connect_timeout(Duration::from_secs(10))
                    .timeout(Duration::from_secs(60))
                    .build()?,
                access: Default::default(),
                clipboard: Default::default(),
                copied: Mutex::new(None),
                copy_count: AtomicU64::new(0),
                busy: AtomicBool::new(false),
                closing: AtomicBool::new(false),
                cancel: Default::default(),
            });
            platform::watch(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.state::<App>();
                if app.busy.load(Ordering::SeqCst) {
                    app.closing.store(true, Ordering::SeqCst);
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            vaults, vault_pick, vault_create, vault_export, vault_forget, vault_read, vault_rev, vault_write, vault_stash,
            vault_set_aside, key_file_pick, key_file_save, file_pick, file_save, argon2, cloud_status, cloud_connect, cloud_cancel, cloud_disconnect, onedrive_list, onedrive_add,
            copy, clipboard_image, settings, settings_save, open_url, busy,
            #[cfg(target_os = "android")] platform::insets,
            #[cfg(target_os = "android")] platform::bars,
            #[cfg(target_os = "android")] platform::leave,
            #[cfg(target_os = "android")] platform::finger,
            #[cfg(target_os = "android")] platform::finger_save,
            #[cfg(target_os = "android")] platform::finger_load,
            #[cfg(target_os = "android")] platform::finger_forget
        ])
        .build(tauri::generate_context!())
        .expect("failed to start KeeWeb Nobi")
        .run(|handle, event| {
            // On Android this runs on the thread that the clipboard answers on, and would wait for itself.
            if matches!(event, tauri::RunEvent::Exit) && !cfg!(target_os = "android") {
                clear_clipboard(&handle.state::<App>());
            }
        });
}
