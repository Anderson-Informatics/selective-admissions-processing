import JSON5 from 'json5'
import * as XLSX from 'xlsx'
import type { AnyBulkWriteOperation } from 'mongoose'
import type { JobProgress } from '../models/Job'
import { GpaRecordModel, type GpaRecord, type DpscdGpa, type OptInGpa, type OptInGpaEntry } from '../models/GpaRecord'
import { ApplicationModel } from '../models/Application'
import { selectDpscdSnapshot } from './dpscdSnapshots'
import { GpaUploadModel } from '../models/GpaUpload'
import { MetadataModel } from '../models/Metadata'
import { SubmissionModel } from '../models/Submission'
import { fetchSubmissionsForProject, type SubmittableClientConfig } from './submittable'
import { mapWithConcurrency } from './concurrency'
import { clearGpaRecordsForSubmissions } from './withdrawnGpa'
import { loadGpaImportScope } from './gpaImportScope'
import { isWithdrawnSubmission } from './submissionStatus'

type ProgressFn = (update: Partial<JobProgress>) => Promise<void>

export const MAX_ISSUE_MESSAGES = 200

// ---------------------------------------------------------------------------
// Submission labels / Opt-In resolution
// ---------------------------------------------------------------------------

export async function resolveOptInLabelId(): Promise<string | undefined> {
  const label = await MetadataModel.findOne({
    type: 'label',
    name: { $regex: /^\s*opt[-\s]?in\s*$/i }
  }).select('externalId name').lean()
  return label?.externalId
}

export async function syncSubmissionLabels(
  cycleId: string,
  setProgress?: ProgressFn,
  clientConfig?: SubmittableClientConfig
): Promise<number> {
  const projectIds = await SubmissionModel.distinct('projectId', { cycleId })
  if (!projectIds.length) return 0

  const labelsBySubmissionId = new Map<string, string[]>()
  await mapWithConcurrency(projectIds, 3, async (projectId, index) => {
    const submissions = await fetchSubmissionsForProject(projectId, clientConfig)
    for (const submission of submissions) {
      if (submission.labels) labelsBySubmissionId.set(submission.submissionId, submission.labels)
    }
    await setProgress?.({
      phase: 'syncing_labels',
      processed: index + 1,
      total: projectIds.length,
      message: `Synced labels for ${index + 1} / ${projectIds.length} projects`
    })
  })

  const ops = [...labelsBySubmissionId].map(([submissionId, labelIds]) => ({
    updateOne: {
      filter: { cycleId, submissionId },
      update: { $set: { labelIds } }
    }
  }))
  for (let i = 0; i < ops.length; i += 500) {
    await SubmissionModel.bulkWrite(ops.slice(i, i + 500))
  }
  return ops.length
}

// ---------------------------------------------------------------------------
// DPSCD payload ingestion
// ---------------------------------------------------------------------------

export function parseDpscdBody(raw: string): { cycleId?: string, records: Record<string, unknown>[] } {
  const trimmed = (raw || '').trim()
  if (!trimmed) return { records: [] }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const normalized = trimmed
      .replace(/\bNone\b/g, 'null')
      .replace(/\bTrue\b/g, 'true')
      .replace(/\bFalse\b/g, 'false')
      .replace(/\bnan\b|\bNaN\b/g, 'null')
    parsed = JSON5.parse(normalized)
  }

  if (Array.isArray(parsed)) {
    return { records: parsed as Record<string, unknown>[] }
  }
  const envelope = parsed as { cycleId?: unknown, records?: unknown[] } | null
  if (!envelope || !Array.isArray(envelope.records)) {
    throw createError({ statusCode: 400, statusMessage: 'Body must be an array of records or an object with a records array' })
  }
  return { cycleId: envelope.cycleId == null ? undefined : String(envelope.cycleId), records: envelope.records as Record<string, unknown>[] }
}

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

const INT_FIELD_KEYS = new Set(['studentNumber', 'submissionIdInt', 'quartersAvailable', 'gradeLevel', 'schoolNumber'])

const DPSCD_FIELD_MAP: Record<string, string> = {
  submissionid: 'submissionId',
  submissionidint: 'submissionIdInt',
  studentnumber: 'studentNumber',
  studentname: 'studentName',
  schoolnumber: 'schoolNumber',
  middleschoolnumber: 'schoolNumber',
  schoolname: 'schoolName',
  quartersavailable: 'quartersAvailable',
  gpacumulative: 'cumulativeGpa',
  cumulativegpa: 'cumulativeGpa',
  gpastatus: 'gpaStatus',
  latestgradelevel: 'gradeLevel',
  gradelevel: 'gradeLevel'
}

const DPSCD_DATE_FIELD_MAP: Record<string, 'dob' | 'minimumEntryDate' | 'latestExitDate'> = {
  dob: 'dob',
  minimumentrydate: 'minimumEntryDate',
  latestexitdate: 'latestExitDate'
}

export function toInt(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const n = Number(value)
  if (!Number.isFinite(n)) return undefined
  return Math.round(n)
}

export function toFloat(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function toDate(value: unknown): Date | undefined {
  if (value == null || value === '') return undefined
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date
}

interface NormalizedDpscdRecord {
  snapshots?: DpscdGpa['snapshots']
  submissionId?: string
  submissionIdInt?: number
  studentNumber?: number
  studentName?: string
  dob?: Date
  schoolNumber?: number
  schoolName?: string
  gradeLevel?: number
  minimumEntryDate?: Date
  latestExitDate?: Date
  quartersAvailable?: number
  cumulativeGpa?: number
  gpaStatus?: string
  extra: Record<string, unknown>
}

export function normalizeDpscdRecord(raw: Record<string, unknown>): NormalizedDpscdRecord {
  const out: NormalizedDpscdRecord = { extra: {} }
  for (const [key, value] of Object.entries(raw || {})) {
    const normalized = normalizeKey(key)
    const snapshotField = /^(gpa|gpastatus|quartersavailable|quartersgr[678])(r1|all)$/.exec(normalized)
    if (snapshotField) {
      const name = snapshotField[1]!
      const suffix = snapshotField[2] as 'r1' | 'all'
      const snapshot = (out.snapshots ??= {})[suffix] ??= {}
      if (name === 'gpastatus') snapshot.gpaStatus = value == null ? undefined : String(value).trim()
      else if (name === 'gpa') {
        const gpa = toFloat(value)
        if (value != null && value !== '' && (gpa == null || gpa < 0 || gpa > 4.3)) throw new Error(`${key}: GPA must be between 0 and 4.3`)
        snapshot.cumulativeGpa = gpa
      } else {
        const quarters = toFloat(value)
        if (value != null && value !== '' && (quarters == null || !Number.isInteger(quarters) || quarters < 0)) throw new Error(`${key}: quarters must be a nonnegative integer`)
        if (name === 'quartersavailable') snapshot.quartersAvailable = quarters
        else if (quarters != null) (snapshot.quartersByGrade ??= {})[name.slice(-1)] = quarters
      }
      continue
    }
    const field = DPSCD_FIELD_MAP[normalized]
    if (field === 'submissionId') {
      out.submissionId = value == null ? undefined : String(value).trim() || undefined
    } else if (field && INT_FIELD_KEYS.has(field)) {
      out[field as 'studentNumber'] = toInt(value)
    } else if (field === 'cumulativeGpa') {
      out.cumulativeGpa = toFloat(value)
    } else if (field) {
      out[field as 'gpaStatus'] = value == null ? undefined : String(value).trim() || undefined
    } else {
      const dateField = DPSCD_DATE_FIELD_MAP[normalized]
      if (dateField) out[dateField] = toDate(value)
      else out.extra[key] = value
    }
  }
  return out
}

export function parseGradeEntering(value: unknown): number | undefined {
  const match = /(\d+)/.exec(String(value ?? ''))
  return match ? Number(match[1]) : undefined
}

export interface SubmissionEntry {
  submissionId: string
  submissionIdInt?: number
  studentNumber: string
  applicationId: string
  completedAt?: Date
  gradeEntering?: number
}

export interface SubmissionLookup {
  bySubmissionId: Map<string, SubmissionEntry>
  bySubmissionIdInt: Map<number, SubmissionEntry>
  byStudentNumber: Map<string, SubmissionEntry[]>
  withdrawnBySubmissionId: Map<string, SubmissionEntry>
  withdrawnBySubmissionIdInt: Map<number, SubmissionEntry>
  withdrawnByStudentNumber: Map<string, SubmissionEntry[]>
  withdrawnSubmissionIds: string[]
}

export async function loadSubmissionLookup(cycleId: string): Promise<SubmissionLookup> {
  const submissions = await SubmissionModel.find({ cycleId })
    .select('submissionId submissionIdInt status mappedFields.StudentNumber mappedFields.GradeEntering applicationId completedAt')
    .lean()
  const lookup: SubmissionLookup = {
    bySubmissionId: new Map(),
    bySubmissionIdInt: new Map(),
    byStudentNumber: new Map(),
    withdrawnBySubmissionId: new Map(),
    withdrawnBySubmissionIdInt: new Map(),
    withdrawnByStudentNumber: new Map(),
    withdrawnSubmissionIds: []
  }
  for (const sub of submissions) {
    const mapped = (sub.mappedFields || {}) as Record<string, unknown>
    const entry = {
      submissionId: sub.submissionId,
      submissionIdInt: sub.submissionIdInt,
      applicationId: String(sub.applicationId),
      completedAt: sub.completedAt,
      studentNumber: String(mapped.StudentNumber ?? '').trim(),
      gradeEntering: parseGradeEntering(mapped.GradeEntering)
    }
    if (isWithdrawnSubmission(sub)) {
      lookup.withdrawnSubmissionIds.push(sub.submissionId)
      lookup.withdrawnBySubmissionId.set(sub.submissionId, entry)
      if (sub.submissionIdInt != null) lookup.withdrawnBySubmissionIdInt.set(sub.submissionIdInt, entry)
      if (entry.studentNumber) {
        const matches = lookup.withdrawnByStudentNumber.get(entry.studentNumber) || []
        matches.push(entry)
        lookup.withdrawnByStudentNumber.set(entry.studentNumber, matches)
      }
      continue
    }
    lookup.bySubmissionId.set(sub.submissionId, entry)
    if (sub.submissionIdInt != null) lookup.bySubmissionIdInt.set(sub.submissionIdInt, entry)
    if (entry.studentNumber) {
      const matches = lookup.byStudentNumber.get(entry.studentNumber) || []
      matches.push(entry)
      lookup.byStudentNumber.set(entry.studentNumber, matches)
    }
  }
  return lookup
}

function dpscdWithdrawnMatches(record: NormalizedDpscdRecord, lookup: SubmissionLookup): SubmissionEntry[] {
  if (record.submissionId && lookup.withdrawnBySubmissionId.has(record.submissionId)) {
    return [lookup.withdrawnBySubmissionId.get(record.submissionId)!]
  }
  if (record.submissionIdInt != null && lookup.withdrawnBySubmissionIdInt.has(record.submissionIdInt)) {
    return [lookup.withdrawnBySubmissionIdInt.get(record.submissionIdInt)!]
  }
  if (record.studentNumber != null) {
    return lookup.withdrawnByStudentNumber.get(String(record.studentNumber)) || []
  }
  return []
}

export interface DpscdImportResult {
  dryRun?: boolean
  matchedSubmissions?: number
  previewTruncated?: boolean
  preview?: Array<{ submissionId: string, round?: string, snapshot?: string, cumulativeGpa?: number, quartersAvailable?: number, issue?: string }>
  processed: number
  matched: number
  inserted: number
  updated: number
  unmatched: number
  skippedWithdrawn: number
  skippedIneligible?: number
  clearedWithdrawn?: number
  wouldClearWithdrawn?: number
  warnings: string[]
  errors: string[]
}

export async function importDpscdGpaRecords(
  uploadId: string,
  jobId: string,
  setProgress: ProgressFn,
  dryRun = false
): Promise<DpscdImportResult> {
  const upload = await GpaUploadModel.findOne({ _id: uploadId, source: 'dpscd', status: 'importing' })
  if (!upload) throw new Error('Staged DPSCD GPA import is unavailable')

  const records = upload.records || []
  const result: DpscdImportResult = { ...(dryRun ? { dryRun: true, preview: [] } : {}), processed: 0, matched: 0, inserted: 0, updated: 0, unmatched: 0, skippedWithdrawn: 0, warnings: [], errors: [] }

  try {
    await setProgress({ phase: 'matching', total: records.length, processed: 0, percent: 0, message: `Normalizing ${records.length} DPSCD records` })
    const [lookup, importScope] = await Promise.all([loadSubmissionLookup(upload.cycleId), loadGpaImportScope(upload.cycleId)])
    const hasSnapshots = records.some(raw => raw && Object.keys(raw).some(key => /^(gpa|gpastatus|quartersavailable|quartersgr[678])(r1|all)$/.test(normalizeKey(key))))
    const applications = hasSnapshots ? await ApplicationModel.find({ cycleId: upload.cycleId }).select('rounds').lean() : []
    const roundsByApplication = new Map(applications.map(application => [String(application._id), application.rounds || []]))
    const seenStudents = new Set<number>()
    const importedAt = new Date()
    const operations: AnyBulkWriteOperation<GpaRecord>[] = []

    for (let i = 0; i < records.length; i++) {
      const raw = records[i]
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        result.errors.push(`Record ${i + 1}: not an object`)
        continue
      }
      let record: NormalizedDpscdRecord
      try {
        record = normalizeDpscdRecord(raw)
      } catch (error) {
        result.errors.push(`Record ${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (record.snapshots && record.studentNumber != null) {
        if (seenStudents.has(record.studentNumber)) {
          result.errors.push(`Record ${i + 1}: duplicate studentNumber ${record.studentNumber}`)
          continue
        }
        seenStudents.add(record.studentNumber)
      }
      for (const [suffix, snapshot] of Object.entries(record.snapshots || {})) {
        const complete = snapshot.cumulativeGpa != null && snapshot.quartersAvailable != null && snapshot.quartersAvailable >= 6
        if (snapshot.gpaStatus && (snapshot.gpaStatus.toLowerCase() === 'complete') !== complete) result.warnings.push(`Record ${i + 1}: ${suffix} source status disagrees with GPA/quarter completeness`)
        const grades = snapshot.quartersByGrade
        if (grades && Object.keys(grades).length === 3 && snapshot.quartersAvailable !== Object.values(grades).reduce((sum, quarters) => sum + quarters, 0)) {
          result.warnings.push(`Record ${i + 1}: ${suffix} grade quarters do not sum to quartersAvailable`)
        }
      }

      let matches: SubmissionEntry[] = []
      if (record.submissionId && lookup.bySubmissionId.has(record.submissionId)) {
        matches = [lookup.bySubmissionId.get(record.submissionId)!]
      } else if (record.submissionIdInt != null && lookup.bySubmissionIdInt.has(record.submissionIdInt)) {
        matches = [lookup.bySubmissionIdInt.get(record.submissionIdInt)!]
      } else if (record.studentNumber != null) {
        matches = lookup.byStudentNumber.get(String(record.studentNumber)) || []
      }

      const ineligibleMatches = matches.filter(match => importScope.get(match.applicationId) === 'hs_upload')
      if (ineligibleMatches.length) {
        result.skippedIneligible = (result.skippedIneligible || 0) + ineligibleMatches.length
        if (result.warnings.length < MAX_ISSUE_MESSAGES) {
          result.warnings.push(`Record ${i + 1}: skipped ${ineligibleMatches.length} submission${ineligibleMatches.length === 1 ? '' : 's'} in an HS-upload application`)
        }
        matches = matches.filter(match => importScope.get(match.applicationId) !== 'hs_upload')
      }

      const withdrawnMatches = dpscdWithdrawnMatches(record, lookup)
      if (withdrawnMatches.length) {
        result.skippedWithdrawn += withdrawnMatches.length
        if (result.warnings.length < MAX_ISSUE_MESSAGES) {
          result.warnings.push(`Record ${i + 1}: skipped ${withdrawnMatches.length} withdrawn submission${withdrawnMatches.length === 1 ? '' : 's'}`)
        }
      }

      if (!matches.length) {
        if (!withdrawnMatches.length && !ineligibleMatches.length) {
          result.unmatched += 1
          if (result.errors.length < MAX_ISSUE_MESSAGES) {
            result.errors.push(`Record ${i + 1}: no submission in cycle matched submissionId=${record.submissionId || '—'}, submissionIdInt=${record.submissionIdInt ?? '—'}, studentNumber=${record.studentNumber ?? '—'}`)
          }
        }
        continue
      }

      result.matched += 1
      result.matchedSubmissions = (result.matchedSubmissions || 0) + matches.length
      if (dryRun && result.matchedSubmissions > MAX_ISSUE_MESSAGES) result.previewTruncated = true

      for (const match of matches) {
        const selected = selectDpscdSnapshot(record, match, roundsByApplication.get(match.applicationId) || [])!
        if (result.preview && result.preview.length < MAX_ISSUE_MESSAGES) result.preview.push({ submissionId: match.submissionId, round: selected.selectedRound, snapshot: selected.selectedSnapshot, cumulativeGpa: selected.cumulativeGpa, quartersAvailable: selected.quartersAvailable, issue: selected.selectionIssue })
        if (selected.selectionIssue) result.warnings.push(`Record ${i + 1} (${match.submissionId}): ${selected.selectionIssue}`)
        if (record.studentNumber != null && match.studentNumber && String(record.studentNumber) !== match.studentNumber) {
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`Record ${i + 1} (${match.submissionId}): student number ${record.studentNumber} differs from application value ${match.studentNumber}`)
          }
        }
        if (record.cumulativeGpa != null && (record.cumulativeGpa < 0 || record.cumulativeGpa > 5)) {
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`Record ${i + 1} (${match.submissionId}): cumulativeGpa ${record.cumulativeGpa} outside expected 0–5 range`)
          }
        }
        if (record.quartersAvailable != null && record.quartersAvailable < 0) {
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`Record ${i + 1} (${match.submissionId}): negative quartersAvailable ${record.quartersAvailable}`)
          }
        }

        operations.push({
          updateOne: {
            filter: { cycleId: upload.cycleId, submissionId: match.submissionId },
            update: {
              $set: {
                submissionIdInt: record.submissionIdInt ?? match.submissionIdInt,
                dpscd: {
                  importSource: 'dpscd_api',
                  studentNumber: record.studentNumber,
                  snapshots: record.snapshots,
                  selectedSnapshot: selected.selectedSnapshot,
                  selectedRound: selected.selectedRound,
                  selectionIssue: selected.selectionIssue,
                  quartersAvailable: selected.quartersAvailable,
                  cumulativeGpa: selected.cumulativeGpa,
                  gpaStatus: selected.gpaStatus,
                  studentName: record.studentName,
                  dob: record.dob,
                  schoolNumber: record.schoolNumber,
                  schoolName: record.schoolName,
                  gradeLevel: record.gradeLevel,
                  minimumEntryDate: record.minimumEntryDate,
                  latestExitDate: record.latestExitDate,
                  importJobId: jobId,
                  importedAt,
                  extra: record.extra
                }
              },
              $setOnInsert: { cycleId: upload.cycleId, submissionId: match.submissionId }
            },
            upsert: true
          }
        })
      }
    }

    await setProgress({ phase: dryRun ? 'previewing' : 'writing', total: operations.length, processed: 0, message: `${dryRun ? 'Previewing' : 'Writing'} ${operations.length} GPA records` })
    for (let i = 0; i < operations.length; i += 500) {
      const batch = operations.slice(i, i + 500)
      if (!dryRun) {
        const written = await GpaRecordModel.bulkWrite(batch)
        result.inserted += written.upsertedCount
        result.updated += written.modifiedCount
      }
      await setProgress({ processed: Math.min(i + 500, operations.length) })
    }
    result.processed = records.length
    if (dryRun) {
      result.wouldClearWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, lookup.withdrawnSubmissionIds, true)
    } else {
      result.clearedWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, lookup.withdrawnSubmissionIds)
    }

    await GpaUploadModel.findByIdAndUpdate(upload._id, {
      $set: { status: 'completed', result: { ...result, errors: result.errors.slice(0, MAX_ISSUE_MESSAGES), warnings: result.warnings.slice(0, MAX_ISSUE_MESSAGES) }, records: [], error: undefined }
    })
    await setProgress({ phase: 'completed', processed: records.length, total: records.length, percent: 100, message: `DPSCD GPA import complete: ${result.matched} matched, ${result.unmatched} unmatched` })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await GpaUploadModel.findByIdAndUpdate(upload._id, { $set: { status: 'failed', error: message } })
    throw error
  }
}

// ---------------------------------------------------------------------------
// Opt-In XLSX ingestion
// ---------------------------------------------------------------------------

export interface OptInRow {
  rowNumber: number
  submissionIdInt?: number
  studentName: string
  firstName: string
  lastName: string
  dob?: Date
  enrolledMinTerms: 'yes' | 'no' | ''
  enrolledMinTermsFlag: boolean
  termsEnrolled?: number
  cumulativeGpa?: number
}

export interface OptInFile {
  fileName: string
  schoolName: string
  rows: OptInRow[]
  errors: string[]
}

function normalizeOptInSchoolKey(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function optInEntryKey(entry: Pick<OptInGpaEntry, 'schoolName' | 'schoolKey' | 'sourceFile'>): string {
  return normalizeOptInSchoolKey(entry.schoolKey || entry.schoolName || entry.sourceFile)
}

function optInEntriesFromRecord(optIn?: OptInGpa | null): OptInGpaEntry[] {
  if (!optIn) return []
  const entries = optIn.entries?.length ? optIn.entries : [optIn]
  return entries.map(entry => ({ ...entry, schoolKey: optInEntryKey(entry) }))
}

function entryWeight(entry: OptInGpaEntry): number {
  return typeof entry.termsEnrolled === 'number' && entry.termsEnrolled > 0 ? entry.termsEnrolled : 1
}

function roundGpa(value: number): number {
  return Math.round(value * 10000) / 10000
}

function latestOptInEntry(entries: OptInGpaEntry[]): OptInGpaEntry {
  return [...entries].sort((a, b) => new Date(b.importedAt || 0).getTime() - new Date(a.importedAt || 0).getTime())[0]!
}

export function buildOptInRecord(entries: OptInGpaEntry[]): OptInGpa | undefined {
  if (!entries.length) return undefined
  const deduped = new Map<string, OptInGpaEntry>()
  for (const entry of entries) {
    const schoolKey = optInEntryKey(entry)
    deduped.set(schoolKey, { ...entry, schoolKey })
  }
  const schoolEntries = [...deduped.values()]
  const latest = latestOptInEntry(schoolEntries)
  const schoolNames = [...new Set(schoolEntries.map(entry => entry.schoolName).filter(Boolean))]
  const multipleSchools = schoolEntries.length > 1
  const gpaEntries = schoolEntries.filter(entry => typeof entry.cumulativeGpa === 'number' && Number.isFinite(entry.cumulativeGpa))
  const weighted = gpaEntries.reduce((sum, entry) => sum + entry.cumulativeGpa! * entryWeight(entry), 0)
  const weights = gpaEntries.reduce((sum, entry) => sum + entryWeight(entry), 0)
  const knownTerms = schoolEntries.reduce((sum, entry) => sum + (typeof entry.termsEnrolled === 'number' && entry.termsEnrolled > 0 ? entry.termsEnrolled : 0), 0)

  return {
    studentName: latest.studentName,
    firstName: latest.firstName,
    lastName: latest.lastName,
    dob: latest.dob,
    enrolledMinTerms: multipleSchools ? 'no' : latest.enrolledMinTerms,
    enrolledMinTermsFlag: multipleSchools ? false : latest.enrolledMinTermsFlag,
    termsEnrolled: multipleSchools ? (knownTerms || undefined) : latest.termsEnrolled,
    cumulativeGpa: weights ? roundGpa(weighted / weights) : undefined,
    schoolName: multipleSchools ? 'Multiple schools' : latest.schoolName,
    schoolKey: multipleSchools ? undefined : latest.schoolKey,
    sourceFile: multipleSchools ? 'Multiple files' : latest.sourceFile,
    uploadId: latest.uploadId,
    importedAt: latest.importedAt,
    entries: schoolEntries,
    schoolNames,
    multipleSchools
  }
}

function optInEntryFromRow(row: OptInRow, file: OptInFile, uploadId: string, importedAt: Date): OptInGpaEntry {
  return {
    studentName: row.studentName || `${row.firstName} ${row.lastName}`.trim(),
    firstName: row.firstName,
    lastName: row.lastName,
    dob: row.dob,
    enrolledMinTerms: row.enrolledMinTerms,
    enrolledMinTermsFlag: row.enrolledMinTermsFlag,
    termsEnrolled: row.termsEnrolled,
    cumulativeGpa: row.cumulativeGpa,
    schoolName: file.schoolName,
    schoolKey: normalizeOptInSchoolKey(file.schoolName || file.fileName),
    sourceFile: file.fileName,
    uploadId,
    importedAt
  }
}

const OPTIN_COLUMNS = {
  submissionId: /submission\s*id/i,
  studentName: /student\s*name/i,
  firstName: /first\s*name/i,
  lastName: /last\s*name/i,
  dob: /date\s*of\s*birth|dob/i,
  enrolled: /enrolled.*(3\s*semesters|4\s*trimesters)/i,
  terms: /how\s*many\s*terms/i,
  gpa: /cumulative.*gpa/i
}

function excelSerialToDate(serial: number): Date | undefined {
  if (!Number.isFinite(serial) || serial <= 0) return undefined
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function parseDobCell(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value === 'number') return excelSerialToDate(value)
  if (value == null) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  if (/^\d+(\.\d+)?$/.test(text)) return excelSerialToDate(Number(text))
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const row = rows[i] || []
    if (row.some(cell => OPTIN_COLUMNS.submissionId.test(String(cell ?? '')))) return i
  }
  return -1
}

export function parseOptInXlsx(fileName: string, content: Buffer): OptInFile {
  const workbook = XLSX.read(content, { type: 'buffer', cellDates: true })
  const file: OptInFile = { fileName, schoolName: '', rows: [], errors: [] }
  const sheet = workbook.Sheets[workbook.SheetNames[0]!]
  if (!sheet) {
    file.errors.push(`${fileName}: no worksheets found`)
    return file
  }

  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' })
  for (const row of grid) {
    for (const cell of row) {
      const text = String(cell ?? '').trim()
      const match = /^school\s*name\s*:\s*(.+)$/i.exec(text)
      if (match) file.schoolName = match[1]!.trim()
    }
  }

  const headerIndex = findHeaderRow(grid)
  if (headerIndex < 0) {
    file.errors.push(`${fileName}: could not find a header row containing SubmissionID`)
    return file
  }

  const headers = (grid[headerIndex] || []).map(cell => String(cell ?? ''))
  const columnIndex = (pattern: RegExp) => headers.findIndex(header => pattern.test(header))
  const col = {
    submissionId: columnIndex(OPTIN_COLUMNS.submissionId),
    studentName: columnIndex(OPTIN_COLUMNS.studentName),
    firstName: columnIndex(OPTIN_COLUMNS.firstName),
    lastName: columnIndex(OPTIN_COLUMNS.lastName),
    dob: columnIndex(OPTIN_COLUMNS.dob),
    enrolled: columnIndex(OPTIN_COLUMNS.enrolled),
    terms: columnIndex(OPTIN_COLUMNS.terms),
    gpa: columnIndex(OPTIN_COLUMNS.gpa)
  }
  if (col.submissionId < 0 || col.gpa < 0) {
    file.errors.push(`${fileName}: missing required SubmissionID or GPA column`)
    return file
  }

  const cellText = (row: unknown[], index: number) => (index >= 0 ? String(row[index] ?? '').trim() : '')
  const cellNum = (row: unknown[], index: number) => (index >= 0 ? toFloat(row[index]) : undefined)

  for (let i = headerIndex + 1; i < grid.length; i++) {
    const row = grid[i] || []
    const submissionIdInt = col.submissionId >= 0 ? toInt(row[col.submissionId]) : undefined
    const studentName = cellText(row, col.studentName)
    const firstName = cellText(row, col.firstName)
    const lastName = cellText(row, col.lastName)
    if (submissionIdInt == null && !studentName && !firstName && !lastName) continue

    const enrolledRaw = cellText(row, col.enrolled).toLowerCase()
    const enrolledMinTerms = enrolledRaw === 'yes' ? 'yes' : enrolledRaw === 'no' ? 'no' : ''
    file.rows.push({
      rowNumber: i + 1,
      submissionIdInt,
      studentName,
      firstName,
      lastName,
      dob: col.dob >= 0 ? parseDobCell(row[col.dob]) : undefined,
      enrolledMinTerms: enrolledMinTerms as 'yes' | 'no' | '',
      enrolledMinTermsFlag: enrolledMinTerms === 'yes',
      termsEnrolled: cellNum(row, col.terms),
      cumulativeGpa: cellNum(row, col.gpa)
    })
  }

  return file
}

export type OptInRowStatus = 'matched' | 'missing_optin_label' | 'unmatched' | 'invalid_gpa' | 'not_enrolled'

export interface OptInPreviewRow {
  file: string
  row: number
  submissionIdInt?: number
  studentName: string
  submissionName?: string
  cumulativeGpa?: number
  status: OptInRowStatus
  warnings: string[]
}

export interface OptInPreview {
  files: number
  processed: number
  matched: number
  missingOptInLabel: number
  unmatched: number
  invalidGpa: number
  notEnrolled: number
  skippedWithdrawn: number
  wouldClearWithdrawn: number
  optInMissingFromFile: number
  multiSchoolSubmissions: number
  optInLabelResolved: boolean
  rows: OptInPreviewRow[]
  errors: string[]
}

interface OptInMatchContext {
  optInLabelId?: string
  byInt: Map<number, { submissionId: string, fullName: string, hasOptIn: boolean }>
  withdrawnByInt: Map<number, { submissionId: string, fullName: string }>
  withdrawnSubmissionIds: string[]
}

async function loadOptInMatchContext(
  cycleId: string,
  setProgress: ProgressFn,
  clientConfig?: SubmittableClientConfig
): Promise<OptInMatchContext> {
  const missingLabels = await SubmissionModel.countDocuments({ cycleId, labelIds: { $exists: false } })
  if (missingLabels > 0) {
    await setProgress({ phase: 'syncing_labels', message: 'Backfilling submission labels from Submittable' })
    await syncSubmissionLabels(cycleId, setProgress, clientConfig)
  }

  const [optInLabelId, submissions] = await Promise.all([
    resolveOptInLabelId(),
    SubmissionModel.find({ cycleId }).select('submissionId submissionIdInt status labelIds mappedFields.FullName mappedFields.FirstName mappedFields.LastName').lean()
  ])

  const byInt = new Map<number, { submissionId: string, fullName: string, hasOptIn: boolean }>()
  const withdrawnByInt = new Map<number, { submissionId: string, fullName: string }>()
  const withdrawnSubmissionIds: string[] = []
  for (const sub of submissions) {
    const labelIds = (sub as { labelIds?: string[] }).labelIds || []
    const hasOptIn = optInLabelId ? labelIds.includes(optInLabelId) : false
    if (sub.submissionIdInt != null) {
      const mapped = (sub.mappedFields || {}) as Record<string, unknown>
      const fullName = String(mapped.FullName || `${mapped.FirstName || ''} ${mapped.LastName || ''}`.trim())
      if (isWithdrawnSubmission(sub)) {
        withdrawnSubmissionIds.push(sub.submissionId)
        withdrawnByInt.set(sub.submissionIdInt, { submissionId: sub.submissionId, fullName })
      } else {
        byInt.set(sub.submissionIdInt, { submissionId: sub.submissionId, fullName, hasOptIn })
      }
    } else if (isWithdrawnSubmission(sub)) {
      withdrawnSubmissionIds.push(sub.submissionId)
    }
  }
  return { optInLabelId, byInt, withdrawnByInt, withdrawnSubmissionIds }
}

function classifyOptInRow(
  row: OptInRow,
  context: OptInMatchContext
): { status: OptInRowStatus, warnings: string[], withdrawn?: boolean, match?: { submissionId: string, fullName: string, hasOptIn: boolean } } {
  const warnings: string[] = []
  if (row.submissionIdInt == null) {
    return { status: 'unmatched', warnings: ['missing SubmissionID'] }
  }
  const withdrawn = context.withdrawnByInt.get(row.submissionIdInt)
  if (withdrawn) {
    return { status: 'unmatched', warnings: ['submission is withdrawn'], withdrawn: true }
  }
  const match = context.byInt.get(row.submissionIdInt)
  if (!match) {
    return { status: 'unmatched', warnings: ['no submission found for SubmissionID'] }
  }
  if (row.cumulativeGpa == null || row.cumulativeGpa < 0 || row.cumulativeGpa > 5) {
    return { status: 'invalid_gpa', warnings: [`invalid GPA value`], match }
  }
  if (!match.hasOptIn) {
    warnings.push('submission does not have the Opt-In label')
    return { status: 'missing_optin_label', warnings, match }
  }
  if (row.enrolledMinTerms !== 'yes') {
    warnings.push(row.enrolledMinTerms === 'no' ? `enrolled fewer than minimum terms (${row.termsEnrolled ?? '?'})` : 'enrollment duration not answered')
    return { status: 'not_enrolled', warnings, match }
  }
  return { status: 'matched', warnings, match }
}

export async function previewOptInGpaUpload(
  uploadId: string,
  setProgress: ProgressFn,
  clientConfig?: SubmittableClientConfig
): Promise<OptInPreview> {
  const upload = await GpaUploadModel.findOne({ _id: uploadId, source: 'opt_in', status: 'previewing' })
  if (!upload) throw new Error('Staged Opt-In GPA upload is unavailable for preview')

  const preview: OptInPreview = {
    files: upload.files.length,
    processed: 0,
    matched: 0,
    missingOptInLabel: 0,
    unmatched: 0,
    invalidGpa: 0,
    notEnrolled: 0,
    skippedWithdrawn: 0,
    wouldClearWithdrawn: 0,
    optInMissingFromFile: 0,
    multiSchoolSubmissions: 0,
    optInLabelResolved: false,
    rows: [],
    errors: []
  }

  try {
    const files: OptInFile[] = []
    for (let i = 0; i < upload.files.length; i++) {
      const stored = upload.files[i]!
      const parsed = parseOptInXlsx(stored.name, Buffer.from(stored.content, 'base64'))
      files.push(parsed)
      preview.errors.push(...parsed.errors)
      preview.processed += parsed.rows.length
      await setProgress({ phase: 'parsing', total: upload.files.length + 1, processed: i + 1, message: `Parsed ${i + 1} of ${upload.files.length} files` })
    }

    await setProgress({ phase: 'matching', total: upload.files.length + 1, processed: upload.files.length, message: 'Matching rows to submissions' })
    const context = await loadOptInMatchContext(upload.cycleId, setProgress, clientConfig)
    preview.optInLabelResolved = Boolean(context.optInLabelId)
    if (!context.optInLabelId) {
      preview.errors.push('Could not resolve an "Opt-In" label from synced metadata — label warnings may be inaccurate')
    }

    const fileIdInts = new Set<number>()
    const prospective = new Map<string, { entries: OptInGpaEntry[], rowIndexes: number[] }>()
    for (const file of files) {
      for (const row of file.rows) {
        const { status, warnings, match, withdrawn } = classifyOptInRow(row, context)
        if (row.submissionIdInt != null) fileIdInts.add(row.submissionIdInt)
        if (withdrawn) preview.skippedWithdrawn += 1
        if (status === 'matched') preview.matched += 1
        else if (status === 'missing_optin_label') preview.missingOptInLabel += 1
        else if (status === 'unmatched') preview.unmatched += 1
        else if (status === 'invalid_gpa') preview.invalidGpa += 1
        else if (status === 'not_enrolled') preview.notEnrolled += 1
        preview.rows.push({
          file: file.fileName,
          row: row.rowNumber,
          submissionIdInt: row.submissionIdInt,
          studentName: row.studentName || `${row.firstName} ${row.lastName}`.trim(),
          submissionName: match?.fullName,
          cumulativeGpa: row.cumulativeGpa,
          status,
          warnings
        })
        if (match && status !== 'invalid_gpa') {
          const pending = prospective.get(match.submissionId) || { entries: [], rowIndexes: [] }
          pending.entries.push(optInEntryFromRow(row, file, String(upload._id), new Date()))
          pending.rowIndexes.push(preview.rows.length - 1)
          prospective.set(match.submissionId, pending)
        }
      }
    }

    if (prospective.size) {
      const existing = await GpaRecordModel.find({ cycleId: upload.cycleId, submissionId: { $in: [...prospective.keys()] } })
        .select('submissionId optIn')
        .lean()
      const existingBySubmission = new Map(existing.map(record => [record.submissionId, record.optIn]))
      for (const [submissionId, pending] of prospective) {
        const optIn = buildOptInRecord([...optInEntriesFromRecord(existingBySubmission.get(submissionId)), ...pending.entries])
        if (!optIn?.multipleSchools) continue
        preview.multiSchoolSubmissions += 1
        const warning = `multiple Opt-In school records (${optIn.schoolNames?.join(', ')}); combined GPA ${optIn.cumulativeGpa ?? '—'} and minimum enrollment will be marked unmet`
        for (const rowIndex of pending.rowIndexes) preview.rows[rowIndex]?.warnings.push(warning)
      }
    }

    for (const [intId, entry] of context.byInt) {
      if (entry.hasOptIn && !fileIdInts.has(intId)) preview.optInMissingFromFile += 1
    }
    preview.wouldClearWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, context.withdrawnSubmissionIds, true)

    await GpaUploadModel.findByIdAndUpdate(upload._id, { $set: { status: 'ready', preview: preview as unknown as Record<string, unknown>, error: undefined } })
    await setProgress({ phase: 'completed', processed: upload.files.length + 1, total: upload.files.length + 1, percent: 100, message: 'Preview complete' })
    return preview
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await GpaUploadModel.findByIdAndUpdate(upload._id, { $set: { status: 'failed', error: message } })
    throw error
  }
}

export interface OptInCommitResult {
  processed: number
  updated: number
  inserted: number
  skippedUnmatched: number
  skippedInvalid: number
  skippedWithdrawn: number
  clearedWithdrawn: number
  missingOptInLabel: number
  notEnrolled: number
  multiSchoolSubmissions: number
  warnings: string[]
  errors: string[]
}

export async function commitOptInGpaUpload(
  uploadId: string,
  setProgress: ProgressFn,
  clientConfig?: SubmittableClientConfig
): Promise<OptInCommitResult> {
  const upload = await GpaUploadModel.findOne({ _id: uploadId, source: 'opt_in', status: 'confirming' })
  if (!upload) throw new Error('Staged Opt-In GPA upload is unavailable for import')

  const result: OptInCommitResult = { processed: 0, updated: 0, inserted: 0, skippedUnmatched: 0, skippedInvalid: 0, skippedWithdrawn: 0, clearedWithdrawn: 0, missingOptInLabel: 0, notEnrolled: 0, multiSchoolSubmissions: 0, warnings: [], errors: [] }

  try {
    const files: OptInFile[] = []
    for (let i = 0; i < upload.files.length; i++) {
      const stored = upload.files[i]!
      const parsed = parseOptInXlsx(stored.name, Buffer.from(stored.content, 'base64'))
      files.push(parsed)
      result.errors.push(...parsed.errors)
      await setProgress({ phase: 'parsing', total: upload.files.length + 1, processed: i + 1, message: `Parsed ${i + 1} of ${upload.files.length} files` })
    }

    const context = await loadOptInMatchContext(upload.cycleId, setProgress, clientConfig)
    const importedAt = new Date()
    const prospective = new Map<string, { submissionIdInt?: number, entries: OptInGpaEntry[] }>()

    for (const file of files) {
      for (const row of file.rows) {
        result.processed += 1
        const { status, match, withdrawn } = classifyOptInRow(row, context)
        if (!match) {
          result.skippedUnmatched += 1
          if (withdrawn) result.skippedWithdrawn += 1
          continue
        }
        if (status === 'invalid_gpa') {
          result.skippedInvalid += 1
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`${file.fileName} row ${row.rowNumber}: skipped invalid GPA for submission ${match.submissionId}`)
          }
          continue
        }
        if (status === 'missing_optin_label') {
          result.missingOptInLabel += 1
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`${file.fileName} row ${row.rowNumber}: submission ${match.submissionId} lacks the Opt-In label`)
          }
        }
        if (status === 'not_enrolled') result.notEnrolled += 1

        const pending = prospective.get(match.submissionId) || { submissionIdInt: row.submissionIdInt, entries: [] }
        pending.entries.push(optInEntryFromRow(row, file, String(upload._id), importedAt))
        prospective.set(match.submissionId, pending)
      }
    }

    const existing = prospective.size
      ? await GpaRecordModel.find({ cycleId: upload.cycleId, submissionId: { $in: [...prospective.keys()] } })
          .select('submissionId optIn')
          .lean()
      : []
    const existingBySubmission = new Map(existing.map(record => [record.submissionId, record.optIn]))
    const operations: AnyBulkWriteOperation<GpaRecord>[] = []

    for (const [submissionId, pending] of prospective) {
      const optIn = buildOptInRecord([...optInEntriesFromRecord(existingBySubmission.get(submissionId)), ...pending.entries])
      if (!optIn) continue
      if (optIn.multipleSchools) {
        result.multiSchoolSubmissions += 1
        if (result.warnings.length < MAX_ISSUE_MESSAGES) {
          result.warnings.push(`submission ${submissionId}: combined ${optIn.schoolNames?.length || 0} Opt-In school records (${optIn.schoolNames?.join(', ')}); GPA ${optIn.cumulativeGpa ?? '—'} and minimum enrollment marked unmet`)
        }
      }
      operations.push({
        updateOne: {
          filter: { cycleId: upload.cycleId, submissionId },
          update: {
            $set: {
              submissionIdInt: pending.submissionIdInt,
              optIn
            },
            $setOnInsert: { cycleId: upload.cycleId, submissionId }
          },
          upsert: true
        }
      })
    }

    await setProgress({ phase: 'writing', processed: upload.files.length, message: `Writing ${operations.length} Opt-In GPA records` })
    for (let i = 0; i < operations.length; i += 500) {
      const written = await GpaRecordModel.bulkWrite(operations.slice(i, i + 500))
      result.inserted += written.upsertedCount
      result.updated += written.modifiedCount
    }
    result.clearedWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, context.withdrawnSubmissionIds)

    await GpaUploadModel.findByIdAndUpdate(upload._id, {
      $set: { status: 'completed', result: result as unknown as Record<string, unknown>, files: [], error: undefined }
    })
    await setProgress({ phase: 'completed', processed: upload.files.length + 1, total: upload.files.length + 1, percent: 100, message: 'Opt-In GPA import complete' })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await GpaUploadModel.findByIdAndUpdate(upload._id, { $set: { status: 'failed', error: message } })
    throw error
  }
}
