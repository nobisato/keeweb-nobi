//! Safe file writes, revisions and backups.
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const KEEP_BACKUPS: usize = 10;
/// Beyond the newest ones, the first backup of each of this many days is kept.
pub const KEEP_DAYS: usize = 7;

/// Only KeePass files are read from or written to a vault's place.
pub fn is_vault(data: &[u8]) -> bool {
    data.starts_with(&[0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5])
}

/// Whether `data` is only the beginning of `whole`.
pub fn is_torn(data: &[u8], whole: &[u8]) -> bool {
    data.len() < whole.len() && whole.starts_with(data)
}

pub fn rev_of(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

/// The code to report when a file is in the way.
pub fn exists_as(code: &'static str) -> impl Fn(io::Error) -> String {
    move |e| if e.kind() == io::ErrorKind::AlreadyExists { code.into() } else { e.to_string() }
}

/// Replaces `path` in one step: a crash leaves either the old file or the new one.
pub fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    replace(path, data, |_| Ok(()))
}

/// Like `write_atomic`, but fails with `AlreadyExists` if the file is no longer at `rev`.
pub fn write_if(path: &Path, data: &[u8], rev: &str) -> io::Result<()> {
    replace(path, data, |target| match fs::read(target) {
        Ok(now) if rev_of(&now) != rev => Err(io::ErrorKind::AlreadyExists.into()),
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    })
}

/// Writes a file that must not exist yet.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut tmp = tempfile::Builder::new().prefix(".nobi-").tempfile_in(dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path).map(|_| ()).map_err(|e| e.error)
}

/// `check` runs on the target right before it is replaced.
fn replace(path: &Path, data: &[u8], check: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    // Follow symlinks, so that a linked vault stays linked.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let dir = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut tmp = tempfile::Builder::new().prefix(".nobi-").tempfile_in(dir)?;
    tmp.write_all(data)?;
    // A new file keeps tempfile's 0600; an existing one keeps its own mode.
    if let Ok(meta) = fs::metadata(&target) {
        tmp.as_file().set_permissions(meta.permissions())?;
    }
    tmp.as_file().sync_all()?;
    check(&target)?;
    tmp.persist(&target).map_err(|e| e.error)?;
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Stores `data` in `dir` and removes old copies, so that many quick saves cannot push out every older version.
pub fn backup(dir: &Path, data: &[u8]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let rev = rev_of(data);
    let mut old = backups(dir)?;
    if let Some(last) = old.last() {
        if fs::read(last).map(|d| rev_of(&d) == rev).unwrap_or(false) {
            return Ok(());
        }
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let path = dir.join(format!("{now:015}-{}.kdbx", &rev[..8]));
    write_atomic(&path, data)?;
    old.push(path);
    for p in surplus(&old) {
        fs::remove_file(p)?;
    }
    Ok(())
}

/// The backups to remove from a list sorted from old to new.
fn surplus(old: &[PathBuf]) -> Vec<&PathBuf> {
    let day = |p: &PathBuf| {
        let name = p.file_name().unwrap_or_default().to_string_lossy();
        name.split('-').next().and_then(|t| t.parse::<u64>().ok()).unwrap_or(0) / 86_400_000
    };
    let mut first: Vec<&PathBuf> = old.iter().collect();
    first.dedup_by_key(|p| day(p));
    let first = &first[first.len().saturating_sub(KEEP_DAYS)..];
    old[..old.len().saturating_sub(KEEP_BACKUPS)].iter().filter(|p| !first.contains(p)).collect()
}

pub fn newest_backup(dir: &Path) -> Option<Vec<u8>> {
    fs::read(backups(dir).ok()?.last()?).ok()
}

fn backups(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut v: Vec<_> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "kdbx"))
        .collect();
    v.sort();
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn replaces_content_and_keeps_mode() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.kdbx");
        fs::write(&p, b"old").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o640)).unwrap();
        write_atomic(&p, b"new").unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o640);
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1, "no temp file left");
    }

    #[test]
    fn new_file_is_private() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.kdbx");
        write_atomic(&p, b"x").unwrap();
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn symlink_survives() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("real.kdbx");
        let link = d.path().join("link.kdbx");
        fs::write(&real, b"old").unwrap();
        symlink(&real, &link).unwrap();
        write_atomic(&link, b"new").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"new");
    }

    #[test]
    fn write_if_leaves_a_changed_file_alone() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("v.kdbx");
        write_new(&p, b"theirs").unwrap();
        assert_eq!(write_new(&p, b"x").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(write_if(&p, b"ours", &rev_of(b"old")).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&p).unwrap(), b"theirs");
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        write_if(&p, b"ours", &rev_of(b"theirs")).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"ours");
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1, "no temporary files are left");
    }

    #[test]
    fn only_a_cut_off_write_counts_as_torn() {
        assert!(is_torn(b"", b"vault") && is_torn(b"vau", b"vault"));
        assert!(!is_torn(b"vault", b"vault") && !is_torn(b"other", b"vault 2") && !is_torn(b"vault 2", b"vault"));
    }

    #[test]
    fn many_saves_do_not_push_out_older_days() {
        const DAY: u64 = 86_400_000;
        let name = |t: u64| PathBuf::from(format!("{t:015}-aaaaaaaa.kdbx"));
        // Nine days with 3 backups each, then 20 today.
        let mut old: Vec<_> = (100..109).flat_map(|d| (0..3).map(move |i| name(d * DAY + i))).collect();
        old.extend((0..20).map(|i| name(109 * DAY + i)));
        let gone = surplus(&old);
        let left: Vec<_> = old.iter().filter(|p| !gone.contains(p)).cloned().collect();
        let mut want: Vec<_> = (103..110).map(|d| name(d * DAY)).collect();
        want.extend((10..20).map(|i| name(109 * DAY + i)));
        assert_eq!(left, want);
    }

    #[test]
    fn keeps_only_newest_backups() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..15u8 {
            backup(d.path(), &[i]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        let left = backups(d.path()).unwrap();
        assert_eq!(left.len(), KEEP_BACKUPS + 1, "the newest, and the first of the day");
        assert_eq!(fs::read(left.last().unwrap()).unwrap(), [14]);
        assert_eq!(newest_backup(d.path()), Some(vec![14]));
        assert_eq!(newest_backup(&d.path().join("none")), None);
        assert_eq!(fs::read(&left[0]).unwrap(), [0]);
        assert_eq!(fs::read(&left[1]).unwrap(), [5]);
        backup(d.path(), &[14]).unwrap();
        assert_eq!(backups(d.path()).unwrap(), left, "same content is not copied twice");
    }
}
