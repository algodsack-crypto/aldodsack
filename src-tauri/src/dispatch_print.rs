use base64::{Engine, engine::general_purpose::STANDARD};

const MAX_PAGES: usize = 20;
const PAGE_BASE64_LIMIT: usize = 8 * 1024 * 1024;
const BATCH_BASE64_LIMIT: usize = 48 * 1024 * 1024;

fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") || bytes.len() < 24 {
        return false;
    }
    // Bound the raster before passing the compressed image to GDI+.
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    (1..=8192).contains(&width) && (1..=8192).contains(&height) && width * height <= 5_000_000
}

fn validate(kind: &str, pages: &[String]) -> Result<(), String> {
    if !matches!(kind, "label" | "sheet") {
        return Err("Tipo de impressão inválido. Use label ou sheet.".into());
    }
    if pages.len() > MAX_PAGES {
        return Err("O lote de impressão aceita até 20 páginas.".into());
    }
    if pages.iter().map(String::len).sum::<usize>() > BATCH_BASE64_LIMIT {
        return Err("O lote excede 48 MiB em base64.".into());
    }
    for (index, page) in pages.iter().enumerate() {
        let number = index + 1;
        if page.len() > PAGE_BASE64_LIMIT {
            return Err(format!("A página {number} excede 8 MiB em base64."));
        }
        let bytes = STANDARD
            .decode(page)
            .map_err(|_| format!("Base64 inválido na página {number}."))?;
        if !bytes.starts_with(b"%PDF-") && !valid_png(&bytes) {
            return Err(format!(
                "Página {number} inválida. Use PDF de uma página ou PNG de até 5 megapixels e 8192 pixels por lado."
            ));
        }
    }
    Ok(())
}

pub fn send(kind: &str, pages: &[String]) -> Result<(), String> {
    validate(kind, pages)?;
    #[cfg(windows)]
    return run_windows(kind, pages);
    #[cfg(not(windows))]
    Err("A impressão direta está disponível apenas no Windows.".into())
}

#[cfg(windows)]
fn run_windows(kind: &str, pages: &[String]) -> Result<(), String> {
    use std::{
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
    };

    #[derive(serde::Serialize)]
    struct Request<'a> {
        kind: &'a str,
        pages: &'a [String],
    }

    let shell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows não localizado.")?)
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut child = Command::new(shell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-MTA",
            "-Command",
            include_str!("dispatch_print.ps1"),
        ])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Não foi possível iniciar o Windows PowerShell.")?;

    // Close stdin before waiting. Even a broken pipe must reap the child.
    let sent = serde_json::to_writer(child.stdin.take().unwrap(), &Request { kind, pages });
    let output = child
        .wait_with_output()
        .map_err(|_| "Não foi possível confirmar o envio. Confira a fila antes de repetir.")?;
    let response = String::from_utf8_lossy(&output.stdout);
    match response.trim() {
        "OK" if sent.is_ok() && output.status.success() => Ok(()),
        message => Err(message
            .strip_prefix("ERRO ")
            .unwrap_or("Falha no serviço de impressão. Confira a fila antes de repetir.")
            .into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preflight_only_accepts_known_devices() {
        for kind in ["label", "sheet"] {
            assert!(validate(kind, &[]).is_ok());
        }
        assert!(validate("default", &[]).is_err());
        #[cfg(not(windows))]
        assert!(send("sheet", &[]).unwrap_err().contains("Windows"));
    }

    #[test]
    fn rejects_oversized_batch_before_decoding() {
        let pages = vec!["A".repeat(BATCH_BASE64_LIMIT / 7 + 1); 7];
        assert!(validate("sheet", &pages).unwrap_err().contains("48 MiB"));
    }

    #[test]
    fn checks_each_page_before_starting_the_job() {
        let pdf = STANDARD.encode(b"%PDF-1.7\n");
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend(1240_u32.to_be_bytes());
        png.extend(1754_u32.to_be_bytes());
        let a4 = STANDARD.encode(&png);
        assert!(validate("sheet", &vec![a4.clone(); 20]).is_ok());
        assert!(validate("label", &vec![pdf.clone(); 20]).is_ok());
        assert!(validate("label", &vec![pdf.clone(); 21]).is_err());
        assert!(validate("sheet", &[pdf.clone(), a4]).is_ok());

        png[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        for invalid in [
            String::new(),
            "data:application/pdf;base64,JVBERi0=".into(),
            "JVBERi0=\n".into(),
            STANDARD.encode(b"GIF89a"),
            STANDARD.encode(png),
            "A".repeat(PAGE_BASE64_LIMIT + 1),
        ] {
            let error = validate("label", &[pdf.clone(), invalid]).unwrap_err();
            assert!(error.contains('2'));
        }
    }
}
