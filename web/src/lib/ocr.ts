/** Reads the text of a photo on this device (nothing is sent anywhere). The reader files live in /ocr and load on first use. */
let workerPromise: Promise<import('tesseract.js').Worker> | null = null;

async function getWorker() {
  workerPromise ??= import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker('por', OEM.LSTM_ONLY, { workerPath: '/ocr/worker.min.js', corePath: '/ocr', langPath: '/ocr', gzip: true }),
  ).catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

export async function readText(image: Blob): Promise<string> {
  const worker = await getWorker();
  const { data } = await worker.recognize(image);
  return data.text;
}

/** Shrinks a phone photo (they are often 5 to 10 MB) to a JPEG that is light to upload and easy to read, and makes a small thumbnail. */
export async function shrinkImage(file: File, maxSide = 1800): Promise<{ full: File; thumb: File }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const draw = async (side: number, quality: number, name: string) => {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('image'))), 'image/jpeg', quality));
    return new File([blob], name, { type: 'image/jpeg' });
  };
  const out = { full: await draw(maxSide, 0.85, 'fatura.jpg'), thumb: await draw(240, 0.7, 'fatura-mini.jpg') };
  bitmap.close();
  return out;
}
