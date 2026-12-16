import { MetadataModel } from '../models/Metadata'
import { ApplicationModel } from '../models/Application'
import { SubmissionModel } from '../models/Submission'
import { GpaDocumentRunModel, type GpaDocumentRun, type GpaDocumentIssue, type GpaDocumentCompletion, type GpaDocumentFileRef } from '../models/GpaDocumentRun'
import { loadGpaFileRefs, stageFile, type StagedFile } from './gpaDocumentFiles'
import { assessGpaDocumentCompleteness, type ApplicantIdentity } from './gpaDocumentCompleteness'
import { expectedSchoolYearRules, getGpaDocumentsPolicy, POLICY_VERSION, type GpaDocumentsPolicy } from './gpaDocumentPolicy'
import { providerFromRuntimeConfig, type DocumentExtraction, type GpaExtractionProvider } from './gpaDocumentExtraction'
import { recordDisclosure } from './disclosureAudit'
import { isWithdrawnSubmission } from './submissionStatus'
import type { SubmittableClientConfig } from './submittable'

// ---------------------------------------------------------------------------
// Per-submission GPA document completeness orchestration.
// discover → download (bounded) → audit → extract coverage → assess → persist.
// Writes advisory completeness evidence to GpaDocumentRun only. Never changes
// official GPA records, completion, scores, routing, messages, or write-back.
// ---------------------------------------------------------------------------

export async function resolveGpaDocumentLabelIds(policy: GpaDocumentsPolicy) {
  const [include, exclude] = await Promise.all([
    MetadataModel.findOne({ type: 'label', name: { $regex: policy.includeLabelPattern, $options: 'i' } }).select('externalId name').lean(),
    MetadataModel.findOne({ type: 'label', name: { $regex: policy.excludeLabelPattern, $options: 'i' } }).select('externalId name').lean()
  ])
  return { includeLabelId: include?.externalId, excludeLabelId: exclude?.externalId, includeLabelName: include?.name, excludeLabelName: exclude?.name }
}

function applicantIdentity(mappedFields: Record<string, unknown>): ApplicantIdentity {
  return {
    firstName: typeof mappedFields.FirstName === 'string' ? mappedFields.FirstName : undefined,
    lastName: typeof mappedFields.LastName === 'string' ? mappedFields.LastName : undefined,
    fullName: typeof mappedFields.FullName === 'string' ? mappedFields.FullName : undefined
  }
}

async function mapLimit<T, R>(limit: number, items: T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index]!)
    }
  }))
  return results
}

export interface ProcessGpaDocumentsOptions {
  cycleId: string
  submissionId: string
  jobId?: string
  dryRun?: boolean
  provider?: GpaExtractionProvider
  submittable?: SubmittableClientConfig
}

export interface ProcessGpaDocumentsResult {
  submissionId: string
  state: GpaDocumentRun['state'] | 'skipped' | 'dry_run'
  completion?: GpaDocumentCompletion
  runId?: string
  issues: number
  skippedReason?: string
}

export async function processGpaDocumentsForSubmission(options: ProcessGpaDocumentsOptions): Promise<ProcessGpaDocumentsResult> {
  const submission = await SubmissionModel.findOne({ cycleId: options.cycleId, submissionId: options.submissionId }).lean()
  if (!submission) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'submission not found' }
  if (isWithdrawnSubmission(submission)) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'withdrawn' }

  const application = await ApplicationModel.findById(submission.applicationId).select('rounds scoring').lean()
  const policy = getGpaDocumentsPolicy(application?.scoring)
  if (!policy.enabled) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'gpaDocuments disabled for application' }
  if (!policy.uploadFieldIds.length) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'no upload fields configured' }

  const labels = await resolveGpaDocumentLabelIds(policy)
  const labelIds = (submission.labelIds || []) as string[]
  if (!labels.includeLabelId) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'required include label could not be resolved' }
  if (!labelIds.includes(labels.includeLabelId)) {
    return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: `missing required label (${labels.includeLabelName || policy.includeLabelPattern})` }
  }
  if (labels.excludeLabelId && labelIds.includes(labels.excludeLabelId)) {
    return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: `excluded by label (${labels.excludeLabelName || policy.excludeLabelPattern})` }
  }

  const { refs, issues: discoveryIssues } = await loadGpaFileRefs(options.cycleId, options.submissionId, policy.uploadFieldIds)
  if (!refs.length) {
    return { submissionId: options.submissionId, state: 'skipped', issues: discoveryIssues.length, skippedReason: 'no files on configured upload fields' }
  }

  const issues: GpaDocumentIssue[] = [...discoveryIssues]
  const stagedFiles: StagedFile[] = []
  const persistedRefs: GpaDocumentFileRef[] = []
  let totalBytes = 0

  for (const ref of refs) {
    const { staged, issues: fileIssues } = await stageFile(ref, policy, options.submittable)
    issues.push(...fileIssues)
    if (!staged) continue
    if (totalBytes + staged.bytes.length > policy.maxBytesPerStudent) {
      issues.push({ code: 'STUDENT_BYTES_EXCEEDED', severity: 'blocking', stage: 'download', scope: 'both', retryable: false, message: 'Combined document size exceeds the per-student limit' })
      break
    }
    totalBytes += staged.bytes.length
    stagedFiles.push(staged)
    persistedRefs.push({ ...ref, sha256: staged.sha256 })
  }

  if (options.dryRun) {
    return { submissionId: options.submissionId, state: 'dry_run', issues: issues.length }
  }

  const provider = options.provider || providerFromRuntimeConfig()
  // Audit before disclosure: the audit write must succeed before the
  // document leaves our boundary, per FERPA §99.32.
  for (const staged of stagedFiles) {
    await recordDisclosure({
      actor: options.jobId ? `job:${options.jobId}` : 'system:gpa-documents',
      action: 'gpa_document_disclosure',
      entityType: 'submission',
      entityId: submission.submissionId,
      detail: { fileId: staged.fileId, fileName: staged.fileName, provider: provider.name, purpose: 'gpa_document_completeness' }
    })
  }

  const expectedSchoolYears = expectedSchoolYearRules(policy).map(rule => rule.schoolYear)
  const extractionResults = await mapLimit(2, stagedFiles, async (staged) => {
    try {
      return await provider.extract(staged, { expectedSchoolYears })
    } catch (error) {
      return { error: error as Error }
    } finally {
      staged.bytes = Buffer.alloc(0) // drop raw bytes immediately after use
    }
  })

  const extractions: { fileId: string, fileName: string, extraction: DocumentExtraction }[] = []
  let modelUsed: string | undefined
  extractionResults.forEach((result, index) => {
    const staged = stagedFiles[index]!
    if ('error' in result) {
      issues.push({ code: 'EXTRACTION_ERROR', severity: 'blocking', stage: 'extraction', scope: 'both', retryable: true, message: `Extraction failed for ${staged.fileName}: ${result.error.message}`, fileId: staged.fileId })
      return
    }
    modelUsed ||= result.model
    extractions.push({ fileId: staged.fileId, fileName: staged.fileName, extraction: result.extraction })
  })

  const output = assessGpaDocumentCompleteness({
    extractions,
    applicant: applicantIdentity(submission.mappedFields || {}),
    policy,
    issues
  })
  issues.push(...output.issues)

  const prior = await GpaDocumentRunModel.findOne({ cycleId: options.cycleId, submissionId: options.submissionId }).sort({ revision: -1 }).lean()
  const revision = (prior?.revision || 0) + 1
  const schoolName = extractions.map(item => item.extraction.schoolName).find(Boolean)

  const run = await GpaDocumentRunModel.create({
    cycleId: options.cycleId,
    submissionId: options.submissionId,
    submissionIdInt: submission.submissionIdInt,
    applicationId: String(submission.applicationId || ''),
    state: 'analyzed',
    completion: output.completion,
    revision,
    files: refs.map(ref => persistedRefs.find(staged => staged.fileId === ref.fileId && staged.entryId === ref.entryId) || ref),
    issues,
    extraction: {
      provider: provider.name,
      model: modelUsed,
      studentName: output.completion.studentName,
      schoolName,
      legible: extractions.length ? extractions.every(item => item.extraction.legible !== false) : undefined,
      completedAt: extractions.length ? new Date() : undefined
    },
    policyVersion: POLICY_VERSION,
    jobId: options.jobId,
    attempts: (prior?.attempts || 0) + 1
  })

  await GpaDocumentRunModel.updateMany({ cycleId: options.cycleId, submissionId: options.submissionId, revision: { $lt: revision }, state: { $nin: ['stale', 'processing', 'error'] } }, { $set: { state: 'stale' } })

  return { submissionId: options.submissionId, state: 'analyzed', completion: output.completion, runId: String(run._id), issues: issues.length }
}
