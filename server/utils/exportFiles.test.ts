import { describe, expect, it } from 'vitest'
import mongoose from 'mongoose'
import { toExportBuffer } from './exportFiles'

const { Binary } = mongoose.mongo

describe('toExportBuffer', () => {
  const payload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xef, 0x05, 0xbd])

  it('returns real Buffers unchanged', () => {
    const result = toExportBuffer(payload)
    expect(Buffer.isBuffer(result)).toBe(true)
    expect(result).toEqual(payload)
  })

  it('converts Uint8Array input', () => {
    const result = toExportBuffer(new Uint8Array(payload))
    expect(Buffer.isBuffer(result)).toBe(true)
    expect(result).toEqual(payload)
  })

  it('converts BSON Binary from .lean() queries', () => {
    const binary = new Binary(new Uint8Array(payload), Binary.SUBTYPE_DEFAULT)
    const result = toExportBuffer(binary)
    expect(Buffer.isBuffer(result)).toBe(true)
    expect(result).toEqual(payload)
  })

  it('returns undefined for other values', () => {
    expect(toExportBuffer(undefined)).toBeUndefined()
    expect(toExportBuffer(null)).toBeUndefined()
    expect(toExportBuffer('not-binary')).toBeUndefined()
    expect(toExportBuffer({ buffer: 'nope' })).toBeUndefined()
  })
})
