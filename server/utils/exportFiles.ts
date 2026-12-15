import { ExportFileModel } from '../models/ExportFile'

// PII exports expire rather than living forever inside job results.
const EXPORT_TTL_DAYS = 7

export async function persistJobExport(jobId: string | undefined, file: { name: string, base64: string }) {
  const doc = await ExportFileModel.create({
    jobId: jobId ?? '',
    name: file.name,
    data: Buffer.from(file.base64, 'base64'),
    expiresAt: new Date(Date.now() + EXPORT_TTL_DAYS * 24 * 60 * 60 * 1000)
  })
  return { name: file.name, exportFileId: String(doc._id), expiresAt: doc.expiresAt }
}

interface BinaryLike {
  buffer: Uint8Array
  position?: number
  value?: () => Uint8Array
}

// .lean() returns the raw BSON Binary for Buffer fields, which response
// layers stringify as UTF-8 instead of sending raw bytes.
export function toExportBuffer(value: unknown): Buffer | undefined {
  if (!value) return undefined
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value)
  const binary = value as BinaryLike
  if (typeof binary.value === 'function') {
    const bytes = binary.value()
    return bytes instanceof Uint8Array ? Buffer.from(bytes) : undefined
  }
  if (binary.buffer instanceof Uint8Array) {
    return Buffer.from(binary.buffer.subarray(0, binary.position ?? binary.buffer.length))
  }
  return undefined
}
