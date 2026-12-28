use base64::{Engine, engine::general_purpose::STANDARD};

const MAX_FILES: usize = 20;
const FILE_BASE64_LIMIT: usize = 8 * 1024 * 1024;
const BATCH_BASE64_LIMIT: usize = 48 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
enum Request<'a> {
    Print { kind: &'a str, pages: &'a [String] },
    Preview { page: &'a str },
}

fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") || bytes.len() < 24 {
        return false;
    }
    // Bound the raster before passing the compressed image to GDI+.
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    (1..=8192).contains(&width) && (1..=8192).contains(&height) && width * height <= 5_000_000
}

fn decode_page(page: &str, number: usize) -> Result<Vec<u8>, String> {
    if page.len() > FILE_BASE64_LIMIT {
        return Err(format!("O arquivo {number} excede 8 MiB em base64."));
    }
    STANDARD
        .decode(page)
        .map_err(|_| format!("Base64 inválido no arquivo {number}."))
}

fn validate(kind: &str, pages: &[String]) -> Result<(), String> {
    if !matches!(kind, "label" | "sheet") {
        return Err("Tipo de impressão inválido. Use label ou sheet.".into());
    }
    if pages.len() > MAX_FILES {
        return Err("O lote de impressão aceita até 20 arquivos.".into());
    }
    if pages.iter().map(String::len).sum::<usize>() > BATCH_BASE64_LIMIT {
        return Err("O lote excede 48 MiB em base64.".into());
    }
    for (index, page) in pages.iter().enumerate() {
        let number = index + 1;
        let bytes = decode_page(page, number)?;
        if !bytes.starts_with(b"%PDF-") && !valid_png(&bytes) {
            return Err(format!(
                "Arquivo {number} inválido. Use PDF sem senha ou PNG de até 5 megapixels e 8192 pixels por lado."
            ));
        }
    }
    Ok(())
}

pub fn send(kind: &str, pages: &[String]) -> Result<(), String> {
    validate(kind, pages)?;
    run(Request::Print { kind, pages }).map(|_| ())
}

pub fn preview(page: &str) -> Result<String, String> {
    if !decode_page(page, 1)?.starts_with(b"%PDF-") {
        return Err("Etiqueta inválida. Use PDF sem senha.".into());
    }
    run(Request::Preview { page })
}

#[cfg(not(windows))]
fn run(request: Request<'_>) -> Result<String, String> {
    Err(match request {
        Request::Print { .. } => "A impressão direta está disponível apenas no Windows.",
        Request::Preview { .. } => "A prévia da etiqueta está disponível apenas no Windows.",
    }
    .into())
}

#[cfg(any(windows, test))]
fn parse_response(request: &Request<'_>, success: bool, response: &str) -> Result<String, String> {
    let response = response.trim();
    if let Some(error) = response.strip_prefix("ERRO ") {
        return Err(error.into());
    }
    match request {
        Request::Print { .. } if success && response == "OK" => Ok(String::new()),
        Request::Print { .. } => {
            Err("Falha no serviço de impressão. Confira a fila antes de repetir.".into())
        }
        Request::Preview { .. } => {
            if success && STANDARD.decode(response).is_ok_and(|png| valid_png(&png)) {
                Ok(response.into())
            } else {
                Err("Não foi possível gerar a prévia da etiqueta.".into())
            }
        }
    }
}

#[cfg(windows)]
fn run(request: Request<'_>) -> Result<String, String> {
    use std::{
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
    };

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
    let sent = serde_json::to_writer(child.stdin.take().unwrap(), &request);
    let output = child.wait_with_output().map_err(|_| match request {
        Request::Print { .. } => {
            "Não foi possível confirmar o envio. Confira a fila antes de repetir."
        }
        Request::Preview { .. } => "Não foi possível gerar a prévia da etiqueta.",
    })?;
    parse_response(
        &request,
        sent.is_ok() && output.status.success(),
        &String::from_utf8_lossy(&output.stdout),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    #[test]
    fn preview_accepts_only_raw_pdf_base64_within_the_file_limit() {
        assert!(validate("label", &[PNG.into()]).is_ok());
        for page in ["", PNG, "R0lGODlh"] {
            assert!(preview(page).unwrap_err().contains("PDF"));
        }
        for page in ["data:application/pdf;base64,JVBERi0=", "JVBERi0=\n"] {
            assert_eq!(preview(page).unwrap_err(), "Base64 inválido no arquivo 1.");
        }
        assert!(
            preview(&"A".repeat(FILE_BASE64_LIMIT + 1))
                .unwrap_err()
                .contains("8 MiB")
        );
        #[cfg(not(windows))]
        assert!(preview("JVBERi0=").unwrap_err().contains("Windows"));
    }

    #[test]
    fn preview_and_print_have_distinct_requests_and_responses() {
        let preview = Request::Preview { page: "JVBERi0=" };
        let preflight = Request::Print {
            kind: "label",
            pages: &[],
        };
        assert_eq!(
            serde_json::to_value(&preview).unwrap(),
            serde_json::json!({"mode": "preview", "page": "JVBERi0="})
        );
        assert_eq!(
            serde_json::to_value(&preflight).unwrap(),
            serde_json::json!({"mode": "print", "kind": "label", "pages": []})
        );
        assert_eq!(
            parse_response(&preview, true, &format!("{PNG}\r\n")).unwrap(),
            PNG
        );
        for invalid in ["OK", "", "JVBERi0=", "data:image/png;base64,invalid"] {
            assert!(parse_response(&preview, true, invalid).is_err());
        }
        assert!(parse_response(&preview, false, PNG).is_err());
        assert!(parse_response(&preflight, true, "OK\r\n").is_ok());
        assert!(parse_response(&preflight, false, "OK").is_err());
        assert!(parse_response(&preflight, true, PNG).is_err());
        assert_eq!(
            parse_response(&preview, false, "ERRO PDF inválido\r\n").unwrap_err(),
            "PDF inválido"
        );
    }

    #[cfg(windows)]
    #[test]
    fn preview_renders_a_single_page_at_zebra_resolution_without_a_printer() {
        // One by two inches. Explicit LF keeps xref offsets stable on Windows.
        let pdf = concat!(
            "%PDF-1.4\n",
            "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
            "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
            "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 72 144] /Resources << >> >> endobj\n",
            "xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n",
            "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n202\n%%EOF\n",
        );
        let encoded = preview(&STANDARD.encode(pdf)).unwrap();
        let png = STANDARD.decode(encoded).unwrap();
        assert!(valid_png(&png));
        assert_eq!(&png[16..20], &203_u32.to_be_bytes());
        assert_eq!(&png[20..24], &406_u32.to_be_bytes());
        assert!(png.ends_with(b"IEND\xaeB\x60\x82"));
    }

    #[cfg(windows)]
    #[test]
    fn preview_reports_the_failed_stage_without_echoing_document_data() {
        let invalid = STANDARD.encode(b"%PDF-1.7\nprivate document data");
        assert_eq!(
            preview(&invalid).unwrap_err(),
            "Não foi possível abrir o PDF 1. Use um PDF válido sem senha."
        );
    }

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
        assert_eq!(
            validate("label", &vec![pdf.clone(); 21]).unwrap_err(),
            "O lote de impressão aceita até 20 arquivos."
        );
        assert!(validate("sheet", &[pdf.clone(), a4]).is_ok());

        png[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        for invalid in [
            String::new(),
            "data:application/pdf;base64,JVBERi0=".into(),
            "JVBERi0=\n".into(),
            STANDARD.encode(b"GIF89a"),
            STANDARD.encode(png),
            "A".repeat(FILE_BASE64_LIMIT + 1),
        ] {
            let error = validate("label", &[pdf.clone(), invalid]).unwrap_err();
            assert!(error.contains('2'));
        }
    }
}
