use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub fn valid_filename(filename: &str) -> bool {
    filename.len() <= 160
        && filename.starts_with("pedidos-gerenciais-")
        && filename.ends_with(".zip")
        && filename
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub fn save_atomically(directory: &Path, filename: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let target = directory.join(filename);
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temporary = directory.join(format!(
        ".{filename}.{}.{}.part",
        std::process::id(),
        sequence
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::hard_link(&temporary, &target)?;
        fs::remove_file(&temporary)?;
        Ok(target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::{save_atomically, valid_filename};
    use std::io::ErrorKind;

    #[test]
    fn managerial_export_filename_stays_inside_downloads() {
        assert!(valid_filename(
            "pedidos-gerenciais-2026-12-07-a-2026-12-14.zip"
        ));
        assert!(!valid_filename("../pedidos.zip"));
        assert!(!valid_filename("pedidos-gerenciais.exe"));
        assert!(!valid_filename(&format!(
            "pedidos-gerenciais-{}.zip",
            "x".repeat(180)
        )));
    }

    #[test]
    fn managerial_export_never_overwrites_and_leaves_no_partial_file() {
        let directory =
            std::env::temp_dir().join(format!("algod-managerial-export-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        let filename = "pedidos-gerenciais-2026-12-07-a-2026-12-14-ML-123.zip";
        let path = save_atomically(&directory, filename, b"primeiro").unwrap();
        let error = save_atomically(&directory, filename, b"segundo").unwrap_err();
        assert_eq!(error.kind(), ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(path).unwrap(), b"primeiro");
        assert!(std::fs::read_dir(&directory).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".part")
        }));
        std::fs::remove_dir_all(directory).unwrap();
    }
}
