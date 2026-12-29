import { zlibSync } from 'fflate';

// One PDF per page keeps the Windows print cursor and single-position reprints exact.
// Embed the opaque canvas losslessly. No order or customer text enters the PDF syntax.
export function pickingPdf(image: ImageData) {
  const { width, height, data } = image;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < data.length; i += 4) {
    rgb[j++] = data[i];
    rgb[j++] = data[i + 1];
    rgb[j++] = data[i + 2];
  }
  const compressed = zlibSync(rgb, { level: 3 });
  const a4 = '595.276 841.890';
  const draw = 'q\n595.276 0 0 841.890 0 0 cm\n/Sheet Do\nQ\n';
  // A binary string keeps byte offsets identical to string indices for xref.
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  function object(value: string) {
    offsets.push(pdf.length);
    pdf += offsets.length + ' 0 obj\n' + value + '\nendobj\n';
  }
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + a4 +
    '] /Resources << /XObject << /Sheet 5 0 R >> >> /Contents 4 0 R >>');
  object('<< /Length ' + draw.length + ' >>\nstream\n' + draw + 'endstream');
  let bytes = '';
  for (let i = 0; i < compressed.length; i += 16384)
    bytes += String.fromCharCode(...compressed.subarray(i, i + 16384));
  object('<< /Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ' +
    bytes.length + ' >>\nstream\n' + bytes + '\nendstream');
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return btoa(pdf + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}
