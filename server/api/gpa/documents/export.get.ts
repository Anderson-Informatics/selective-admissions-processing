import * as XLSX from 'xlsx'
import { GpaDocumentRunModel } from '~~/server/models/GpaDocumentRun'
import { SubmissionModel } from '~~/server/models/Submission'
import { ApplicationModel } from '~~/server/models/Application'
import { recordDisclosure } from '~~/server/utils/disclosureAudit'

const STATUSES = new Set(['ready_for_calculation', 'incomplete', 'document_errors'])
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export default defineEventHandler(async (event) => {
  await connectDb()
  const user = await requireAuth(event)
  const { cycleId, status = '', assessment = '', search = '' } = getQuery(event) as Record<string, string>
  if (!cycleId) throw createError({ statusCode: 400, statusMessage: 'cycleId is required' })

  const filter: Record<string, unknown> = { cycleId, state: { $ne: 'stale' } }
  const selectedStatus = status || assessment
  if (STATUSES.has(selectedStatus)) filter['completion.estimatedStatus'] = selectedStatus
  const term = search.trim().slice(0, 100)
  if (term) {
    filter.$or = [
      { 'completion.studentName': { $regex: escapeRegex(term), $options: 'i' } },
      { 'extraction.studentName': { $regex: escapeRegex(term), $options: 'i' } },
      ...(/^\d+$/.test(term) ? [{ submissionIdInt: Number(term) }] : [])
    ]
  }

  const runs = await GpaDocumentRunModel.find(filter)
    .select('submissionId submissionIdInt applicationId state revision completion extraction issues updatedAt')
    .sort({ submissionId: 1, revision: -1 })
    .limit(20000)
    .lean()
  const latest = new Map<string, typeof runs[number]>()
  for (const run of runs) {
    if (!latest.has(run.submissionId)) latest.set(run.submissionId, run)
  }

  const submissionIds = [...latest.keys()]
  const [submissions, applications] = await Promise.all([
    SubmissionModel.find({ cycleId, submissionId: { $in: submissionIds } })
      .select('submissionId mappedFields.FullName mappedFields.FirstName mappedFields.LastName')
      .lean(),
    ApplicationModel.find({ _id: { $in: [...latest.values()].map(run => run.applicationId).filter(Boolean) } })
      .select('name')
      .lean()
  ])
  const submissionById = new Map(submissions.map(submission => [submission.submissionId, submission]))
  const applicationById = new Map(applications.map(application => [String(application._id), application.name]))

  const yearLabels = [...new Set(runs.flatMap(run => (run.completion?.yearSummaries || []).map(summary => summary.schoolYear)))].sort()
  const rows = [...latest.values()].map((run) => {
    const submission = submissionById.get(run.submissionId)
    const fields = (submission?.mappedFields || {}) as Record<string, unknown>
    const applicantName = typeof fields.FullName === 'string' && fields.FullName
      ? fields.FullName
      : [fields.FirstName, fields.LastName].filter(Boolean).join(' ')
    const completion = run.completion
    const summaries = new Map((completion?.yearSummaries || []).map(summary => [summary.schoolYear, summary]))
    const row: Record<string, unknown> = {
      'Submission ID': run.submissionIdInt || run.submissionId,
      'Application': applicationById.get(run.applicationId || '') || run.applicationId || '',
      'Applicant Name': applicantName,
      'Document Student Name': completion?.studentName || run.extraction?.studentName || '',
      'Estimated Completion Status': completion?.estimatedStatus || '',
      'Files Processed': completion?.filesProcessed ?? '',
      'Total Annual Grades Available %': completion?.totalAnnualGradesAvailable ?? '',
      'Total School-Year Coverage': completion?.totalYearsAvailable ?? '',
      'Required School-Year Coverage': completion?.requiredTotalYears ?? '',
      'Missing School Years': completion?.missingSchoolYears?.join('; ') || '',
      'Partial School Years': completion?.partialSchoolYears?.join('; ') || '',
      'Reasons': completion?.reasons?.join('; ') || '',
      'Issues': (run.issues || []).map(issue => `${issue.code}: ${issue.message}`).join('; '),
      'Source Files': (run.files || []).map(file => file.fileName).join('; '),
      'Provider': run.extraction?.provider || '',
      'Model': run.extraction?.model || '',
      'Revision': run.revision,
      'Processed At': run.updatedAt
    }
    for (const year of yearLabels) {
      const summary = summaries.get(year)
      row[`${year} Files`] = summary?.fileNames?.join('; ') || ''
      row[`${year} Grades Present`] = summary ? (summary.gradesPresent ? 'Yes' : 'No') : ''
      row[`${year} Name Match`] = summary ? (summary.nameMatch ? 'Yes' : 'No') : ''
      row[`${year} School Present`] = summary ? (summary.schoolPresent ? 'Yes' : 'No') : ''
      row[`${year} Annual Grades Available %`] = summary?.annualGradesAvailable ?? ''
      row[`${year} Expected Coverage %`] = summary == null ? '' : Math.round(summary.targetCoverage * 1000) / 10
    }
    return row
  })

  const worksheet = XLSX.utils.json_to_sheet(rows)
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, worksheet, 'GPA Documents')
  const content = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer

  await recordDisclosure({
    actor: user.email,
    action: 'pii_export',
    entityType: 'gpa_document_runs',
    entityId: cycleId,
    detail: { rows: rows.length, status: selectedStatus || 'all', search: term || null }
  })

  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  setResponseHeader(event, 'Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`gpa-documents-${cycleId}.xlsx`)}`)
  return content
})
