#![cfg(windows)]

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use std::{
    io::Write,
    process::{Command, Stdio},
};

const SCRIPT: &str = include_str!("../src/dispatch_print.ps1");

// Solid RGB fills let the tests identify pages independently of their dimensions.
fn pdf(pages: &[(u32, u32, &str)]) -> String {
    let kids = (0..pages.len())
        .map(|i| format!("{} 0 R ", 3 + 2 * i))
        .collect::<String>();
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", pages.len()),
    ];
    for (width, height, rgb) in pages {
        let content = format!("{rgb} rg 0 0 {width} {height} re f\n");
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Resources << >> /Contents {} 0 R >>",
            objects.len() + 2
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{content}endstream",
            content.len()
        ));
    }

    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = String::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let size = objects.len() + 1;
    let xref = pdf.len();
    pdf.push_str(&format!("xref\n0 {size}\n0000000000 65535 f \n{offsets}trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"));
    STANDARD.encode(pdf)
}

fn powershell(script: &str, input: serde_json::Value) -> String {
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-MTA",
            "-Command",
            script,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(
        output.status.success(),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    stdout.trim().to_owned()
}

// Only load the production functions. Never enumerate printers or create a job.
fn check_print(pages: serde_json::Value, check: &str) {
    let (functions, _) = SCRIPT.split_once("$document = $null").unwrap();
    let script = format!(
        r#"{functions}
Add-Type -AssemblyName System.Drawing
$pages = [Console]::In.ReadToEnd() | ConvertFrom-Json
{check}
[Console]::WriteLine('OK')
"#
    );
    assert_eq!(powershell(&script, pages), "OK");
}

#[test]
fn previews_first_page_and_draws_every_pdf_page_and_png_in_order() {
    let first = pdf(&[(1440, 720, "1 0 0"), (72, 144, "0 1 0")]);
    let second = pdf(&[(72, 72, "0 0 1"), (3600, 72, "1 1 0")]);
    let preview = powershell(SCRIPT, json!({"mode": "preview", "page": first}));
    let png = STANDARD.decode(&preview).unwrap();
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(png.ends_with(b"IEND\xaeB\x60\x82"));
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    assert!((4_990_000..=5_000_000).contains(&(width * height)));
    assert!(width.abs_diff(2 * height) <= 1);

    check_print(
        json!([first, preview, second]),
        r#"
Add-PrintBatch $pages
$colors = @('FF0000', '00FF00', 'FF0000', '0000FF', 'FFFF00')
if ($printPages.Count -ne $colors.Count) { throw 'Wrong page count' }
if ((Use-PrintPage $printPages[4]) -ne (8192 * 163)) { throw 'Wrong scaling on long edge' }
$canvas = [Drawing.Bitmap]::new(200, 200)
$graphics = [Drawing.Graphics]::FromImage($canvas)
try {
    $graphics.PageUnit = [Drawing.GraphicsUnit]::Pixel
    $eventArgs = [pscustomobject]@{
        Graphics = $graphics
        PageSettings = @{ PrintableArea = [Drawing.RectangleF]::new(0, 0, 200, 200) }
        HasMorePages = $false
    }
    for ($i = 0; $i -lt $colors.Count; $i++) {
        $graphics.Clear([Drawing.Color]::Black)
        Write-Page $null $eventArgs
        $color = $canvas.GetPixel(100, 100).Name
        if ($color -ne ('ff' + $colors[$i])) { throw "Wrong content at $i, got $color" }
        if ($pageIndex -ne ($i + 1) -or $eventArgs.HasMorePages -ne (($i + 1) -lt $colors.Count)) {
            throw "Wrong GDI sequence at $i"
        }
    }
} finally {
    $graphics.Dispose()
    $canvas.Dispose()
}
"#,
    );
}

#[test]
fn rejects_expanded_batch_before_printing_instead_of_truncating() {
    let small = pdf(&[(72, 72, "1 0 0")]);
    let hundred = pdf(&[(72, 72, "0 0 1"); 100]);
    check_print(
        json!([small, hundred]),
        r#"
try {
    Add-PrintBatch $pages
    throw 'Accepted too many pages'
} catch {
    if ($failure -notlike '*100 páginas*' -or $printPages.Count -ne 1 -or $pageIndex -ne 0) {
        throw
    }
}
"#,
    );
}

#[test]
fn rejects_oversized_rasters_before_retaining_the_next_page() {
    check_print(
        json!([pdf(&[(72, 72, "0 0 1")])]),
        r#"
Add-PrintBatch $pages
if ($totalPixels -ne (203 * 203) -or $totalBytes -ne $printPages[0].Length) { throw 'Wrong totals' }
foreach ($limit in 'pixels', 'bytes') {
    # Simulate a full batch without allocating it.
    $totalPixels = $totalBytes = 0
    if ($limit -eq 'pixels') { $totalPixels = 100000000 } else { $totalBytes = 96MB }
    try {
        Add-PrintPage $printPages[0] 'test'
        throw "Ignored limit on $limit"
    } catch {
        if ($failure -notlike '*100 megapixels*' -or $printPages.Count -ne 1) { throw }
    }
}
"#,
    );
}
