import { ApplicationModel } from '../../models/Application'
import { CycleModel } from '../../models/Cycle'
import { GpaRecordModel } from '../../models/GpaRecord'
import { MetadataModel } from '../../models/Metadata'
import { ReviewModel } from '../../models/Review'
import { SubmissionModel } from '../../models/Submission'
import { ehsCurrentHsAdmissionsRoster } from './ehsCurrentHsAdmissions'
import { unlinkedHsptReport } from './unlinkedHspt'
import type { ReportContext, ReportDefinition, ReportGpaRecord, ReportReview } from './types'

export const REPORTS: ReportDefinition[] = [ehsCurrentHsAdmissionsRoster, unlinkedHsptReport]

export function getReport(key: string): ReportDefinition | undefined {
  return REPORTS.find(report => report.key === key)
}

export function reportsForApplication(applicationName: string): ReportDefinition[] {
  return REPORTS.filter(report => new RegExp(report.applicationNamePattern, 'i').test(applicationName || ''))
}

export async function loadReportContext(cycleId: string, applicationId: string): Promise<ReportContext> {
  const [submissions, gpaRecords, reviews, labels, cycle] = await Promise.all([
    SubmissionModel.find({ cycleId, applicationId })
      .select('submissionId submissionIdInt applicationId status labelIds hsptResultId mappedFields')
      .lean(),
    GpaRecordModel.find({ cycleId, applicationId })
      .select('submissionId resolvedCumulativeGpa resolvedSource')
      .lean(),
    ReviewModel.find({ cycleId, applicationId })
      .select('submissionId stageName status completedAt mappedData')
      .lean(),
    MetadataModel.find({ type: 'label' }).select('externalId name').lean(),
    CycleModel.findById(cycleId).select('year name examScheduling').lean()
  ])

  const gpaBySubmission = new Map<string, ReportGpaRecord>(
    gpaRecords.map(record => [record.submissionId, {
      resolvedCumulativeGpa: record.resolvedCumulativeGpa,
      resolvedSource: record.resolvedSource
    }])
  )
  const reviewsBySubmission = new Map<string, ReportReview[]>()
  for (const review of reviews) {
    const list = reviewsBySubmission.get(review.submissionId) || []
    list.push(review)
    reviewsBySubmission.set(review.submissionId, list)
  }
  return {
    submissions,
    gpaRecords: gpaBySubmission,
    reviewsBySubmission,
    labels,
    cycle: (cycle || {}) as ReportContext['cycle']
  }
}

export async function loadReportRows(key: string, cycleId: string, applicationId: string) {
  const report = getReport(key)
  if (!report) throw createError({ statusCode: 404, statusMessage: 'Unknown report.' })
  const application = await ApplicationModel.findOne({ _id: applicationId, cycleId }).select('name').lean()
  if (!application) throw createError({ statusCode: 404, statusMessage: 'Application not found in this cycle.' })
  if (!new RegExp(report.applicationNamePattern, 'i').test(application.name)) {
    throw createError({ statusCode: 400, statusMessage: 'This report is not available for the selected application.' })
  }
  const ctx = await loadReportContext(cycleId, applicationId)
  return { report, application, rows: report.buildRows(ctx) }
}
