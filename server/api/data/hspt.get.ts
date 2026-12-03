import { Readable } from 'node:stream'
import type { Submission } from '../../models/Submission'
import { HSPTResultModel } from '../../models/HSPTResult'
import { SubmissionModel } from '../../models/Submission'
import { csvCell, notWithdrawnFilter, parseDataFormat, parseDataPagination, requireDataKey } from '../../utils/dataApi'
import { recordDisclosure } from '../../utils/disclosureAudit'

const hsptFields = ['submissionId', 'submissionIdInt', 'student_number', 'hspt_taken'] as const
const selection = 'submissionId submissionIdInt cycleId mappedFields.StudentNumber'
const dpscdFilter = () => ({ ...notWithdrawnFilter(), 'mappedFields.DPSCD': /^yes$/i })
type HsptSubmission = Pick<Submission, 'submissionId' | 'submissionIdInt' | 'cycleId' | 'mappedFields'>

async function mapHspt(submissions: HsptSubmission[]) {
  const linked = new Set<string>()
  if (submissions.length) {
    const results = await HSPTResultModel.find({
      linkedSubmissionId: { $in: submissions.map(submission => submission.submissionId) },
      status: 'linked'
    }).select('linkedSubmissionId cycleId').lean()
    for (const result of results) {
      if (result.linkedSubmissionId) linked.add(`${result.cycleId}|${result.linkedSubmissionId}`)
    }
  }

  return submissions.map(submission => ({
    submissionId: submission.submissionId,
    submissionIdInt: submission.submissionIdInt ?? null,
    student_number: submission.mappedFields?.StudentNumber ?? null,
    hspt_taken: linked.has(`${submission.cycleId}|${submission.submissionId}`)
  }))
}

async function* csvRows() {
  yield `${hsptFields.join(',')}\r\n`
  const cursor = SubmissionModel.find(dpscdFilter()).select(selection).sort({ _id: 1 }).lean().cursor()
  let batch: HsptSubmission[] = []
  async function* flush() {
    for (const row of await mapHspt(batch)) {
      yield `${hsptFields.map(field => csvCell(row[field])).join(',')}\r\n`
    }
    batch = []
  }
  try {
    for await (const submission of cursor) {
      batch.push(submission)
      if (batch.length >= 250) yield* flush()
    }
    if (batch.length) yield* flush()
  } finally {
    await cursor.close()
  }
}

export default defineEventHandler(async (event) => {
  requireDataKey(event)

  const query = getQuery(event)
  const format = parseDataFormat(query)
  if (format === 'csv') {
    await connectDb()
    await recordDisclosure({
      actor: 'data-api',
      action: 'data_api_disclosure',
      entityType: 'hspt',
      entityId: 'all',
      detail: { format: 'csv' }
    })
    setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setHeader(event, 'Content-Disposition', 'attachment; filename="hspt.csv"')
    setHeader(event, 'Cache-Control', 'no-store')
    return sendStream(event, Readable.from(csvRows()))
  }

  const { page, limit } = parseDataPagination(query)
  await connectDb()
  const filter = dpscdFilter()
  const [submissions, total] = await Promise.all([
    SubmissionModel.find(filter)
      .select(selection)
      .sort({ _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SubmissionModel.countDocuments(filter)
  ])

  await recordDisclosure({
    actor: 'data-api',
    action: 'data_api_disclosure',
    entityType: 'hspt',
    entityId: 'all',
    detail: { format: 'json', page, limit, total }
  })

  return {
    hspt: await mapHspt(submissions),
    total,
    page,
    limit
  }
})
