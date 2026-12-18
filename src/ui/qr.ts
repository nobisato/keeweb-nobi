/** Reads the first QR code in RGBA pixels, or null when there is none. */
export async function readQrPixels(data: Uint8ClampedArray, width: number, height: number): Promise<string | null> {
    const { default: jsQR } = await import('jsqr');
    return jsQR(data, width, height)?.data ?? null;
}

/** Reads the text of the first QR code in a picture, or null when there is none. */
export async function readQr(picture: Blob): Promise<string | null> {
    const img = await createImageBitmap(picture);
    // Big photos are scaled down: jsQR does not need the detail and is slow on it.
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    img.close();
    const { default: jsQR } = await import('jsqr');
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data ?? null;
}
