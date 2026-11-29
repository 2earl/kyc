// A one-page synthetic PDF carrying a QR code drawn as vector squares, like the "karekod" on an
// e-Devlet document (CONTRACTS §26). The capture app reads it with pdf.js + jsQR before upload.
import QRCode from 'qrcode';

export function qrPdf(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const cell = 4; // points per module: ~2 cm for a short URL, as on the real documents
  const x0 = 400;
  const y0 = 650;
  let draw = '0 0 0 rg\n';
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.modules.get(r, c))
        draw += `${x0 + c * cell} ${y0 + (n - 1 - r) * cell} ${cell} ${cell} re\n`;
  draw += 'f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << >> >>',
    `<< /Length ${Buffer.byteLength(draw)} >>\nstream\n${draw}endstream`,
  ];
  let out = '%PDF-1.4\n% synthetic e-Devlet stand-in\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
