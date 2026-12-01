import { createHash } from 'node:crypto'
import { FormEntryModel } from '../models/FormEntry'
import { downloadSubmittableFile, fetchEntryFileDownloadUrl, type SubmittableClientConfig } from './submittable'
import type { GpaDocumentFileRef, GpaDocumentIssue } from '../models/GpaDocumentRun'
import type { GpaDocumentsPolicy } from './gpaDocumentPolicy'

// ---------------------------------------------------------------------------
// GPA document file discovery, validation and bounded download.
// Upload fields live on raw FormEntry.fieldData entries as:
//   { formFieldId, fieldType: 'file_upload', files: [{ fileId, fileName, type, fileSizeBytes }] }
// ---------------------------------------------------------------------------

export interface StagedFile extends GpaDocumentFileRef {
  bytes: Buffer
  contentType: string
  mediaKind: 'pdf' | 'image' | 'unsupported'
}

const MIME_BY_KIND: Record<'pdf' | 'image', RegExp> = {
  pdf: /^application\/pdf$/i,
  image: /^image\/(jpeg|png)$/i
}

function fileKind(fileName: string, contentType: string | null, declaredType?: string): 'pdf' | 'image' | 'unsupported' {
  const name = fileName.toLowerCase()
  if (contentType && MIME_BY_KIND.pdf.test(contentType)) return 'pdf'
  if (contentType && MIME_BY_KIND.image.test(contentType)) return 'image'
  if (name.endsWith('.pdf')) return 'pdf'
  if (/\.(jpe?g|png)$/.test(name)) return 'image'
  if (declaredType === 'image' && !contentType) return 'image'
  return 'unsupported'
}

function checkSignature(bytes: Buffer, kind: 'pdf' | 'image'): boolean {
  if (kind === 'pdf') return bytes.length > 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-'
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return true // PNG
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return true // JPEG
  return false
}

/** Finds upload-field files on a submission's entries, restricted to configured field IDs. */
export function discoverGpaFiles(fieldDataEntries: { entryId: string, fieldData: unknown[] }[], uploadFieldIds: string[]): { refs: GpaDocumentFileRef[], issues: GpaDocumentIssue[] } {
  const allowed = new Set(uploadFieldIds)
  const refs: GpaDocumentFileRef[] = []
  const issues: GpaDocumentIssue[] = []
  const seenNames = new Set<string>() // parents sometimes upload the same file twice; count it once
  for (const entry of fieldDataEntries) {
    for (const field of entry.fieldData || []) {
      const f = field as Record<string, unknown>
      const formFieldId = typeof f.formFieldId === 'string' ? f.formFieldId : ''
      if (allowed.size && !allowed.has(formFieldId)) continue
      if (f.fieldType !== 'file_upload' && !Array.isArray(f.files)) continue
      for (const file of (f.files as unknown[]) || []) {
        const fileObj = file as Record<string, unknown>
        const fileId = typeof fileObj.fileId === 'string' ? fileObj.fileId : ''
        if (!fileId) {
          issues.push({ code: 'FILE_MISSING_ID', severity: 'warning', stage: 'discovery', scope: 'both', retryable: false, message: `Upload field ${formFieldId} has a file without a fileId` })
          continue
        }
        const fileName = String(fileObj.fileName || fileId)
        const nameKey = fileName.trim().toLowerCase()
        if (seenNames.has(nameKey)) {
          issues.push({ code: 'DUPLICATE_FILE', severity: 'info', stage: 'discovery', scope: 'both', retryable: false, message: `${fileName} was uploaded more than once; counting it once`, fileId })
          continue
        }
        seenNames.add(nameKey)
        refs.push({
          entryId: entry.entryId,
          fileId,
          formFieldId,
          fileName,
          fileType: typeof fileObj.type === 'string' ? fileObj.type : undefined,
          fileSizeBytes: typeof fileObj.fileSizeBytes === 'number' ? fileObj.fileSizeBytes : undefined
        })
      }
    }
  }
  return { refs, issues }
}

export async function loadGpaFileRefs(cycleId: string, submissionId: string, uploadFieldIds: string[]) {
  const entries = await FormEntryModel.find({ cycleId, submissionId }).select('entryId fieldData').lean()
  return discoverGpaFiles(entries as { entryId: string, fieldData: unknown[] }[], uploadFieldIds)
}

/** Downloads and validates a single file against policy bounds. Errors become issues, never silent skips. */
export async function stageFile(
  ref: GpaDocumentFileRef,
  policy: GpaDocumentsPolicy,
  clientConfig?: SubmittableClientConfig
): Promise<{ staged?: StagedFile, issues: GpaDocumentIssue[] }> {
  const issues: GpaDocumentIssue[] = []
  if (typeof ref.fileSizeBytes === 'number' && ref.fileSizeBytes > policy.maxFileBytes) {
    issues.push({ code: 'FILE_TOO_LARGE', severity: 'blocking', stage: 'download', scope: 'both', retryable: false, message: `${ref.fileName} exceeds the ${Math.round(policy.maxFileBytes / 1048576)} MiB file limit`, fileId: ref.fileId })
    return { issues }
  }
  let url: string
  try {
    url = await fetchEntryFileDownloadUrl(ref.entryId, ref.fileId, clientConfig)
  } catch (error) {
    issues.push({ code: 'FILE_URL_ERROR', severity: 'blocking', stage: 'download', scope: 'both', retryable: true, message: `Could not resolve download URL for ${ref.fileName}: ${(error as Error).message}`, fileId: ref.fileId })
    return { issues }
  }
  let download: Awaited<ReturnType<typeof downloadSubmittableFile>>
  try {
    download = await downloadSubmittableFile(url, { maxBytes: policy.maxFileBytes })
  } catch (error) {
    issues.push({ code: 'FILE_DOWNLOAD_ERROR', severity: 'blocking', stage: 'download', scope: 'both', retryable: true, message: `Download failed for ${ref.fileName}: ${(error as Error).message}`, fileId: ref.fileId })
    return { issues }
  }
  if (download.truncated) {
    issues.push({ code: 'FILE_TOO_LARGE', severity: 'blocking', stage: 'download', scope: 'both', retryable: false, message: `${ref.fileName} exceeded the download size limit`, fileId: ref.fileId })
    return { issues }
  }
  const kind = fileKind(ref.fileName, download.contentType, ref.fileType)
  if (kind === 'unsupported') {
    issues.push({ code: 'FILE_FORMAT_UNSUPPORTED', severity: 'blocking', stage: 'validation', scope: 'both', retryable: false, message: `${ref.fileName} is not a supported format (PDF, JPEG, PNG)`, fileId: ref.fileId })
    return { issues }
  }
  if (!checkSignature(download.bytes, kind)) {
    issues.push({ code: 'FILE_CORRUPT', severity: 'blocking', stage: 'validation', scope: 'both', retryable: false, message: `${ref.fileName} failed signature validation for ${kind.toUpperCase()}`, fileId: ref.fileId })
    return { issues }
  }
  const staged: StagedFile = {
    ...ref,
    bytes: download.bytes,
    contentType: download.contentType || (kind === 'pdf' ? 'application/pdf' : 'image/jpeg'),
    mediaKind: kind,
    sha256: createHash('sha256').update(download.bytes).digest('hex')
  }
  return { staged, issues }
}
