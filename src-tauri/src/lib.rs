mod cloud;
mod config;
mod files;
mod kdf;
mod oauth;

use base64::{engine::general_purpose::STANDARD, Engine};
use config::{Config, Provider, Settings, Source, Vault};
use oauth::{Access, Clients, Endpoints};
use serde::Serialize;
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

type Res<T> = Result<T, String>;

struct App {
    config_path: PathBuf,
    data: PathBuf,
    config: Mutex<Config>,
    clients: Clients,
    http: reqwest::Client,
    access: tokio::sync::Mutex<HashMap<&'static str, Access>>,
    clipboard: Mutex<Option<arboard::Clipboard>>,
    /// Revision of the secret we last copied, so that we only clear our own text.
    copied: Mutex<Option<String>>,
    copy_count: AtomicU64,
    busy: AtomicBool,
    closing: AtomicBool,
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

    async fn set_refresh(&self, p: Provider, token: String) -> Res<()> {
        blocking(move || oauth::store_refresh(p, &token)).await
    }

    async fn api(&self, p: Provider) -> Res<cloud::Api<'_>> {
        let mut access = self.access.lock().await;
        let token = match access.get(key(p)) {
            Some(a) if a.until > Instant::now() => a.token.clone(),
            _ => {
                let saved = blocking(move || oauth::load_refresh(p)).await?.ok_or("auth")?;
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
}

impl From<Vault> for VaultInfo {
    fn from(v: Vault) -> Self {
        let (kind, place) = match &v.source {
            Source::File { path } => ("file", path.display().to_string()),
            Source::OneDrive { .. } => ("onedrive", "OneDrive".into()),
            Source::GDrive { .. } => ("gdrive", "Google Drive".into()),
        };
        VaultInfo { id: v.id, name: v.name, kind, place }
    }
}

#[tauri::command]
fn vaults(app: State<App>) -> Vec<VaultInfo> {
    app.config.lock().unwrap().vaults.iter().cloned().map(Into::into).collect()
}

fn add_file(app: &App, path: PathBuf) -> Res<VaultInfo> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(app.edit_config(|c| c.add(name, Source::File { path }))?.into())
}

#[tauri::command]
async fn vault_pick(handle: AppHandle, app: State<'_, App>) -> Res<Option<VaultInfo>> {
    let picked = blocking(move || {
        Ok(handle.dialog().file().add_filter("KeePass", &["kdbx"]).blocking_pick_file())
    })
    .await?;
    picked.map(|p| add_file(&app, p.into_path().map_err(text)?)).transpose()
}

fn exists_as(code: &'static str) -> impl Fn(std::io::Error) -> String {
    move |e| if e.kind() == std::io::ErrorKind::AlreadyExists { code.into() } else { text(e) }
}

/// Asks where to put a new vault, then writes it. Never replaces a file.
#[tauri::command]
async fn vault_create(handle: AppHandle, app: State<'_, App>, data: String) -> Res<Option<VaultInfo>> {
    let data = vault_data(&data)?;
    let picked = blocking(move || {
        Ok(handle.dialog().file().add_filter("KeePass", &["kdbx"]).set_file_name("passwords.kdbx").blocking_save_file())
    })
    .await?;
    let Some(p) = picked else { return Ok(None) };
    let mut path = p.into_path().map_err(text)?;
    if path.extension().is_none_or(|e| e != "kdbx") {
        path.as_mut_os_string().push(".kdbx");
    }
    files::write_new(&path, &data).map_err(exists_as("exists"))?;
    add_file(&app, path).map(Some)
}

/// Removes the vault from the list. The vault file itself stays where it is.
#[tauri::command(async)]
fn vault_forget(app: State<App>, id: String) -> Res<()> {
    let v = app.vault(&id)?;
    if app.cache(&v, "stash").exists() {
        return Err("unsynced".into());
    }
    app.backup_cache(&v)?;
    app.edit_config(|c| c.vaults.retain(|x| x.id != id))?;
    remove(&app.cache(&v, "kdbx"));
    remove(&app.cache(&v, "rev"));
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
            let data = read_opt(path)?.ok_or("not-found")?;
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
                // The cached copy still opens when there is no connection, or no usable file in the cloud any more.
                Err(e) if ["offline", "auth", "not-found", "denied", "damaged"].contains(&e.as_str()) => {
                    let data = read_opt(&app.cache(&v, "kdbx"))?.ok_or(e.clone())?;
                    let rev = read_opt(&app.cache(&v, "rev"))?.unwrap_or_default();
                    (data, String::from_utf8_lossy(&rev).into_owned(), Some(e))
                }
                Err(e) => return Err(e),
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
        (Source::File { path }, _) => Ok(files::rev_of(&read_opt(path)?.ok_or("not-found")?)),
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
            if let Some(old) = read_opt(path)? {
                if files::rev_of(&old) != rev {
                    return Err("conflict".into());
                }
                files::backup(&app.backups(&v), &old).map_err(text)?;
            }
            files::write_if(path, &data, &rev).map_err(exists_as("conflict"))?;
            files::rev_of(&data)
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

/// Turns changes that can no longer be merged into a vault of their own, so that nothing is lost.
#[tauri::command(async)]
fn vault_set_aside(app: State<App>, id: String) -> Res<()> {
    let v = app.vault(&id)?;
    let data = read_opt(&app.cache(&v, "stash"))?.ok_or("not-found")?;
    let dir = app.data.join("unsynced");
    std::fs::create_dir_all(&dir).map_err(text)?;
    let path = dir.join(format!("{}.kdbx", random_hex(8)));
    files::write_atomic(&path, &data).map_err(text)?;
    app.edit_config(|c| c.add(format!("{} (unsynced)", v.name), Source::File { path }))?;
    remove(&app.cache(&v, "stash"));
    Ok(())
}

#[derive(Serialize)]
struct KeyFile {
    name: String,
    data: String,
}

#[tauri::command]
async fn key_file_pick(handle: AppHandle) -> Res<Option<KeyFile>> {
    blocking(move || {
        let Some(p) = handle.dialog().file().blocking_pick_file() else { return Ok(None) };
        let path = p.into_path().map_err(text)?;
        if std::fs::metadata(&path).map_err(text)?.len() > 1024 * 1024 {
            return Err("key-file-too-large".into());
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok(Some(KeyFile { name, data: STANDARD.encode(std::fs::read(&path).map_err(text)?) }))
    })
    .await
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
        let connected = blocking(move || Ok(matches!(oauth::load_refresh(p), Ok(Some(_))))).await?;
        out.push(CloudStatus { provider: p, configured: !app.clients.get(p).id.is_empty(), connected });
    }
    Ok(out)
}

/// Signs in. For Google Drive, also adds the vaults chosen in its picker.
#[tauri::command]
async fn cloud_connect(app: State<'_, App>, provider: Provider) -> Res<Vec<VaultInfo>> {
    let open = |u: &str| tauri_plugin_opener::open_url(u, None::<&str>).map_err(text);
    let s = oauth::sign_in(&app.http, provider, &Endpoints::of(provider), app.clients.get(provider), open).await?;
    app.set_refresh(provider, s.refresh).await?;
    app.access.lock().await.insert(key(provider), s.access);
    let mut added = vec![];
    if provider == Provider::GDrive {
        let api = app.api(provider).await?;
        for id in s.picked {
            let (name, _) = api.stat(&id).await?;
            if name.to_lowercase().ends_with(".kdbx") {
                added.push(app.edit_config(|c| c.add(name, Source::GDrive { item: id }))?.into());
            }
        }
    }
    Ok(added)
}

#[tauri::command]
async fn cloud_disconnect(app: State<'_, App>, provider: Provider) -> Res<()> {
    // Held until the end, so that a running refresh cannot store a token again.
    let mut access = app.access.lock().await;
    access.remove(key(provider));
    blocking(move || oauth::forget_refresh(provider)).await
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
    Ok(app.edit_config(|c| c.add(name, Source::OneDrive { item }))?.into())
}

// ---- Clipboard

fn clear_clipboard(app: &App) {
    let Some(ours) = app.copied.lock().unwrap().take() else { return };
    if let Some(c) = app.clipboard.lock().unwrap().as_mut() {
        if c.get_text().is_ok_and(|t| files::rev_of(t.as_bytes()) == ours) {
            let _ = c.clear();
        }
    }
}

/// Copies text. With `secret`, hides it from clipboard history and clears it after the set time.
#[tauri::command]
fn copy(handle: AppHandle, app: State<App>, value: String, secret: bool) -> Res<u32> {
    use arboard::SetExtLinux;
    {
        let mut slot = app.clipboard.lock().unwrap();
        if slot.is_none() {
            *slot = Some(arboard::Clipboard::new().map_err(text)?);
        }
        let set = slot.as_mut().unwrap().set();
        let set = if secret { set.exclude_from_history() } else { set };
        set.text(value.clone()).map_err(text)?;
    }
    let n = app.copy_count.fetch_add(1, Ordering::SeqCst) + 1;
    let seconds = app.config.lock().unwrap().settings.clipboard_seconds;
    if !secret || seconds == 0 {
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

#[tauri::command]
fn open_url(address: String) -> Res<()> {
    let u = url::Url::parse(&address).map_err(text)?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("bad-address".into());
    }
    tauri_plugin_opener::open_url(u.as_str(), None::<&str>).map_err(text)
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

pub fn run() {
    no_core_dumps();
    // The interface never leaves the app: a page elsewhere could carry secrets in its address.
    let stay = tauri::plugin::Builder::<tauri::Wry>::new("stay")
        .on_navigation(|_, url| url.scheme() == "tauri" || tauri::is_dev())
        .build();
    tauri::Builder::default()
        .plugin(stay)
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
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
                http: reqwest::Client::builder()
                    .user_agent("keeweb-nobi")
                    .https_only(true)
                    .connect_timeout(Duration::from_secs(10))
                    .timeout(Duration::from_secs(60))
                    .build()?,
                access: Default::default(),
                clipboard: Mutex::new(None),
                copied: Mutex::new(None),
                copy_count: AtomicU64::new(0),
                busy: AtomicBool::new(false),
                closing: AtomicBool::new(false),
            });
            tauri::async_runtime::spawn(watch_screen(app.handle().clone()));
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
            vaults, vault_pick, vault_create, vault_forget, vault_read, vault_rev, vault_write, vault_stash,
            vault_set_aside, key_file_pick, argon2, cloud_status, cloud_connect, cloud_disconnect, onedrive_list, onedrive_add,
            copy, settings, settings_save, open_url, busy
        ])
        .build(tauri::generate_context!())
        .expect("failed to start KeeWeb Nobi")
        .run(|handle, event| {
            if let tauri::RunEvent::Exit = event {
                clear_clipboard(&handle.state::<App>());
            }
        });
}
