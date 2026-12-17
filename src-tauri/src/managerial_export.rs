use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub fn decode_archive(encoded: &str) -> Result<Vec<u8>, base64::DecodeError> {
    STANDARD.decode(encoded)
}

pub fn valid_filename(filename: &str) -> bool {
    filename.len() <= 160
        && filename.starts_with("pedidos-gerenciais-")
        && filename.ends_with(".zip")
        && filename
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub fn save_atomically(directory: &Path, filename: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    save_atomically_with_link(directory, filename, bytes, |from, to| {
        fs::hard_link(from, to)
    })
}

fn save_atomically_with_link<F>(
    directory: &Path,
    filename: &str,
    bytes: &[u8],
    link: F,
) -> io::Result<PathBuf>
where
    F: FnOnce(&Path, &Path) -> io::Result<()>,
{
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
        if let Err(link_error) = link(&temporary, &target) {
            if link_error.kind() == io::ErrorKind::AlreadyExists {
                return Err(link_error);
            }
            let mut destination_created = false;
            let fallback = (|| {
                let mut source = fs::File::open(&temporary)?;
                let mut destination = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                destination_created = true;
                io::copy(&mut source, &mut destination)?;
                destination.sync_all()
            })();
            if fallback.is_err() && destination_created {
                let _ = fs::remove_file(&target);
            }
            if fallback.is_err() {
                fallback?;
            }
        }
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
    use super::{decode_archive, save_atomically, save_atomically_with_link, valid_filename};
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
    fn managerial_export_decodes_the_json_safe_archive_payload() {
        assert_eq!(decode_archive("UEsDBA==").unwrap(), b"PK\x03\x04");
        assert!(decode_archive("não-é-base64").is_err());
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

    #[test]
    fn managerial_export_falls_back_when_downloads_reject_hard_links() {
        let directory = std::env::temp_dir().join(format!(
            "algod-managerial-export-no-links-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        let filename = "pedidos-gerenciais-2026-12-07-a-2026-12-18-ML-456.zip";

        let path = save_atomically_with_link(&directory, filename, b"arquivo zip", |_, _| {
            Err(std::io::Error::new(
                ErrorKind::Unsupported,
                "hard links indisponíveis",
            ))
        })
        .unwrap();

        assert_eq!(std::fs::read(path).unwrap(), b"arquivo zip");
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
