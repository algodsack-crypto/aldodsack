#![cfg(windows)]

// Exercise Windows PowerShell + WinRT without looking up printers or creating a print job.
#[test]
fn renders_a_single_page_pdf_at_zebra_resolution() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::process::Command;

    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = String::new();
    for (i, body) in [
        "/Type /Catalog /Pages 2 0 R",
        "/Type /Pages /Kids [3 0 R] /Count 1",
        "/Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >>",
    ]
    .iter()
    .enumerate()
    {
        offsets.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n<< {body} >>\nendobj\n", i + 1));
    }
    let xref = pdf.len();
    pdf.push_str(&format!("xref\n0 4\n0000000000 65535 f \n{offsets}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"));
    let script = include_str!("../src/dispatch_print.ps1");
    let (functions, _) = script
        .split_once("$document = $null")
        .expect("render functions");
    let check = format!(
        r#"{functions}
Add-Type -AssemblyName System.Drawing
$bytes = Convert-PdfPage ([Convert]::FromBase64String('{}'))
$image = [Drawing.Image]::FromStream([IO.MemoryStream]::new($bytes, $false))
if ($image.Width -ne 203 -or $image.Height -ne 203) {{ throw 'Unexpected print dimensions' }}
$image.Dispose()
"#,
        STANDARD.encode(pdf)
    );
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-MTA", "-Command", &check])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
