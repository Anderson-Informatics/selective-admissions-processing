import { MetadataModel } from '../models/Metadata'
import { ApplicationModel } from '../models/Application'
import { SubmissionModel } from '../models/Submission'
import { GpaRecordModel } from '../models/GpaRecord'
import { GpaDocumentRunModel, type GpaDocumentRun, type GpaDocumentIssue } from '../models/GpaDocumentRun'
import { loadGpaFileRefs, stageFile } from './gpaDocumentFiles'
import { calculateGpaDocument, canAutoAccept, type ApplicantIdentity } from './gpaDocumentCalculation'
import { getGpaDocumentsPolicy, POLICY_VERSION, type GpaDocumentsPolicy } from './gpaDocumentPolicy'
import { providerFromRuntimeConfig, type GpaExtractionProvider } from './gpaDocumentExtraction'
import { recordDisclosure } from './disclosureAudit'
import { isWithdrawnSubmission } from './submissionStatus'
import { resolveSubmissionRound } from './cycleRounds'
import type { SubmittableClientConfig } from './submittable'

// ---------------------------------------------------------------------------
// Per-submission GPA document processing orchestration.
// discover → download (bounded) → audit → extract → calculate → persist.
// Writes a GpaDocumentRun; on acceptance writes GpaRecord.files so the
// existing resolveGpa/refresh machinery picks the source up. Never performs
// routing moves, messages, or Submittable write-back.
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
  runId?: string
  issues: number
  coreGpa?: number | null
  coverageYears?: number
  skippedReason?: string
}

export async function processGpaDocumentsForSubmission(options: ProcessGpaDocumentsOptions): Promise<ProcessGpaDocumentsResult> {
  const submission = await SubmissionModel.findOne({ cycleId: options.cycleId, submissionId: options.submissionId }).lean()
  if (!submission) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'submission not found' }
  if (isWithdrawnSubmission(submission)) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'withdrawn' }

  const application = await ApplicationModel.findById(submission.applicationId).select('rounds scoring').lean()
  const policy = getGpaDocumentsPolicy(application?.scoring)
  if (!policy.enabled) return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: 'gpaDocuments disabled for application' }

  const labels = await resolveGpaDocumentLabelIds(policy)
  const labelIds = (submission.labelIds || []) as string[]
  if (labels.includeLabelId && !labelIds.includes(labels.includeLabelId)) {
    return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: `missing required label (${labels.includeLabelName || policy.includeLabelPattern})` }
  }
  if (labels.excludeLabelId && labelIds.includes(labels.excludeLabelId)) {
    return { submissionId: options.submissionId, state: 'skipped', issues: 0, skippedReason: `excluded by label (${labels.excludeLabelName || policy.excludeLabelPattern})` }
  }

  const { refs, issues: discoveryIssues } = await loadGpaFileRefs(options.cycleId, options.submissionId, policy.uploadFieldIds)
  if (!refs.length) {
    return { submissionId: options.submissionId, state: 'skipped', issues: discoveryIssues.length, skippedReason: 'no files on configured upload fields' }
  }

  const provider = options.provider || providerFromRuntimeConfig()
  const issues: GpaDocumentIssue[] = [...discoveryIssues]
  const extractions: { fileId: string, extraction: Awaited<ReturnType<GpaExtractionProvider['extract']>>['extraction'] }[] = []
  const stagedRefs = []
  let totalBytes = 0
  let modelUsed: string | undefined

  for (const ref of refs) {
    const { staged, issues: fileIssues } = await stageFile(ref, policy, options.submittable)
    issues.push(...fileIssues)
    if (!staged) continue
    totalBytes += staged.bytes.length
    stagedRefs.push({ ...ref, sha256: staged.sha256 })
    if (totalBytes > policy.maxBytesPerStudent) {
      issues.push({ code: 'STUDENT_BYTES_EXCEEDED', severity: 'blocking', stage: 'download', scope: 'both', retryable: false, message: 'Combined document size exceeds the per-student limit' })
      break
    }
    if (options.dryRun) continue
    // Audit before disclosure: the audit write must succeed before the
    // document leaves our boundary, per FERPA §99.32.
    await recordDisclosure({
      actor: options.jobId ? `job:${options.jobId}` : 'system:gpa-documents',
      action: 'gpa_document_disclosure',
      entityType: 'submission',
      entityId: submission.submissionId,
      detail: { fileId: ref.fileId, fileName: ref.fileName, provider: provider.name, purpose: 'gpa_extraction' }
    })
    try {
      const result = await provider.extract(staged)
      modelUsed = result.model
      extractions.push({ fileId: ref.fileId, extraction: result.extraction })
    } catch (error) {
      issues.push({ code: 'EXTRACTION_ERROR', severity: 'blocking', stage: 'extraction', scope: 'both', retryable: true, message: `Extraction failed for ${ref.fileName}: ${(error as Error).message}`, fileId: ref.fileId })
    }
    staged.bytes = Buffer.alloc(0) // drop raw bytes immediately after use
  }

  const round = resolveSubmissionRound(submission, application?.rounds || [])
  const output = calculateGpaDocument({
    extractions,
    applicant: applicantIdentity(submission.mappedFields || {}),
    roundKey: round.key,
    policy
  })
  issues.push(...output.issues)

  const core = output.results.find(r => r.scope === 'core')
  const blocking = issues.some(i => i.severity === 'blocking')
  const autoAccepted = canAutoAccept(output, policy)
  let state: GpaDocumentRun['state'] = 'proposed'
  if (autoAccepted) state = 'accepted'
  else if (blocking || !extractions.length) state = 'needs_review'

  if (options.dryRun) {
    return { submissionId: options.submissionId, state: 'dry_run', issues: issues.length, coreGpa: core?.value, coverageYears: core?.coverageYears }
  }

  const prior = await GpaDocumentRunModel.findOne({ cycleId: options.cycleId, submissionId: options.submissionId }).sort({ revision: -1 }).lean()
  const revision = (prior?.revision || 0) + 1
  if (prior) await GpaDocumentRunModel.updateMany({ cycleId: options.cycleId, submissionId: options.submissionId, state: { $in: ['proposed', 'accepted', 'needs_review'] } }, { $set: { state: 'stale' } })

  const run = await GpaDocumentRunModel.create({
    cycleId: options.cycleId,
    submissionId: options.submissionId,
    submissionIdInt: submission.submissionIdInt,
    applicationId: String(submission.applicationId || ''),
    state,
    revision,
    files: stagedRefs,
    issues,
    extraction: {
      provider: provider.name,
      model: modelUsed,
      studentName: output.identity.studentName,
      schoolName: output.identity.schoolName,
      gradeLevel: output.identity.gradeLevel,
      documentType: output.identity.documentType,
      legible: output.identity.legible,
      completedAt: extractions.length ? new Date() : undefined
    },
    printedGpas: output.printedGpas,
    courses: output.courses,
    results: output.results,
    policyVersion: POLICY_VERSION,
    jobId: options.jobId,
    attempts: (prior?.attempts || 0) + 1
  })

  if (state === 'accepted' && core?.value != null) {
    await GpaRecordModel.updateOne(
      { cycleId: options.cycleId, submissionId: options.submissionId },
      {
        $setOnInsert: { cycleId: options.cycleId, submissionId: options.submissionId },
        $set: {
          files: {
            runId: String(run._id),
            revision,
            cumulativeGpa: core.value,
            method: core.method,
            scope: 'core',
            complete: true,
            multiplier: 1,
            acceptedAt: new Date(),
            acceptedBy: 'auto-accept'
          }
        }
      },
      { upsert: true }
    )
  }

  return { submissionId: options.submissionId, state, runId: String(run._id), issues: issues.length, coreGpa: core?.value, coverageYears: core?.coverageYears }
}
