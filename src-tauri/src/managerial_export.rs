pub fn valid_filename(filename: &str) -> bool {
    filename.len() <= 160
        && filename.starts_with("pedidos-gerenciais-")
        && filename.ends_with(".zip")
        && filename
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

#[cfg(test)]
mod tests {
    use super::valid_filename;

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
}
