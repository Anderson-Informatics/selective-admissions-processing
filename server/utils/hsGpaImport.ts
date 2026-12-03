import * as XLSX from 'xlsx'
import type { AnyBulkWriteOperation } from 'mongoose'
import type { JobProgress } from '../models/Job'
import { GpaRecordModel, type GpaRecord } from '../models/GpaRecord'
import { GpaUploadModel } from '../models/GpaUpload'
import { loadGpaImportScope } from './gpaImportScope'
import { loadSubmissionLookup, MAX_ISSUE_MESSAGES, normalizeKey, toDate, toFloat, toInt, type SubmissionEntry } from './gpa'
import { clearGpaRecordsForSubmissions } from './withdrawnGpa'

type ProgressFn = (update: Partial<JobProgress>) => Promise<void>

// ---------------------------------------------------------------------------
// HS SIS CSV ingestion (Current HS / EHS Transfer applications)
//
// Parses a PowerSchool-style export (e.g. ehs_gpa_ps_YYYYMMDD.csv) and writes
// into the same `dpscd` block used by the API ingestion, flagged with
// importSource: 'hs_upload'. Completeness is driven by the submission's
// mapped GradeEntering: 9 requires Simple_GPA_89, 10-12 requires
// Overall_GPA_HS.
// ---------------------------------------------------------------------------

const HS_FIELD_MAP: Record<string, 'studentNumber' | 'schoolNumber' | 'schoolName' | 'firstName' | 'lastName' | 'sisGradeLevel' | 'overallHsGpa' | 'gpa89'> = {
  studentnumber: 'studentNumber',
  schoolid: 'schoolNumber',
  schoolsname: 'schoolName',
  firstname: 'firstName',
  lastname: 'lastName',
  gradelevel: 'sisGradeLevel',
  sisgradelevel: 'sisGradeLevel',
  overallgpahs: 'overallHsGpa',
  overallhsgpa: 'overallHsGpa',
  simplegpa89: 'gpa89',
  gpa89: 'gpa89'
}

const HS_DATE_FIELD_MAP: Record<string, 'dob' | 'minimumEntryDate' | 'latestExitDate'> = {
  dob: 'dob',
  entrydate: 'minimumEntryDate',
  exitdate: 'latestExitDate'
}

export interface HsGpaRow {
  rowNumber: number
  studentNumber?: number
  studentNumberKey?: string
  studentName?: string
  firstName?: string
  lastName?: string
  dob?: Date
  minimumEntryDate?: Date
  latestExitDate?: Date
  schoolNumber?: number
  schoolName?: string
  sisGradeLevel?: number
  gpa89?: number
  overallHsGpa?: number
  extra: Record<string, unknown>
}

export interface HsGpaFile {
  fileName: string
  rows: HsGpaRow[]
  errors: string[]
}

function normalizeStudentNumberKey(value: unknown): string | undefined {
  if (value == null) return undefined
  const num = typeof value === 'number' ? value : Number(String(value).trim())
  if (Number.isFinite(num) && Number.isInteger(num)) return String(num)
  const text = String(value).trim()
  return text || undefined
}

function findHsHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const row = rows[i] || []
    if (row.some(cell => normalizeKey(String(cell ?? '')) === 'studentnumber')) return i
  }
  return -1
}

export function parseHsGpaCsv(fileName: string, content: Buffer): HsGpaFile {
  const file: HsGpaFile = { fileName, rows: [], errors: [] }
  let workbook: XLSX.WorkBook
  try {
    workbook = XLSX.read(content, { type: 'buffer', cellDates: true })
  } catch (error) {
    file.errors.push(`${fileName}: could not parse CSV — ${error instanceof Error ? error.message : String(error)}`)
    return file
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]!]
  if (!sheet) {
    file.errors.push(`${fileName}: no worksheets found`)
    return file
  }

  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' })
  const headerIndex = findHsHeaderRow(grid)
  if (headerIndex < 0) {
    file.errors.push(`${fileName}: could not find a header row containing student_number`)
    return file
  }

  const headers = (grid[headerIndex] || []).map(cell => normalizeKey(String(cell ?? '')))
  for (let i = headerIndex + 1; i < grid.length; i++) {
    const cells = grid[i] || []
    if (cells.every(cell => String(cell ?? '').trim() === '')) continue

    const row: HsGpaRow = { rowNumber: i + 1, extra: {} }
    let firstName = ''
    let lastName = ''
    for (let col = 0; col < headers.length; col++) {
      const header = headers[col]!
      if (!header) continue
      const value = cells[col]
      if (value == null || String(value).trim() === '') continue
      const field = HS_FIELD_MAP[header]
      if (field === 'studentNumber') {
        row.studentNumber = toInt(value)
        row.studentNumberKey = normalizeStudentNumberKey(value)
      } else if (field === 'schoolNumber' || field === 'sisGradeLevel') {
        row[field] = toInt(value)
      } else if (field === 'gpa89' || field === 'overallHsGpa') {
        row[field] = toFloat(value)
      } else if (field === 'firstName') {
        firstName = String(value).trim()
        row.firstName = firstName
      } else if (field === 'lastName') {
        lastName = String(value).trim()
        row.lastName = lastName
      } else if (field === 'schoolName') {
        row.schoolName = String(value).trim() || undefined
      } else {
        const dateField = HS_DATE_FIELD_MAP[header]
        if (dateField) row[dateField] = toDate(value)
        else row.extra[(grid[headerIndex] as unknown[])[col] as string] = value
      }
    }
    row.studentName = `${firstName} ${lastName}`.trim() || undefined
    if (row.studentNumberKey == null && !row.studentName) continue
    file.rows.push(row)
  }

  return file
}

function hsRowIssue(row: HsGpaRow): string | undefined {
  if (row.studentNumberKey == null) return 'missing student_number'
  for (const [field, label] of [['gpa89', 'Simple_GPA_89'], ['overallHsGpa', 'Overall_GPA_HS']] as const) {
    const value = row[field]
    if (value != null && (value < 0 || value > 4.3)) return `${label} ${value} outside expected 0–4.3 range`
  }
  return undefined
}

/** GPA the submission is required to have, per its mapped GradeEntering. */
function resolveHsGpa(row: HsGpaRow, gradeEntering: number | undefined): { cumulativeGpa?: number, issue?: string } {
  if (gradeEntering == null) {
    return { issue: 'submission has no GradeEntering value; cannot determine required GPA field' }
  }
  if (gradeEntering === 9) return { cumulativeGpa: row.gpa89, ...(row.gpa89 == null ? { issue: 'GradeEntering 9 requires Simple_GPA_89' } : {}) }
  if (gradeEntering >= 10 && gradeEntering <= 12) return { cumulativeGpa: row.overallHsGpa, ...(row.overallHsGpa == null ? { issue: `GradeEntering ${gradeEntering} requires Overall_GPA_HS` } : {}) }
  return { issue: `unexpected GradeEntering ${gradeEntering}; cannot determine required GPA field` }
}

export interface HsImportResult {
  dryRun?: boolean
  matchedSubmissions?: number
  previewTruncated?: boolean
  preview?: Array<{ submissionId: string, gradeEntering?: number, gpa89?: number, overallHsGpa?: number, cumulativeGpa?: number, issue?: string }>
  processed: number
  matched: number
  inserted: number
  updated: number
  unmatched: number
  skippedWithdrawn: number
  skippedIneligible: number
  clearedWithdrawn?: number
  wouldClearWithdrawn?: number
  warnings: string[]
  errors: string[]
}

export async function importHsGpaUpload(
  uploadId: string,
  jobId: string,
  setProgress: ProgressFn,
  dryRun = false
): Promise<HsImportResult> {
  const upload = await GpaUploadModel.findOne({ _id: uploadId, source: 'hs_upload', status: 'importing' })
  if (!upload) throw new Error('Staged HS GPA upload is unavailable')

  const result: HsImportResult = { ...(dryRun ? { dryRun: true, preview: [] } : {}), processed: 0, matched: 0, inserted: 0, updated: 0, unmatched: 0, skippedWithdrawn: 0, skippedIneligible: 0, warnings: [], errors: [] }

  try {
    const files: HsGpaFile[] = []
    for (let i = 0; i < upload.files.length; i++) {
      const stored = upload.files[i]!
      const parsed = parseHsGpaCsv(stored.name, Buffer.from(stored.content, 'base64'))
      files.push(parsed)
      result.errors.push(...parsed.errors)
      result.processed += parsed.rows.length
      await setProgress({ phase: 'parsing', total: upload.files.length + 1, processed: i + 1, message: `Parsed ${i + 1} of ${upload.files.length} files` })
    }

    await setProgress({ phase: 'matching', processed: upload.files.length, message: 'Matching rows to submissions' })
    const [lookup, importScope] = await Promise.all([loadSubmissionLookup(upload.cycleId), loadGpaImportScope(upload.cycleId)])
    const seenStudents = new Set<string>()
    const importedAt = new Date()
    const operations: AnyBulkWriteOperation<GpaRecord>[] = []

    const classifyMatches = (matches: SubmissionEntry[]) => {
      const eligible: SubmissionEntry[] = []
      let ineligible = 0
      for (const match of matches) {
        if (importScope.get(match.applicationId) === 'hs_upload') eligible.push(match)
        else ineligible += 1
      }
      return { eligible, ineligible }
    }

    for (const file of files) {
      for (const row of file.rows) {
        const rowIssue = hsRowIssue(row)
        if (rowIssue === 'missing student_number') {
          result.unmatched += 1
          if (result.errors.length < MAX_ISSUE_MESSAGES) result.errors.push(`${file.fileName} row ${row.rowNumber}: missing student_number`)
          continue
        }
        if (row.studentNumberKey && seenStudents.has(row.studentNumberKey)) {
          if (result.warnings.length < MAX_ISSUE_MESSAGES) result.warnings.push(`${file.fileName} row ${row.rowNumber}: duplicate student_number ${row.studentNumberKey}`)
        } else if (row.studentNumberKey) {
          seenStudents.add(row.studentNumberKey)
        }

        const matches = lookup.byStudentNumber.get(row.studentNumberKey!) || []
        const withdrawnMatches = row.studentNumberKey ? (lookup.withdrawnByStudentNumber.get(row.studentNumberKey) || []) : []
        if (withdrawnMatches.length) {
          result.skippedWithdrawn += withdrawnMatches.length
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`${file.fileName} row ${row.rowNumber}: skipped ${withdrawnMatches.length} withdrawn submission${withdrawnMatches.length === 1 ? '' : 's'}`)
          }
        }

        const { eligible, ineligible } = classifyMatches(matches)
        if (ineligible) {
          result.skippedIneligible += ineligible
          if (result.warnings.length < MAX_ISSUE_MESSAGES) {
            result.warnings.push(`${file.fileName} row ${row.rowNumber}: skipped ${ineligible} submission${ineligible === 1 ? '' : 's'} not in an HS-upload application`)
          }
        }

        if (!eligible.length) {
          if (!withdrawnMatches.length && !ineligible) {
            result.unmatched += 1
            if (result.errors.length < MAX_ISSUE_MESSAGES) {
              result.errors.push(`${file.fileName} row ${row.rowNumber}: no submission in cycle matched student_number=${row.studentNumberKey}`)
            }
          }
          continue
        }

        result.matched += 1
        result.matchedSubmissions = (result.matchedSubmissions || 0) + eligible.length
        if (dryRun && result.matchedSubmissions > MAX_ISSUE_MESSAGES) result.previewTruncated = true

        for (const match of eligible) {
          const { cumulativeGpa, issue } = resolveHsGpa(row, match.gradeEntering)
          if (result.preview && result.preview.length < MAX_ISSUE_MESSAGES) {
            result.preview.push({ submissionId: match.submissionId, gradeEntering: match.gradeEntering, gpa89: row.gpa89, overallHsGpa: row.overallHsGpa, cumulativeGpa, issue: issue || rowIssue })
          }
          for (const warning of [issue, rowIssue]) {
            if (warning && result.warnings.length < MAX_ISSUE_MESSAGES) {
              result.warnings.push(`${file.fileName} row ${row.rowNumber} (${match.submissionId}): ${warning}`)
            }
          }

          operations.push({
            updateOne: {
              filter: { cycleId: upload.cycleId, submissionId: match.submissionId },
              update: {
                $set: {
                  submissionIdInt: match.submissionIdInt,
                  dpscd: {
                    importSource: 'hs_upload',
                    studentNumber: row.studentNumber,
                    studentName: row.studentName,
                    dob: row.dob,
                    schoolNumber: row.schoolNumber,
                    schoolName: row.schoolName,
                    gradeLevel: row.sisGradeLevel,
                    gradeEntering: match.gradeEntering,
                    gpa89: row.gpa89,
                    overallHsGpa: row.overallHsGpa,
                    minimumEntryDate: row.minimumEntryDate,
                    latestExitDate: row.latestExitDate,
                    cumulativeGpa,
                    gpaStatus: cumulativeGpa != null ? 'Complete' : 'Incomplete',
                    importJobId: jobId,
                    importedAt,
                    sourceFile: file.fileName,
                    extra: row.extra
                  }
                },
                $setOnInsert: { cycleId: upload.cycleId, submissionId: match.submissionId }
              },
              upsert: true
            }
          })
        }
      }
    }

    await setProgress({ phase: dryRun ? 'previewing' : 'writing', processed: upload.files.length, message: `${dryRun ? 'Previewing' : 'Writing'} ${operations.length} GPA records` })
    for (let i = 0; i < operations.length; i += 500) {
      const batch = operations.slice(i, i + 500)
      if (!dryRun) {
        const written = await GpaRecordModel.bulkWrite(batch)
        result.inserted += written.upsertedCount
        result.updated += written.modifiedCount
      }
      await setProgress({ processed: Math.min(i + 500, operations.length) })
    }
    if (dryRun) {
      result.wouldClearWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, lookup.withdrawnSubmissionIds, true)
    } else {
      result.clearedWithdrawn = await clearGpaRecordsForSubmissions(upload.cycleId, lookup.withdrawnSubmissionIds)
    }

    await GpaUploadModel.findByIdAndUpdate(upload._id, {
      $set: { status: 'completed', result: { ...result, errors: result.errors.slice(0, MAX_ISSUE_MESSAGES), warnings: result.warnings.slice(0, MAX_ISSUE_MESSAGES) }, files: [], error: undefined }
    })
    await setProgress({ phase: 'completed', processed: upload.files.length + 1, total: upload.files.length + 1, percent: 100, message: `HS GPA import complete: ${result.matched} matched, ${result.unmatched} unmatched` })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await GpaUploadModel.findByIdAndUpdate(upload._id, { $set: { status: 'failed', error: message } })
    throw error
  }
}
