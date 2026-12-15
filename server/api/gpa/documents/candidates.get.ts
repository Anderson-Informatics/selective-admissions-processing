import { ApplicationModel } from '~~/server/models/Application'
import { SubmissionModel } from '~~/server/models/Submission'
import { FormEntryModel } from '~~/server/models/FormEntry'
import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'
import { getGpaDocumentsPolicy, type GpaDocumentsPolicy } from '~~/server/utils/gpaDocumentPolicy'
import { resolveGpaDocumentLabelIds } from '~~/server/utils/gpaDocumentRun'
import { isWithdrawnSubmission } from '~~/server/utils/submissionStatus'

// ---------------------------------------------------------------------------
// Eligible-submission listing for the GPA documents "Candidates" tab.
// Mirrors the job-side scoping in processGpaDocumentsForSubmission:
// application enabled + configured fields, include label present, exclude
// label absent, at least one file discovered.
// ---------------------------------------------------------------------------

interface CandidateRow {
  submissionId: string
  submissionIdInt?: number
  applicationId: string
  applicationName: string
  studentName: string
  eligible: boolean
  reasons: string[]
  fileCount: number
  hasIncludeLabel: boolean
  hasExcludeLabel: boolean
  gpaStatus?: string
  latestRun?: { state: string, assessment?: string, revision: number, coreGpa?: number | null, updatedAt?: Date }
}

export default defineEventHandler(async (event) => {
  await connectDb()
  await requireAuth(event)

  const { cycleId, search = '' } = getQuery(event) as Record<string, string>
  if (!cycleId) throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })

  const applications = await ApplicationModel.find({ cycleId }).select('name scoring').lean()
  const policies = new Map<string, { policy: GpaDocumentsPolicy, name: string }>()
  const allFieldIds = new Set<string>()
  for (const app of applications) {
    const policy = getGpaDocumentsPolicy(app.scoring)
    policies.set(String(app._id), { policy, name: app.name })
    for (const id of policy.uploadFieldIds) allFieldIds.add(id)
  }

  // Resolve each distinct label-pattern pair once (patterns are usually shared).
  const labelResolutions = new Map<string, Awaited<ReturnType<typeof resolveGpaDocumentLabelIds>>>()
  for (const { policy } of policies.values()) {
    const key = `${policy.includeLabelPattern}${policy.excludeLabelPattern}`
    if (!labelResolutions.has(key)) labelResolutions.set(key, await resolveGpaDocumentLabelIds(policy))
  }
  const labelsFor = (policy: GpaDocumentsPolicy) => labelResolutions.get(`${policy.includeLabelPattern}${policy.excludeLabelPattern}`)!

  const submissions = await SubmissionModel.find({ cycleId })
    .select('submissionId submissionIdInt applicationId labelIds mappedFields.FullName mappedFields.FirstName mappedFields.LastName status gpaStatus')
    .lean()
  const active = submissions.filter(s => !isWithdrawnSubmission(s))

  // File counts per submission, restricted to the union of configured upload fields.
  const fileCounts = new Map<string, number>()
  if (allFieldIds.size) {
    const grouped = await FormEntryModel.aggregate([
      { $match: { cycleId } },
      { $unwind: '$fieldData' },
      { $match: { 'fieldData.formFieldId': { $in: [...allFieldIds] } } },
      { $unwind: { path: '$fieldData.files', preserveNullAndEmptyArrays: false } },
      { $group: { _id: { submissionId: '$submissionId', fieldId: '$fieldData.formFieldId' }, count: { $sum: 1 } } }
    ])
    for (const row of grouped) fileCounts.set(`${row._id.submissionId}|${row._id.fieldId}`, row.count)
  }

  // Latest run per submission.
  const latestRuns = new Map<string, { state: string, assessment?: string, revision: number, coreGpa?: number | null, updatedAt?: Date }>()
  const runRows = await GpaDocumentRunModel.aggregate([
    { $match: { cycleId } },
    { $sort: { revision: -1 } },
    { $group: { _id: '$submissionId', state: { $first: '$state' }, revision: { $first: '$revision' }, assessment: { $first: '$assessment.outcome' }, results: { $first: '$results' }, updatedAt: { $first: '$updatedAt' } } }
  ])
  for (const row of runRows) {
    const core = (row.results || []).find((r: { scope: string }) => r.scope === 'core')
    latestRuns.set(row._id, { state: row.state, assessment: row.assessment, revision: row.revision, coreGpa: core?.value ?? null, updatedAt: row.updatedAt })
  }

  const records: CandidateRow[] = []
  for (const submission of active) {
    const entry = policies.get(String(submission.applicationId))
    const policy = entry?.policy
    const reasons: string[] = []
    const labelIds = (submission.labelIds || []) as string[]
    let hasIncludeLabel = true
    let hasExcludeLabel = false

    if (!policy?.enabled) reasons.push('not configured')
    else if (!policy.uploadFieldIds.length) reasons.push('no upload fields configured')

    if (policy?.enabled) {
      const labels = labelsFor(policy)
      if (!labels.includeLabelId) {
        hasIncludeLabel = false
        reasons.push('required include label could not be resolved')
      } else if (!labelIds.includes(labels.includeLabelId)) {
        hasIncludeLabel = false
        reasons.push(`missing label (${labels.includeLabelName || policy.includeLabelPattern})`)
      }
      if (labels.excludeLabelId && labelIds.includes(labels.excludeLabelId)) {
        hasExcludeLabel = true
        reasons.push(`excluded by label (${labels.excludeLabelName || policy.excludeLabelPattern})`)
      }
    }

    const fileCount = [...new Set(policy?.uploadFieldIds || [])].reduce((sum, fieldId) => sum + (fileCounts.get(`${submission.submissionId}|${fieldId}`) || 0), 0)
    if (policy?.enabled && policy.uploadFieldIds.length && !fileCount) reasons.push('no files')

    const fields = (submission.mappedFields || {}) as Record<string, unknown>
    const studentName = typeof fields.FullName === 'string' && fields.FullName
      ? fields.FullName
      : [fields.FirstName, fields.LastName].filter(Boolean).join(' ')

    records.push({
      submissionId: submission.submissionId,
      submissionIdInt: submission.submissionIdInt,
      applicationId: String(submission.applicationId || ''),
      applicationName: entry?.name || '',
      studentName,
      eligible: reasons.length === 0,
      reasons,
      fileCount,
      hasIncludeLabel,
      hasExcludeLabel,
      gpaStatus: submission.gpaStatus,
      latestRun: latestRuns.get(submission.submissionId)
    })
  }

  const term = search.trim().toLowerCase().slice(0, 100)
  const filtered = term
    ? records.filter(r => r.studentName.toLowerCase().includes(term) || String(r.submissionIdInt || '').includes(term) || r.submissionId.includes(term))
    : records
  filtered.sort((a, b) => a.studentName.localeCompare(b.studentName))

  return {
    records: filtered,
    total: filtered.length,
    eligible: filtered.filter(r => r.eligible).length
  }
})
