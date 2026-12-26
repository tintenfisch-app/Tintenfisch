import { describe, expect, it } from 'vitest'
import { detectAssetFormat } from '@/lib/historyCodec.ts'
import {
  isAvifBytes,
  isJpegBytes,
  isPdfNativeImage,
  isPngBytes,
  isWebpBytes,
  prepareImportedImage,
} from '@/services/imageCompressor.ts'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
const AVIF = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])

describe('imageCompressor', () => {
  it('sniffs PNG, JPEG, WebP, and AVIF magic bytes accurately', () => {
    expect(isPngBytes(PNG)).toBe(true)
    expect(isJpegBytes(JPEG)).toBe(true)
    expect(isWebpBytes(WEBP)).toBe(true)
    expect(isAvifBytes(AVIF)).toBe(true)

    expect(isPdfNativeImage(PNG)).toBe(true)
    expect(isPdfNativeImage(JPEG)).toBe(true)
    expect(isPdfNativeImage(AVIF)).toBe(false)
    expect(isPdfNativeImage(WEBP)).toBe(false)
  })

  it('recognizes AVIF format for History asset downloads', () => {
    expect(detectAssetFormat(AVIF)).toEqual({ ext: 'avif', mime: 'image/avif' })
  })

  it('falls back safely in environments without canvas support', async () => {
    const file = new File([JPEG], 'photo.jpg', { type: 'image/jpeg' })
    const prepared = await prepareImportedImage(file)
    expect(prepared.pdfBytes).toEqual(JPEG)
    expect(prepared.archiveBytes).toEqual(JPEG)
  })
})
