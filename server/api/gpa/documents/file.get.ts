import { fetchEntryFileDownloadUrl, downloadSubmittableFile } from '~~/server/utils/submittable'
import { recordDisclosure } from '~~/server/utils/disclosureAudit'

export default defineEventHandler(async (event) => {
  await connectDb()
  const user = await requireAuth(event)
  const { entryId, fileId, submissionId } = getQuery(event) as Record<string, string>
  if (!entryId || !fileId) throw createError({ statusCode: 400, statusMessage: 'entryId and fileId are required' })

  // Audit the view before the document is fetched, per FERPA §99.32.
  await recordDisclosure({
    actor: `user:${user.email}`,
    action: 'gpa_document_disclosure',
    entityType: 'submission',
    entityId: submissionId || 'unknown',
    detail: { entryId, fileId, purpose: 'staff_preview' }
  })

  const url = await fetchEntryFileDownloadUrl(entryId, fileId)
  const { bytes, contentType } = await downloadSubmittableFile(url, { maxBytes: 25 * 1024 * 1024 })
  setResponseHeader(event, 'Content-Type', contentType || 'application/octet-stream')
  setResponseHeader(event, 'Content-Disposition', 'inline')
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return bytes
})
