use base64::{Engine, engine::general_purpose::STANDARD};

const ZPL_LIMIT: usize = 2_000_000;
const FILE_BASE64_LIMIT: usize = 8 * 1024 * 1024;
const MIB: usize = 1024 * 1024;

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

fn check_pdf(bytes: &[u8], number: usize) -> Result<(), String> {
    if !bytes.starts_with(b"%PDF-") {
        return Err(format!("Arquivo {number} inválido. Use PDF sem senha."));
    }
    Ok(())
}

// Only inline label commands. Never allow control-prefix changes, downloads or stored formats.
fn zpl_blocks(bytes: &[u8]) -> Option<usize> {
    if bytes.iter().any(|&b| {
        matches!(b, b'~' | 0x7f) || (b.is_ascii_control() && !matches!(b, b'\r' | b'\n' | b'\t'))
    }) {
        return None;
    }
    // SGD can be interleaved with ZPL on the same RAW connection.
    if bytes.split(|&b| b == b'!').skip(1).any(|s| {
        s.trim_ascii_start()
            .get(..2)
            .is_some_and(|v| v.eq_ignore_ascii_case(b"U1"))
    }) {
        return None;
    }
    let mut commands = bytes.split(|&b| b == b'^');
    if !commands.next()?.trim_ascii().is_empty() {
        return None;
    }
    let mut inside = false;
    let mut printable = false;
    let mut labels = 0;
    let mut quantity = false;
    let mut blocks = 0;
    for command in commands {
        let (code, args) = command.split_at_checked(2)?;
        match code {
            b"XA" if !inside && args.trim_ascii().is_empty() => inside = true,
            _ if !inside => return None,
            b"XZ" if args.trim_ascii().is_empty() => {
                blocks += 1;
                labels += usize::from(printable);
                printable = false;
                inside = false;
            }
            b"CI" | b"LH" | b"LL" | b"LS" | b"LT" | b"PW" | b"PO" | b"PM" | b"FW" => {}
            // Never retain the last shipment's bitmap for the next format.
            b"MC" if args.trim_ascii() == b"Y" => {}
            b"FO" | b"FT" | b"FH" | b"FP" | b"FR" | b"FB" | b"FX" | b"TB" => {}
            b"FS" if args.trim_ascii().is_empty() => {}
            b"CF" | b"LR" => {}
            b"FD" | b"SN" | b"GB" | b"GC" | b"GD" | b"GE" | b"GS" => printable = true,
            [b'A' | b'B', b'0'..=b'9' | b'A'..=b'Z'] => {}
            b"GF" if args.starts_with(b"A,") => printable = true,
            b"PQ" if !quantity && matches!(args.trim_ascii(), b"1" | b"1,0,1,Y" | b"1,0,1,N") => {
                quantity = true;
            }
            _ => return None,
        }
    }
    // Full sends intentional copies as separate pages. Setup-only formats are not copies.
    (!inside && labels == 1).then_some(blocks)
}

pub(crate) fn validate(kind: &str, pages: &[String]) -> Result<Vec<Vec<u8>>, String> {
    let (files, mib) = match kind {
        "label" => (50, 40),
        "sheet" => (20, 48),
        "sheet_pdf" => (10, 48),
        _ => return Err("Tipo de impressão inválido. Use label, sheet ou sheet_pdf.".into()),
    };
    if pages.len() > files {
        return Err(format!("O lote de impressão aceita até {files} arquivos."));
    }
    if pages.iter().map(String::len).sum::<usize>() > mib * MIB {
        return Err(format!("O lote excede {mib} MiB em base64."));
    }
    let mut labels = Vec::new();
    for (index, page) in pages.iter().enumerate() {
        let number = index + 1;
        let bytes = decode_page(page, number)?;
        if kind == "label" {
            if bytes.len() > ZPL_LIMIT {
                return Err(format!(
                    "Arquivo {number} excede 2.000.000 bytes de ZPL II."
                ));
            }
            if bytes.windows(3).any(|cmd| cmd.eq_ignore_ascii_case(b"~DG")) {
                return Err(format!(
                    "Arquivo {number}: ~DG não permitido, inclusive em RAM. Use gráficos embutidos ^GFA."
                ));
            }
            let blocks = zpl_blocks(&bytes).ok_or_else(|| {
                format!("Arquivo {number} inválido. Use uma única etiqueta ZPL II com comandos de impressão permitidos.")
            })?;
            if blocks > 100 {
                return Err(format!("Arquivo {number} excede 100 blocos ZPL II."));
            }
            labels.push(bytes);
        } else if kind == "sheet_pdf" {
            check_pdf(&bytes, number)?;
        } else if !valid_png(&bytes) {
            return Err(format!(
                "Arquivo {number} inválido. Use PNG de até 5 megapixels e 8192 pixels por lado."
            ));
        }
    }
    Ok(labels)
}

pub fn send(kind: &str, pages: &[String]) -> Result<(), String> {
    let labels = validate(kind, pages)?;
    if kind != "label" {
        return run(Request::Print { kind, pages }).map(|_| ());
    }
    // PowerShell only discovers the device. ZPL never leaves Rust before WritePrinter.
    #[cfg(windows)]
    {
        let queue = run(Request::Print { kind, pages: &[] })?;
        static NEXT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
        if labels.is_empty() {
            return print_raw(winspool::Printer::open(&queue)?, &labels);
        }
        let mut next = NEXT
            .lock()
            .map_err(|_| "Reinicie o aplicativo para usar a Zebra.")?;
        paced_job(
            &mut next,
            &labels,
            std::time::Instant::now,
            std::thread::sleep,
            || print_raw(winspool::Printer::open(&queue)?, &labels),
        )
    }
    #[cfg(not(windows))]
    {
        let _ = labels;
        Err("A impressão direta está disponível apenas no Windows.".into())
    }
}

// The ZD220 runs at 4 ips and does not document ^PR speed control. Limit
// throughput to 3 ips between complete RAW jobs without changing label bytes.
#[cfg(any(windows, test))]
fn paced_job(
    next: &mut Option<std::time::Instant>,
    labels: &[Vec<u8>],
    now: impl Fn() -> std::time::Instant,
    sleep: impl FnOnce(std::time::Duration),
    send: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if let Some(deadline) = *next {
        let delay = deadline.saturating_duration_since(now());
        if !delay.is_zero() {
            sleep(delay);
        }
    }
    // ^LL is the length in dots. Assume 150 mm for labels with no usable length.
    let dots: u32 = labels
        .iter()
        .map(|label| {
            label
                .split(|&b| b == b'^')
                .filter_map(|cmd| cmd.strip_prefix(b"LL"))
                .filter_map(|arg| {
                    let length = arg.split(|&b| b == b',').next()?.trim_ascii();
                    std::str::from_utf8(length).ok()?.parse::<u32>().ok()
                })
                .rfind(|length| (1..=8000).contains(length))
                .unwrap_or(1200)
        })
        .sum();
    // Base each interval on the actual start so slow jobs never cause catch-up bursts.
    *next = Some(now() + std::time::Duration::from_secs_f64(f64::from(dots) / (203.0 * 3.0)));
    send()
}

#[cfg(any(windows, test))]
trait RawPrinter {
    fn start(&self) -> bool;
    fn write(&self, bytes: &[u8]) -> Option<usize>;
    fn end(&self) -> bool;
    fn abort(&self);
    fn close(self) -> bool;
}

#[cfg(any(windows, test))]
fn print_raw(printer: impl RawPrinter, labels: &[Vec<u8>]) -> Result<(), String> {
    let confirmed = labels.is_empty()
        || (printer.start() && {
            let complete = labels
                .iter()
                .all(|bytes| printer.write(bytes) == Some(bytes.len()))
                && printer.end();
            if !complete {
                printer.abort();
            }
            complete
        });
    if !printer.close() || !confirmed {
        return Err(
            "Falha no envio RAW à Zebra ZD220. Confira a fila antes de repetir o lote.".into(),
        );
    }
    Ok(())
}

#[cfg(windows)]
mod winspool {
    use std::{ffi::c_void, ptr::null};

    type Handle = *mut c_void;
    #[repr(C)]
    struct DocInfo {
        name: *const u16,
        output: *const u16,
        datatype: *const u16,
    }

    #[link(name = "winspool")]
    unsafe extern "system" {
        fn OpenPrinterW(name: *const u16, handle: *mut Handle, defaults: *const c_void) -> i32;
        fn StartDocPrinterW(handle: Handle, level: u32, info: *const DocInfo) -> u32;
        fn WritePrinter(handle: Handle, data: *const u8, size: u32, written: *mut u32) -> i32;
        fn EndDocPrinter(handle: Handle) -> i32;
        fn AbortPrinter(handle: Handle) -> i32;
        fn ClosePrinter(handle: Handle) -> i32;
    }

    pub(super) struct Printer(Handle);

    impl Printer {
        pub(super) fn open(queue: &str) -> Result<Self, String> {
            let name: Vec<_> = queue.encode_utf16().chain([0]).collect();
            let mut handle = std::ptr::null_mut();
            if unsafe { OpenPrinterW(name.as_ptr(), &mut handle, null()) } == 0 {
                return Err("Não foi possível abrir a fila da Zebra ZD220.".into());
            }
            Ok(Self(handle))
        }
    }

    impl super::RawPrinter for Printer {
        fn start(&self) -> bool {
            let name: Vec<_> = "Expedição - Zebra ZD220\0".encode_utf16().collect();
            let datatype: Vec<_> = "RAW\0".encode_utf16().collect();
            let info = DocInfo {
                name: name.as_ptr(),
                output: null(),
                datatype: datatype.as_ptr(),
            };
            // ZPL supplies its own page boundaries (^XA...^XZ).
            unsafe { StartDocPrinterW(self.0, 1, &info) != 0 }
        }

        fn write(&self, bytes: &[u8]) -> Option<usize> {
            let mut written = 0;
            let size = u32::try_from(bytes.len()).ok()?;
            let ok = unsafe { WritePrinter(self.0, bytes.as_ptr(), size, &mut written) };
            (ok != 0).then_some(written as usize)
        }

        fn end(&self) -> bool {
            unsafe { EndDocPrinter(self.0) != 0 }
        }

        fn abort(&self) {
            unsafe {
                AbortPrinter(self.0);
            }
        }

        fn close(self) -> bool {
            unsafe { ClosePrinter(self.0) != 0 }
        }
    }
}

pub fn preview(page: &str) -> Result<String, String> {
    check_pdf(&decode_page(page, 1)?, 1)?;
    run(Request::Preview { page })
}

#[cfg(not(windows))]
fn run(request: Request<'_>) -> Result<String, String> {
    Err(match request {
        Request::Print { .. } => "A impressão direta está disponível apenas no Windows.",
        Request::Preview { .. } => "A prévia está disponível apenas no Windows.",
    }
    .into())
}

#[cfg(any(windows, test))]
fn parse_response(request: &Request<'_>, success: bool, response: &str) -> Result<String, String> {
    let response = response.trim_end_matches(['\r', '\n']);
    if let Some(error) = response.strip_prefix("ERRO ") {
        return Err(error.into());
    }
    match request {
        Request::Print { kind: "label", .. } if success => response
            .strip_prefix("QUEUE ")
            .filter(|name| !name.trim().is_empty() && !name.contains(['\r', '\n', '\0']))
            .map(str::to_owned)
            .ok_or_else(|| "Fila da Zebra ZD220 inválida.".into()),
        Request::Print {
            kind: "sheet" | "sheet_pdf",
            ..
        } if success && response == "OK" => Ok(String::new()),
        Request::Print { .. } => {
            Err("Falha no serviço de impressão. Confira a fila antes de repetir.".into())
        }
        Request::Preview { .. } => {
            if success && STANDARD.decode(response).is_ok_and(|png| valid_png(&png)) {
                Ok(response.into())
            } else {
                Err("Não foi possível gerar a prévia.".into())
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
        Request::Preview { .. } => "Não foi possível gerar a prévia.",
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
        assert!(validate("sheet", &[PNG.into()]).is_ok());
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
        assert_eq!(
            parse_response(&preflight, true, "QUEUE Expedição\r\n").unwrap(),
            "Expedição"
        );
        for invalid in ["OK", "QUEUE ", "QUEUE nome\nextra", "QUEUE a\0b"] {
            assert!(parse_response(&preflight, true, invalid).is_err());
        }
        assert!(parse_response(&preflight, false, "QUEUE Zebra").is_err());
        for kind in ["sheet", "sheet_pdf"] {
            let sheet = Request::Print { kind, pages: &[] };
            assert!(parse_response(&sheet, true, "OK\r\n").is_ok());
            assert!(parse_response(&sheet, false, "OK").is_err());
            assert!(parse_response(&sheet, true, "QUEUE Zebra").is_err());
        }
        assert!(parse_response(&preflight, false, "OK").is_err());
        assert!(parse_response(&preflight, true, PNG).is_err());
        assert_eq!(
            parse_response(&preview, false, "ERRO PDF inválido\r\n").unwrap_err(),
            "PDF inválido"
        );
    }

    fn blank_pdf(sizes: &[(u32, u32)]) -> String {
        let count = sizes.len();
        let size = count + 3;
        let kids = (3..size).map(|i| format!("{i} 0 R ")).collect::<String>();
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!("<< /Type /Pages /Kids [{kids}] /Count {count} >>"),
        ];
        for (width, height) in sizes {
            objects.push(format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Resources << >> >>"
            ));
        }
        let mut pdf = "%PDF-1.4\n".to_owned();
        let mut xref = format!("xref\n0 {size}\n0000000000 65535 f \n");
        for (i, object) in objects.iter().enumerate() {
            xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
            pdf.push_str(&format!("{} 0 obj {object} endobj\n", i + 1));
        }
        let offset = pdf.len();
        STANDARD.encode(format!(
            "{pdf}{xref}trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n"
        ))
    }

    #[cfg(windows)]
    #[test]
    fn preview_renders_a_single_page_at_zebra_resolution_without_a_printer() {
        let encoded = preview(&blank_pdf(&[(72, 144)])).unwrap();
        let png = STANDARD.decode(encoded).unwrap();
        assert!(valid_png(&png));
        assert_eq!(&png[16..20], &203_u32.to_be_bytes());
        assert_eq!(&png[20..24], &406_u32.to_be_bytes());
        assert!(png.ends_with(b"IEND\xaeB\x60\x82"));
    }

    #[cfg(windows)]
    #[test]
    fn brother_renders_only_single_page_a4_pdfs_in_order_without_a_printer() {
        // Load just the functions, excluding printer discovery and PrintDocument.
        let (functions, _) = include_str!("dispatch_print.ps1")
            .split_once("$document = $null")
            .unwrap();
        let script = format!(
            r#"{functions}
Add-Type -AssemblyName System.Drawing
Add-PrintBatch @('{portrait}', '{landscape}') 'sheet_pdf'
foreach ($invalid in '{letter}', '{multiple}') {{
    try {{
        Add-PrintBatch @($invalid) 'sheet_pdf'
        throw 'Accepted invalid sheet'
    }} catch {{
        if ($failure -notlike '*A4*') {{ throw }}
    }}
}}
foreach ($png in $printPages) {{ [Console]::WriteLine([Convert]::ToBase64String($png)) }}
"#,
            portrait = blank_pdf(&[(595, 842)]),
            landscape = blank_pdf(&[(842, 595)]),
            letter = blank_pdf(&[(612, 792)]),
            multiple = blank_pdf(&[(595, 842); 2]),
        );
        let output = std::process::Command::new("powershell.exe")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-MTA",
                "-Command",
                &script,
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8(output.stdout).unwrap();
        let portraits: Vec<_> = stdout
            .lines()
            .map(|line| {
                let png = STANDARD.decode(line).unwrap();
                assert!(valid_png(&png));
                png[16..20] < png[20..24]
            })
            .collect();
        assert_eq!(portraits, [true, false]);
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
        for kind in ["label", "sheet", "sheet_pdf"] {
            assert!(validate(kind, &[]).is_ok());
        }
        assert!(validate("default", &[]).is_err());
        #[cfg(not(windows))]
        assert!(send("sheet", &[]).unwrap_err().contains("Windows"));
    }

    #[test]
    fn rejects_oversized_batch_before_decoding() {
        let pages = vec!["A".repeat(48 * MIB / 7 + 1); 7];
        assert!(validate("sheet", &pages).unwrap_err().contains("48 MiB"));
        assert!(
            validate("sheet_pdf", &pages)
                .unwrap_err()
                .contains("48 MiB")
        );
    }

    #[test]
    fn brother_pdf_checks_every_file_and_returns_no_raw_data() {
        let pdf = blank_pdf(&[(595, 842)]);
        assert!(
            validate("sheet_pdf", &vec![pdf.clone(); 10])
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            validate("sheet_pdf", &vec![pdf.clone(); 11]).unwrap_err(),
            "O lote de impressão aceita até 10 arquivos."
        );
        for invalid in [
            String::new(),
            PNG.into(),
            STANDARD.encode(LABEL),
            STANDARD.encode(b"not %PDF-1.7"),
            "data:application/pdf;base64,JVBERi0=".into(),
            "JVBERi0=\n".into(),
            "A".repeat(FILE_BASE64_LIMIT + 1),
        ] {
            let error = validate("sheet_pdf", &[pdf.clone(), invalid]).unwrap_err();
            assert!(error.contains('2'), "{error}");
        }
    }

    #[test]
    fn checks_each_page_before_starting_the_job() {
        let pdf = STANDARD.encode(b"%PDF-1.7\n");
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend(1240_u32.to_be_bytes());
        png.extend(1754_u32.to_be_bytes());
        let a4 = STANDARD.encode(&png);
        assert!(validate("sheet", &vec![a4.clone(); 20]).is_ok());
        assert!(validate("sheet", std::slice::from_ref(&pdf)).is_err());
        assert_eq!(
            validate("sheet", &vec![a4.clone(); 21]).unwrap_err(),
            "O lote de impressão aceita até 20 arquivos."
        );

        png[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        for invalid in [
            String::new(),
            "data:application/pdf;base64,JVBERi0=".into(),
            "JVBERi0=\n".into(),
            STANDARD.encode(b"GIF89a"),
            STANDARD.encode(png),
            "A".repeat(FILE_BASE64_LIMIT + 1),
        ] {
            let error = validate("sheet", &[a4.clone(), invalid]).unwrap_err();
            assert!(error.contains('2'));
        }
    }

    const LABEL: &str = "^XA\r\n^FX ML^FS^CI28^LH0,0^FO10,20^A0N,24,24^FH^FDJoão^FS^BY2^BCN,90,Y,N,N^FD123^FS^GFA,1,1,1,FF^FS^XZ\r\n";

    #[test]
    fn labels_require_closed_inline_zpl_in_every_file() {
        let valid = STANDARD.encode(LABEL);
        for bad in [
            "",
            "PDF",
            "%%%",
            PNG,
            &STANDARD.encode("%PDF-1.7"),
            &STANDARD.encode("PK\x03\x04"),
            &STANDARD.encode(" ^XA^FDhi^FS"),
            &STANDARD.encode("^XA^XA^XZ^XZ"),
            &STANDARD.encode("^XA^XZgarbage"),
            &STANDARD.encode("^XZ^XA^XZ"),
            &STANDARD.encode("^XA^XZ^XA"),
            &STANDARD.encode("^XA^FD\0^FS^XZ"),
        ] {
            assert!(
                validate("label", &[valid.clone(), bad.into()])
                    .unwrap_err()
                    .contains('2')
            );
        }
        for cmd in [
            "^JUS",
            "^JUF",
            "~JR",
            "~JA",
            "^NC",
            "^ND",
            "^NN",
            "^ID",
            "^DF",
            "^XF",
            "^XGR:A.GRF",
            "^CC!",
            "^CT!",
            "^CD!",
            "~DGE:A.GRF,1,1,FF",
            "^GFB,1,1,1,X",
            "^PQ999",
            "^A@",
            "^FL",
            "^FSjunk",
            "^FDok\r\n! U1 setvar",
            "^FX~jr",
            "^FD^JU",
            "^ZZ",
        ] {
            let page = STANDARD.encode(format!("^XA{cmd}^FS^XZ"));
            assert!(validate("label", &[page]).is_err(), "{cmd}");
        }
        let ram = STANDARD.encode("^XA~DGR:A.GRF,1,1,FF^XGR:A.GRF^FS^XZ");
        assert!(validate("label", &[ram]).unwrap_err().contains("~DG"));
    }

    #[test]
    fn one_printable_format_per_page_even_with_setup_or_graphics() {
        let setup = format!("^XA^MCY^XZ{LABEL}^XA^FX fim^FS^XZ");
        let copies = vec![STANDARD.encode(&setup); 2];
        assert_eq!(
            validate("label", &copies).unwrap(),
            vec![setup.as_bytes(); 2]
        );
        for extra in [
            LABEL,
            "^XA^GFA,1,1,1,FF^FS^XZ",
            "^XA^GB2,2,2^FS^XZ",
            "^XA^SN1,1,Y^FS^XZ",
            "^XA^MCN^XZ",
            "^XA^PQ1^PQ1^XZ",
            "^XA^PQ1,0,2,Y^XZ",
        ] {
            let page = STANDARD.encode(format!("{LABEL}{extra}"));
            assert!(validate("label", &[page]).is_err(), "{extra}");
        }
        assert!(validate("label", &[STANDARD.encode("^XA^CI28^XZ")]).is_err());
    }

    #[test]
    fn zpl_limits_apply_per_shipment_and_per_batch() {
        let hundred = STANDARD.encode(format!("{}{LABEL}", "^XA^CI28^XZ".repeat(99)));
        assert!(validate("label", &vec![hundred.clone(); 50]).is_ok());
        assert_eq!(
            validate("label", &vec![hundred; 51]).unwrap_err(),
            "O lote de impressão aceita até 50 arquivos."
        );
        assert!(
            validate(
                "label",
                &[STANDARD.encode(format!("{}{LABEL}", "^XA^CI28^XZ".repeat(100)))]
            )
            .unwrap_err()
            .contains("100")
        );
        let mut data = format!("^XA^FD{}^FS^XZ", "A".repeat(ZPL_LIMIT - 12));
        assert_eq!(data.len(), ZPL_LIMIT);
        assert!(validate("label", &[STANDARD.encode(&data)]).is_ok());
        data.push('\n');
        assert!(
            validate("label", &[STANDARD.encode(data)])
                .unwrap_err()
                .contains("2.000.000")
        );
        assert!(
            validate("label", &vec!["A".repeat(40 * MIB / 50 + 1); 50])
                .unwrap_err()
                .contains("40 MiB")
        );
    }

    #[derive(Default)]
    struct MockPrinter {
        fail: &'static str,
        events: std::cell::RefCell<Vec<&'static str>>,
        data: std::cell::RefCell<Vec<Vec<u8>>>,
    }

    impl MockPrinter {
        fn record(&self, event: &'static str) -> bool {
            self.events.borrow_mut().push(event);
            self.fail != event
        }
    }

    impl RawPrinter for &MockPrinter {
        fn start(&self) -> bool {
            self.record("start")
        }
        fn write(&self, bytes: &[u8]) -> Option<usize> {
            self.data.borrow_mut().push(bytes.to_vec());
            self.record("write")
                .then_some(bytes.len() - usize::from(self.fail == "short"))
        }
        fn end(&self) -> bool {
            self.record("end")
        }
        fn abort(&self) {
            self.record("abort");
        }
        fn close(self) -> bool {
            self.record("close")
        }
    }

    #[test]
    fn zebra_paces_complete_jobs_without_changing_bytes_or_replaying_failures() {
        use std::cell::Cell;
        use std::time::{Duration, Instant};
        let clock = Cell::new(Instant::now());
        let start = clock.get();
        let mut next = None;
        let wait = |delay| clock.set(clock.get() + delay);
        let printer = MockPrinter::default();
        let labels = vec![LABEL.as_bytes().to_vec(); 5];
        paced_job(
            &mut next,
            &labels,
            || clock.get(),
            wait,
            || print_raw(&printer, &labels),
        )
        .unwrap();
        assert_eq!(clock.get(), start);
        assert_eq!(printer.data.take(), labels);
        clock.set(start + Duration::from_secs(1));
        let short = vec![b"^XA^LL609,Y^FD1^FS^XZ".to_vec()];
        paced_job(&mut next, &short, || clock.get(), wait, || Ok(())).unwrap();
        assert_eq!(clock.get() - start, Duration::from_secs_f64(6000.0 / 609.0));
        assert_eq!(next.unwrap() - clock.get(), Duration::from_secs(1));
        let late = clock.get() + Duration::from_secs(20);
        clock.set(late);
        let result = paced_job(
            &mut next,
            &short,
            || clock.get(),
            wait,
            || Err("fila".into()),
        );
        assert_eq!(result, Err("fila".into()));
        assert_eq!(clock.get(), late);
        assert_eq!(next, Some(late + Duration::from_secs(1)));
    }

    #[test]
    fn raw_prints_50_labels_in_order_in_one_job() {
        let printer = MockPrinter::default();
        let expected: Vec<_> = (1..=50)
            .map(|i| format!("^XA^FD{i}^FS^XZ").into_bytes())
            .collect();
        let pages: Vec<_> = expected.iter().map(|zpl| STANDARD.encode(zpl)).collect();
        print_raw(&printer, &validate("label", &pages).unwrap()).unwrap();
        assert_eq!(printer.data.take(), expected);
        assert_eq!(
            printer.events.take().join(" "),
            format!("start {}end close", "write ".repeat(50))
        );
    }

    #[test]
    fn raw_preflight_and_single_ordered_job_require_confirmation() {
        let printer = MockPrinter::default();
        print_raw(&printer, &[]).unwrap();
        assert_eq!(printer.events.take(), ["close"]);
        let failed = MockPrinter {
            fail: "close",
            ..Default::default()
        };
        assert!(print_raw(&failed, &[]).is_err());
        assert_eq!(failed.events.take(), ["close"]);
        let first = format!(" \r\n^XA^MCY^XZ{LABEL}");
        let second = b"^XA^FDJos\xe9^FS^XZ";
        let labels =
            validate("label", &[STANDARD.encode(&first), STANDARD.encode(second)]).unwrap();
        print_raw(&printer, &labels).unwrap();
        assert_eq!(
            printer.events.take(),
            ["start", "write", "write", "end", "close"]
        );
        assert_eq!(printer.data.take(), [first.into_bytes(), second.to_vec()]);
        for (fail, expected) in [
            ("start", "start close"),
            ("write", "start write abort close"),
            ("short", "start write abort close"),
            ("end", "start write write end abort close"),
            ("close", "start write write end close"),
        ] {
            let printer = MockPrinter {
                fail,
                ..Default::default()
            };
            assert!(print_raw(&printer, &labels).is_err());
            assert_eq!(printer.events.take().join(" "), expected);
        }
    }
}
