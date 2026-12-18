//! Settings and the list of known vaults. Holds no secrets.
use crate::files;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    OneDrive,
    GDrive,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", tag = "kind")]
pub enum Source {
    File { path: PathBuf },
    OneDrive { item: String },
    GDrive { item: String },
}

impl Source {
    pub fn cloud(&self) -> Option<(Provider, &str)> {
        match self {
            Source::File { .. } => None,
            Source::OneDrive { item } => Some((Provider::OneDrive, item)),
            Source::GDrive { item } => Some((Provider::GDrive, item)),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Vault {
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub source: Source,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub language: String,
    pub theme: String,
    pub lock_minutes: u32,
    pub clipboard_seconds: u32,
    pub lock_with_screen: bool,
    /// "name", "modified" or "created".
    pub sort: String,
    /// Logins pinned to the top on this device. KeePass has no field for this.
    pub pinned: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            language: "en".into(),
            theme: "system".into(),
            lock_minutes: 5,
            clipboard_seconds: 30,
            lock_with_screen: true,
            sort: "name".into(),
            pinned: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// Most recently used first.
    pub vaults: Vec<Vault>,
    pub settings: Settings,
}

impl Config {
    /// Fails rather than starting empty when the file exists but cannot be read: the next save would replace it.
    pub fn load(path: &Path) -> std::io::Result<Config> {
        let text = match std::fs::read(path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Config::default()),
            Err(e) => return Err(e),
        };
        Ok(serde_json::from_slice(&text).unwrap_or_else(|_| {
            // Keep an unreadable file for inspection instead of overwriting it.
            let _ = std::fs::rename(path, path.with_extension("broken.json"));
            Config::default()
        }))
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let text = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        files::write_atomic(path, &text).map_err(|e| e.to_string())
    }

    pub fn find(&self, id: &str) -> Result<Vault, String> {
        self.vaults.iter().find(|v| v.id == id).cloned().ok_or_else(|| "unknown-vault".into())
    }

    /// Adds a vault, or returns the one already pointing at the same place.
    pub fn add(&mut self, name: String, source: Source) -> Vault {
        if let Some(i) = self.vaults.iter().position(|v| v.source == source) {
            let v = self.vaults.remove(i);
            self.vaults.insert(0, v.clone());
            return v;
        }
        let v = Vault { id: crate::random_hex(16), name, source };
        self.vaults.insert(0, v.clone());
        v
    }

    pub fn touch(&mut self, id: &str) {
        if let Some(i) = self.vaults.iter().position(|v| v.id == id) {
            let v = self.vaults.remove(i);
            self.vaults.insert(0, v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_dedupe() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("config.json");
        let mut c = Config::default();
        let a = c.add("a".into(), Source::File { path: "/x/a.kdbx".into() });
        c.add("b".into(), Source::OneDrive { item: "1!2".into() });
        assert_eq!(c.add("a".into(), Source::File { path: "/x/a.kdbx".into() }).id, a.id);
        c.save(&p).unwrap();
        let r = Config::load(&p).unwrap();
        assert_eq!(r.vaults.len(), 2);
        assert_eq!(r.vaults[0].id, a.id);
        assert_eq!(r.settings.language, "en");
    }

    #[test]
    fn broken_file_is_kept() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("config.json");
        std::fs::write(&p, "{oops").unwrap();
        assert!(Config::load(&p).unwrap().vaults.is_empty());
        assert!(Config::load(d.path()).is_err(), "an unreadable file must not count as an empty list");
        assert!(d.path().join("config.broken.json").exists());
    }
}
