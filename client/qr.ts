/**
 * Reads the QR code ("karekod") of an e-Devlet PDF in the person's browser (CONTRACTS §26). Every
 * barcoded e-Devlet document carries one; it is how the back office checks the document at its
 * source (turkiye.gov.tr/belge-dogrulama). A PDF without one is not an e-Devlet document.
 *
 * pdf.js draws the first pages onto a canvas (no fonts loaded, no eval: the page's CSP allows
 * neither) and jsQR looks for the code. Both load only on the documents step.
 */
export async function readPdfQr(pdf: Uint8Array): Promise<string | null> {
  const [pdfjs, { default: jsQR }] = await Promise.all([import('pdfjs-dist'), import('jsqr')]);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).href;
  const task = pdfjs.getDocument({
    // pdf.js may take ownership of the buffer: give it a copy, the upload needs the original.
    data: pdf.slice(),
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
  });
  const doc = await task.promise;
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 2); n++) {
      const page = await doc.getPage(n);
      // A small QR in a corner needs pixels; most read at 2x, the rest at 3x.
      for (const scale of [2, 3]) {
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code?.data) return code.data.slice(0, 1024);
      }
    }
    return null;
  } finally {
    await task.destroy();
  }
}
