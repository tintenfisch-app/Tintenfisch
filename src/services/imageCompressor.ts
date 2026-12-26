export const DEFAULT_MAX_IMAGE_SIDE = 2048
export const BACKGROUND_MAX_IMAGE_SIDE = 2400
export const AVIF_QUALITY = 0.65
export const JPEG_QUALITY = 0.82

export const IMPORTABLE_IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/avif'

export interface PreparedImage {
  /** Compact PDF-compatible image bytes (JPEG for opaque, PNG for transparent). */
  pdfBytes: Uint8Array
  /** AVIF-compressed bytes for history / PieceInfo storage when supported and smaller. */
  archiveBytes: Uint8Array
  /** True if the image contains any pixel with alpha < 255. */
  hasAlpha: boolean
}

export function isPngBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
}

export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

export function isWebpBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

export function isAvifBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  const ftyp = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  if (!ftyp) return false
  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
  return brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'msf1'
}

export function isPdfNativeImage(bytes: Uint8Array): boolean {
  return isPngBytes(bytes) || isJpegBytes(bytes)
}

function canUseCanvas(): boolean {
  return typeof document !== 'undefined' && typeof HTMLCanvasElement !== 'undefined'
}

function blobMimeFromBytes(bytes: Uint8Array): string {
  if (isPngBytes(bytes)) return 'image/png'
  if (isJpegBytes(bytes)) return 'image/jpeg'
  if (isAvifBytes(bytes)) return 'image/avif'
  if (isWebpBytes(bytes)) return 'image/webp'
  return 'application/octet-stream'
}

async function decodeToCanvas(source: Blob, maxSide: number): Promise<{ canvas: HTMLCanvasElement; hasAlpha: boolean; resized: boolean }> {
  const url = URL.createObjectURL(source)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not decode the selected image file.'))
      el.src = url
    })
    const origW = img.naturalWidth
    const origH = img.naturalHeight
    if (origW <= 0 || origH <= 0) throw new Error('Could not determine image dimensions.')
    const scale = Math.min(1, maxSide / Math.max(origW, origH))
    const width = Math.max(1, Math.round(origW * scale))
    const height = Math.max(1, Math.round(origH * scale))
    const resized = width < origW || height < origH

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable.')
    ctx.drawImage(img, 0, 0, width, height)

    let hasAlpha = false
    if (source.type !== 'image/jpeg') {
      const pixels = ctx.getImageData(0, 0, width, height).data
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 255) {
          hasAlpha = true
          break
        }
      }
    }
    return { canvas, hasAlpha, resized }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function encodeCanvas(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality))
  // Some browsers silently fall back to image/png when asked for an unsupported encoder like image/avif.
  if (!blob || blob.type !== mime) return null
  return new Uint8Array(await blob.arrayBuffer())
}

/**
 * Prepares an imported image file for both PDF embedding and history archival:
 * - Bounds huge dimensions (default max 2048px side).
 * - Encodes PDF bytes as compact JPEG (opaque) or PNG (transparent), because the PDF spec
 *   (ISO 32000-1/2.0) and standard viewers cannot decode AVIF directly inside Image XObjects.
 * - Compresses archive bytes to AVIF when the browser supports AVIF encoding and it is smaller.
 */
export async function prepareImportedImage(file: File | Blob, options: { maxSide?: number } = {}): Promise<PreparedImage> {
  const raw = new Uint8Array(await file.arrayBuffer())
  if (!canUseCanvas()) {
    return { pdfBytes: raw, archiveBytes: raw, hasAlpha: false }
  }
  const maxSide = options.maxSide ?? DEFAULT_MAX_IMAGE_SIDE
  const mime = file.type.toLowerCase() || blobMimeFromBytes(raw)
  const sourceBlob = new Blob([raw.buffer as ArrayBuffer], { type: mime })
  const { canvas, hasAlpha, resized } = await decodeToCanvas(sourceBlob, maxSide)

  const nativeFormat = isPngBytes(raw) || isJpegBytes(raw)
  const candidatePdf = hasAlpha
    ? await encodeCanvas(canvas, 'image/png')
    : await encodeCanvas(canvas, 'image/jpeg', JPEG_QUALITY)

  let pdfBytes: Uint8Array
  if (candidatePdf && (!nativeFormat || resized || candidatePdf.byteLength < raw.byteLength)) {
    pdfBytes = candidatePdf
  } else if (nativeFormat) {
    pdfBytes = raw
  } else {
    const fallbackPng = await encodeCanvas(canvas, 'image/png')
    if (!fallbackPng) throw new Error('Could not convert this image into a PDF-compatible format.')
    pdfBytes = fallbackPng
  }

  let archiveBytes = pdfBytes
  if (isAvifBytes(raw) && !resized) {
    archiveBytes = raw
  } else {
    const avif = await encodeCanvas(canvas, 'image/avif', AVIF_QUALITY)
    if (avif && avif.byteLength < archiveBytes.byteLength) {
      archiveBytes = avif
    }
  }

  return { pdfBytes, archiveBytes, hasAlpha }
}

/**
 * Compresses raw image bytes to AVIF for compact IndexedDB & /PieceInfo history storage.
 * Falls back to the original bytes if AVIF encoding is unsupported or not smaller.
 */
export async function compressToAvifArchive(bytes: Uint8Array, maxSide = DEFAULT_MAX_IMAGE_SIDE): Promise<Uint8Array> {
  if (!canUseCanvas() || isAvifBytes(bytes)) return bytes.slice()
  try {
    const source = new Blob([bytes.slice().buffer as ArrayBuffer], { type: blobMimeFromBytes(bytes) })
    const { canvas } = await decodeToCanvas(source, maxSide)
    const avif = await encodeCanvas(canvas, 'image/avif', AVIF_QUALITY)
    if (avif && avif.byteLength < bytes.byteLength) return avif
    return bytes.slice()
  } catch {
    return bytes.slice()
  }
}

/**
 * Ensures image bytes are in a PDF-native format (PNG or JPEG) before passing to Rust/WASM.
 * Transparently decodes AVIF/WebP history blobs back into JPEG (opaque) or PNG (transparent).
 */
export async function ensurePdfImageBytes(bytes: Uint8Array, maxSide = DEFAULT_MAX_IMAGE_SIDE): Promise<Uint8Array> {
  if (isPdfNativeImage(bytes)) return bytes.slice()
  if (!canUseCanvas()) {
    throw new Error('Cannot transcode non-PDF image format without browser canvas support.')
  }
  const source = new Blob([bytes.slice().buffer as ArrayBuffer], { type: blobMimeFromBytes(bytes) })
  const { canvas, hasAlpha } = await decodeToCanvas(source, maxSide)
  const encoded = hasAlpha
    ? await encodeCanvas(canvas, 'image/png')
    : await encodeCanvas(canvas, 'image/jpeg', JPEG_QUALITY)
  if (encoded) return encoded
  const fallback = await encodeCanvas(canvas, 'image/png')
  if (!fallback) throw new Error('Could not convert archived image to a PDF-compatible format.')
  return fallback
}
