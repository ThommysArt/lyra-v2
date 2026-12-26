use anyhow::{bail, Result};
#[cfg(not(windows))]
use std::fs;
use std::{
    fs::OpenOptions,
    io::Write,
    path::{Path, PathBuf},
};
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    let temp = path.with_extension("new");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut f = options.open(&temp)?;
    f.write_all(data)?;
    f.sync_all()?;
    drop(f);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let from: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe {
            MoveFileExW(
                from.as_ptr(),
                to.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    fs::rename(&temp, path)?;
    #[cfg(unix)]
    fs::File::open(path.parent().unwrap())?.sync_all()?;
    Ok(())
}
pub fn safe_name(name: &str) -> Result<String> {
    if name.is_empty()
        || name.len() > 220
        || name == "."
        || name == ".."
        || name
            .chars()
            .any(|c| c == '/' || c == '\\' || c == ':' || c.is_control())
        || name.ends_with('.')
        || name.ends_with(' ')
    {
        bail!("Unsafe filename");
    }
    let base = name.split('.').next().unwrap_or("").to_uppercase();
    if [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ]
    .contains(&base.as_str())
    {
        bail!("Reserved filename");
    }
    Ok(name.to_string())
}
pub fn destination(root: &Path, name: &str, id: &str) -> Result<PathBuf> {
    let name = safe_name(name)?;
    let p = root.join(&name);
    if !p.exists() {
        return Ok(p);
    }
    Ok(root.join(format!("{}-{}", &id[..8], name)))
}
// A small durable record per active download avoids rewriting all historical
// transfers under the engine lock for every chunk. It never grants access or
// overrides terminal states in the main journal.
pub(crate) fn restore_prefix(
    root: &Path,
    downloads: &Path,
    t: &mut crate::model::Transfer,
) -> Result<()> {
    uuid::Uuid::parse_str(&t.id)?;
    let checkpoint = root.join(format!("prefix-{}.json", t.id));
    if let Ok(data) = std::fs::read(checkpoint) {
        if let Ok((hash, n)) = serde_json::from_slice::<(String, u64)>(&data) {
            if hash == t.hash && n >= t.offset && n <= t.size {
                t.offset = n;
                t.state = "receiving".into();
            }
        }
    }
    let partial = downloads.join(format!(".lyra-{}.part", t.id));
    if t.destination.is_none() && std::fs::metadata(partial).map_or(0, |m| m.len()) < t.offset {
        // Never skip missing bytes after a truncated staging file.
        t.offset = 0;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_traversal_and_windows_specials() {
        for n in ["../x", "/x", "a\\b", "a:b", "CON", "NUL.txt", "x.", ".."] {
            assert!(safe_name(n).is_err(), "{n}");
        }
        assert!(safe_name("photo été.png").is_ok());
    }
}
