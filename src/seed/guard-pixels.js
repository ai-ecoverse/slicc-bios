const TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const bytesOf = (data) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

function textOf(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function blanked(data, rects, format = 'png', quality = undefined) {
  if (!rects.length) return data;
  const type = TYPES[format] ?? TYPES.png;
  const image = await createImageBitmap(new Blob([bytesOf(data)], { type }), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  context.fillStyle = '#fff';
  for (const { x, y, width, height } of rects) {
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    context.fillRect(left, top, Math.ceil(x + width) - left, Math.ceil(y + height) - top);
  }
  const lossy = type !== TYPES.png && Number.isFinite(quality);
  const blob = await canvas.convertToBlob({ type, ...(lossy ? { quality: quality / 100 } : {}) });
  return textOf(new Uint8Array(await blob.arrayBuffer()));
}
