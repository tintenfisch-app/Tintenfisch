import { BACKGROUND_MAX_IMAGE_SIDE, prepareImportedImage } from '@/services/imageCompressor.ts'

const MAX_RASTER_SIDE = BACKGROUND_MAX_IMAGE_SIDE

export interface PreparedBackgroundImage {
  name: string
  bytes: Uint8Array
  previewUrl: string
}

/**
 * Prepare a user-uploaded background image for WASM embedding.
 * PNG and JPEG pass straight through untouched.
 * WebP and SVG (including gradients, patterns, masks, and embedded images) are rasterized
 * cleanly to high-DPI PNG in the browser via canvas so the Rust/WASM engine stays lean.
 */
export async function prepareBackgroundImage(file: File): Promise<PreparedBackgroundImage> {
  const mime = file.type.toLowerCase()
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const isPng = mime === 'image/png' || ext === 'png'
  const isJpeg = mime === 'image/jpeg' || ext === 'jpg' || ext === 'jpeg'
  const isWebp = mime === 'image/webp' || ext === 'webp'
  const isAvif = mime === 'image/avif' || ext === 'avif'
  const isSvg = mime === 'image/svg+xml' || ext === 'svg'

  if (isPng || isJpeg || isWebp || isAvif) {
    const prepared = await prepareImportedImage(file, { maxSide: MAX_RASTER_SIDE })
    const previewMime = isPng || prepared.hasAlpha ? 'image/png' : 'image/jpeg'
    const previewUrl = await createThumbnailUrl(new Blob([prepared.pdfBytes.buffer as ArrayBuffer], { type: previewMime }))
    const baseName = file.name.replace(/\.[^.]+$/, '')
    const extOut = prepared.hasAlpha ? 'png' : 'jpg'
    return { name: isPng || isJpeg ? file.name : `${baseName}.${extOut}`, bytes: prepared.pdfBytes, previewUrl }
  }

  if (isSvg) {
    const sourceBlob = new Blob([await file.text()], { type: 'image/svg+xml;charset=utf-8' })
    const pngBytes = await rasterizeToPng(sourceBlob, true)
    const previewUrl = await createThumbnailUrl(new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' }))
    const baseName = file.name.replace(/\.[^.]+$/, '')
    return { name: `${baseName}.png`, bytes: pngBytes, previewUrl }
  }

  throw new Error('Supported background formats are PNG, JPEG, WebP, AVIF, and SVG.')
}

async function rasterizeToPng(blob: Blob, isSvg: boolean): Promise<Uint8Array> {
  const url = URL.createObjectURL(blob)
  try {
    const img = await loadImage(url)
    let width = img.naturalWidth || (isSvg ? 1240 : 0)
    let height = img.naturalHeight || (isSvg ? 1754 : 0)
    if (width <= 0 || height <= 0) throw new Error('Could not determine image dimensions.')

    // Upscale tiny SVGs for crisp print quality while bounding huge rasters
    if (isSvg && Math.max(width, height) < 1600) {
      const factor = 1600 / Math.max(width, height)
      width = Math.round(width * factor)
      height = Math.round(height * factor)
    }
    if (Math.max(width, height) > MAX_RASTER_SIDE) {
      const factor = MAX_RASTER_SIDE / Math.max(width, height)
      width = Math.round(width * factor)
      height = Math.round(height * factor)
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable.')
    ctx.drawImage(img, 0, 0, width, height)

    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!pngBlob) throw new Error('Failed to encode background image as PNG.')
    return new Uint8Array(await pngBlob.arrayBuffer())
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function createThumbnailUrl(blob: Blob): Promise<string> {
  const url = URL.createObjectURL(blob)
  try {
    const img = await loadImage(url)
    const maxDim = 220
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || maxDim, img.naturalHeight || maxDim))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale))
    canvas.height = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.72)
  } catch {
    return ''
  } finally {
    URL.revokeObjectURL(url)
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not decode the selected image file.'))
    img.src = src
  })
}
