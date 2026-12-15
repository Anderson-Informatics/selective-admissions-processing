import * as XLSX from 'xlsx'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GpaRecordModel, type OptInGpa } from '../models/GpaRecord'
import { GpaUploadModel } from '../models/GpaUpload'
import { SubmissionModel } from '../models/Submission'
import { MetadataModel } from '../models/Metadata'
import { ApplicationModel } from '../models/Application'
import { buildOptInRecord, commitOptInGpaUpload, importDpscdGpaRecords, normalizeDpscdRecord, parseDpscdBody, parseOptInXlsx, previewOptInGpaUpload } from './gpa'

function optInWorkbook() {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['SCHOOL NAME: Fixture School'],
    ['SubmissionID', 'First Name', 'Last Name', 'Enrolled at least 3 semesters/4 trimesters? (Yes/No)', 'Cumulative Middle School GPA'],
    [101, 'Jamie', 'Rivera', 'YES', 3.75],
    [102, 'Alex', 'Rivera', 'YES', 3.5],
    [999, 'Unknown', 'Applicant', 'YES', 4],
    [103, 'Invalid', 'GPA', 'YES', 9]
  ]), 'GPA')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

function optInSchoolWorkbook(schoolName: string, rows: unknown[][]) {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [`SCHOOL NAME: ${schoolName}`],
    ['SubmissionID', 'First Name', 'Last Name', 'Enrolled at least 3 semesters/4 trimesters? (Yes/No)', 'How many terms?', 'Cumulative Middle School GPA'],
    ...rows
  ]), 'GPA')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

function mockOptInUpload() {
  vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', files: [
    { name: 'fixture.xlsx', content: optInWorkbook().toString('base64') }
  ] } as never)
  vi.spyOn(SubmissionModel, 'countDocuments').mockResolvedValue(0)
  vi.spyOn(MetadataModel, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ externalId: 'opt-in' }) }) } as never)
  vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
    { submissionId: 'sub-1', submissionIdInt: 101, labelIds: ['opt-in'], mappedFields: {} },
    { submissionId: 'sub-2', submissionIdInt: 102, labelIds: [], mappedFields: {} },
    { submissionId: 'sub-3', submissionIdInt: 103, labelIds: ['opt-in'], mappedFields: {} }
  ] }) } as never)
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(GpaUploadModel, 'findOne').mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', records: [
    { 'submissionId': 'sub-1', 'gpa_cumulative': 3.75, 'Quarters Available': 6 },
    { submissionIdInt: 102, gpa_cumulative: 3.5 },
    { STUDENT_NUMBER: 12345, gpa_cumulative: 3.25 },
    { submissionId: 'another-cycle-submission', gpa_cumulative: 4 }
  ] } as never)
  vi.spyOn(SubmissionModel, 'find').mockReturnValue({ select: () => ({ lean: async () => [
    { submissionId: 'sub-1', submissionIdInt: 101, mappedFields: { StudentNumber: '11111' } },
    { submissionId: 'sub-2', submissionIdInt: 102, mappedFields: {} },
    { submissionId: 'sub-3', mappedFields: { StudentNumber: '12345' } }
  ] }) } as never)
  vi.spyOn(GpaRecordModel, 'bulkWrite').mockResolvedValue({ upsertedCount: 3, modifiedCount: 0 } as never)
  vi.spyOn(GpaRecordModel, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
  vi.spyOn(GpaRecordModel, 'deleteMany').mockResolvedValue({ deletedCount: 0 } as never)
  vi.spyOn(GpaRecordModel, 'countDocuments').mockResolvedValue(0)
  vi.spyOn(GpaUploadModel, 'findByIdAndUpdate').mockResolvedValue(null)
  vi.spyOn(ApplicationModel, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
})

describe('GPA ingestion', () => {
  it('accepts JSON and legacy Python-style payload values', () => {
    expect(parseDpscdBody('{"cycleId":"cycle-1","records":[{"gpa_cumulative":3.75}]}')).toEqual({ cycleId: 'cycle-1', records: [{ gpa_cumulative: 3.75 }] })
    expect(parseDpscdBody('[{\'gpa_cumulative\': nan, \'missing\': None, \'active\': True, \'flag\': False}]').records).toEqual([{ gpa_cumulative: null, missing: null, active: true, flag: false }])
  })

  it('preserves GPA decimals and normalizes the DPSCD identity and enrollment fields', () => {
    expect(normalizeDpscdRecord({
      'STUDENT_NUMBER': '12345.0',
      'StudentName': 'Fixture Student',
      'DOB': '2011-04-12',
      'SchoolNumber': '456.0',
      'SchoolName': 'Fixture School',
      'latestGradeLevel': '8.0',
      'minimumEntryDate': '2020-08-31',
      'latestExitDate': '2025-06-15',
      'Quarters Available': '6.0',
      'gpa_cumulative': '3.725',
      'OtherField': 'kept'
    })).toMatchObject({
      studentNumber: 12345,
      studentName: 'Fixture Student',
      dob: new Date('2011-04-12'),
      schoolNumber: 456,
      schoolName: 'Fixture School',
      gradeLevel: 8,
      minimumEntryDate: new Date('2020-08-31'),
      latestExitDate: new Date('2025-06-15'),
      quartersAvailable: 6,
      cumulativeGpa: 3.725,
      extra: { OtherField: 'kept' }
    })
    expect(normalizeDpscdRecord({ 'Middle School Number': '789' })).toMatchObject({ schoolNumber: 789 })
  })

  it('matches all three identifiers within the selected cycle and preserves the other GPA source', async () => {
    const result = await importDpscdGpaRecords('upload-1', 'job-1', vi.fn())
    expect(result).toMatchObject({ processed: 4, matched: 3, inserted: 3, unmatched: 1 })
    expect(SubmissionModel.find).toHaveBeenCalledWith({ cycleId: 'cycle-1' })
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as Array<{ updateOne: { filter: unknown, update: { $set: Record<string, unknown> }, upsert: boolean } }>
    expect(operations.map(operation => operation.updateOne.filter)).toEqual(['sub-1', 'sub-2', 'sub-3'].map(submissionId => ({ cycleId: 'cycle-1', submissionId })))
    for (const operation of operations) {
      expect(operation.updateOne.upsert).toBe(true)
      expect(operation.updateOne.update.$set).not.toHaveProperty('optIn')
      expect(operation.updateOne.update.$set.dpscd).toMatchObject({ importJobId: 'job-1' })
    }
    expect(GpaUploadModel.findByIdAndUpdate).toHaveBeenCalledWith('upload-1', { $set: expect.objectContaining({ status: 'completed', records: [] }) })
  })

  it('skips withdrawn DPSCD matches and clears their stale GPA records', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', records: [
      { STUDENT_NUMBER: 12345, gpa_cumulative: 3.5 }
    ] } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'active-sub', applicationId: 'a1', mappedFields: { StudentNumber: '12345' } },
      { submissionId: 'withdrawn-sub', applicationId: 'a1', status: 'Withdrawn', mappedFields: { StudentNumber: '12345' } }
    ] }) } as never)
    vi.mocked(GpaRecordModel.deleteMany).mockResolvedValue({ deletedCount: 1 } as never)

    const result = await importDpscdGpaRecords('upload-1', 'job-1', vi.fn())

    expect(result).toMatchObject({ matched: 1, matchedSubmissions: 1, skippedWithdrawn: 1, clearedWithdrawn: 1 })
    expect(vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0]).toEqual([
      expect.objectContaining({ updateOne: expect.objectContaining({ filter: { cycleId: 'cycle-1', submissionId: 'active-sub' } }) })
    ])
    expect(GpaRecordModel.deleteMany).toHaveBeenCalledWith({ cycleId: 'cycle-1', submissionId: { $in: ['withdrawn-sub'] } })
    expect(result.warnings).toEqual([expect.stringContaining('skipped 1 withdrawn submission')])
  })

  it('skips submissions in HS-upload applications and stamps importSource', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', records: [
      { STUDENT_NUMBER: 12345, gpa_cumulative: 3.5 },
      { STUDENT_NUMBER: 22222, gpa_cumulative: 3.9 }
    ] } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'ninth-sub', applicationId: 'a1', mappedFields: { StudentNumber: '12345' } },
      { submissionId: 'hs-sub', applicationId: 'a2', mappedFields: { StudentNumber: '22222' } }
    ] }) } as never)
    vi.mocked(ApplicationModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { _id: 'a1', scoring: {} },
      { _id: 'a2', scoring: { gpaImportSource: 'hs_upload' } }
    ] }) } as never)

    const result = await importDpscdGpaRecords('upload-1', 'job-1', vi.fn())

    expect(result).toMatchObject({ matched: 1, skippedIneligible: 1, unmatched: 0 })
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as Array<{ updateOne: { filter: { submissionId: string }, update: { $set: { dpscd: Record<string, unknown> } } } }>
    expect(operations.map(operation => operation.updateOne.filter.submissionId)).toEqual(['ninth-sub'])
    expect(operations[0]!.updateOne.update.$set.dpscd.importSource).toBe('dpscd_api')
    expect(result.warnings).toEqual([expect.stringContaining('HS-upload application')])
  })

  it('does not add empty snapshots to legacy records and persists both new snapshots', () => {
    const legacy = new GpaRecordModel({ cycleId: 'c1', submissionId: 's1', dpscd: { cumulativeGpa: 3.5, quartersAvailable: 6 } }).toObject()
    expect(legacy.dpscd?.snapshots).toBeUndefined()
    const current = new GpaRecordModel({ cycleId: 'c1', submissionId: 's1', dpscd: normalizeDpscdRecord({ gpa_r1: 3.5, quarters_available_r1: 5, gpa_all: 3.8, quarters_available_all: 9 }) }).toObject()
    expect(current.dpscd?.snapshots).toMatchObject({ r1: { cumulativeGpa: 3.5 }, all: { quartersAvailable: 9 } })
  })

  it('validates and normalizes the new snapshot fields', () => {
    expect(normalizeDpscdRecord({ STUDENT_NUMBER: 12345, gpa_r1: '3.5', quarters_available_r1: 5, quarters_gr6_r1: 4, quarters_gr7_r1: 1, quarters_gr8_r1: 0, gpa_status_r1: 'Incomplete', gpa_all: 3.8, quarters_available_all: 9 })).toMatchObject({ studentNumber: 12345, snapshots: { r1: { cumulativeGpa: 3.5, quartersAvailable: 5, quartersByGrade: { 6: 4, 7: 1, 8: 0 }, gpaStatus: 'Incomplete' }, all: { cumulativeGpa: 3.8, quartersAvailable: 9 } } })
    expect(() => normalizeDpscdRecord({ quarters_available_r1: 1.5 })).toThrow('nonnegative integer')
    expect(() => normalizeDpscdRecord({ gpa_all: 9 })).toThrow('between 0 and 4.3')
  })

  it('imports both snapshots into every matching submission and previews without GPA writes', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', records: [{ STUDENT_NUMBER: 12345, gpa_r1: 3.5, quarters_available_r1: 5, gpa_all: 3.8, quarters_available_all: 9 }] } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'early-sub', applicationId: 'a1', completedAt: new Date('2026-01-15'), mappedFields: { StudentNumber: '12345' } },
      { submissionId: 'later-sub', applicationId: 'a2', completedAt: new Date('2026-01-15'), mappedFields: { StudentNumber: '12345' } }
    ] }) } as never)
    vi.spyOn(ApplicationModel, 'find').mockReturnValue({ select: () => ({ lean: async () => [1, 2].map(order => ({ _id: `a${order}`, rounds: [{ key: `round-${order}`, order, active: true, startDate: new Date('2026-01-01'), endDate: new Date('2026-02-01') }] })) }) } as never)
    const preview = await importDpscdGpaRecords('upload-1', 'job-1', vi.fn(), true)
    expect(preview.preview).toEqual([
      expect.objectContaining({ submissionId: 'early-sub', snapshot: 'r1', cumulativeGpa: 3.5, quartersAvailable: 5 }),
      expect.objectContaining({ submissionId: 'later-sub', snapshot: 'all', cumulativeGpa: 3.8, quartersAvailable: 9 })
    ])
    expect(GpaRecordModel.bulkWrite).not.toHaveBeenCalled()
    await importDpscdGpaRecords('upload-1', 'job-1', vi.fn())
    expect(vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0]).toHaveLength(2)
  })

  it('reports duplicate students, invalid snapshots, and quarter/status discrepancies', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', records: [
      { STUDENT_NUMBER: 12345, gpa_r1: 3.5, quarters_available_r1: 5, quarters_gr6_r1: 4, quarters_gr7_r1: 4, quarters_gr8_r1: 0, gpa_status_r1: 'Complete' },
      { STUDENT_NUMBER: 12345, gpa_r1: 3.6 },
      { STUDENT_NUMBER: 11111, gpa_all: 9 }
    ] } as never)
    vi.spyOn(ApplicationModel, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
    const result = await importDpscdGpaRecords('upload-1', 'job-1', vi.fn(), true)
    expect(result.matched).toBe(1)
    expect(result.errors).toEqual(expect.arrayContaining([expect.stringContaining('duplicate studentNumber'), expect.stringContaining('GPA must be between')]))
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining('do not sum'), expect.stringContaining('source status disagrees')]))
  })

  it('reuses upsert keys on repeat imports', async () => {
    await importDpscdGpaRecords('upload-1', 'job-1', vi.fn())
    await importDpscdGpaRecords('upload-1', 'job-2', vi.fn())
    const calls = vi.mocked(GpaRecordModel.bulkWrite).mock.calls
    const filters = (operations: unknown) => (operations as Array<{ updateOne: { filter: unknown } }>).map(operation => operation.updateOne.filter)
    expect(filters(calls[1]![0])).toEqual(filters(calls[0]![0]))
  })

  it('records a failed write without clearing staged source records', async () => {
    vi.mocked(GpaRecordModel.bulkWrite).mockRejectedValueOnce(new Error('write failed'))
    await expect(importDpscdGpaRecords('upload-1', 'job-1', vi.fn())).rejects.toThrow('write failed')
    expect(GpaUploadModel.findByIdAndUpdate).toHaveBeenCalledExactlyOnceWith('upload-1', { $set: { status: 'failed', error: 'write failed' } })
  })

  it('previews Opt-In match warnings and invalid rows without writing GPA records', async () => {
    mockOptInUpload()
    const preview = await previewOptInGpaUpload('upload-1', vi.fn())
    expect(preview).toMatchObject({ processed: 4, matched: 1, missingOptInLabel: 1, unmatched: 1, invalidGpa: 1 })
    expect(GpaRecordModel.bulkWrite).not.toHaveBeenCalled()
  })

  it('commits only matched valid Opt-In rows without replacing DPSCD data', async () => {
    mockOptInUpload()
    const result = await commitOptInGpaUpload('upload-1', vi.fn())
    expect(result).toMatchObject({ processed: 4, skippedUnmatched: 1, skippedInvalid: 1, missingOptInLabel: 1 })
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as Array<{ updateOne: { filter: unknown, update: { $set: Record<string, unknown> } } }>
    expect(operations.map(operation => operation.updateOne.filter)).toEqual(['sub-1', 'sub-2'].map(submissionId => ({ cycleId: 'cycle-1', submissionId })))
    for (const operation of operations) {
      expect(operation.updateOne.update.$set).not.toHaveProperty('dpscd')
      expect(operation.updateOne.update.$set.optIn).toMatchObject({ schoolName: 'Fixture School', uploadId: 'upload-1' })
    }
    expect(GpaUploadModel.findByIdAndUpdate).toHaveBeenCalledWith('upload-1', { $set: expect.objectContaining({ status: 'completed', files: [] }) })
  })

  it('skips withdrawn Opt-In submissions and clears their stale GPA records', async () => {
    mockOptInUpload()
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'sub-1', submissionIdInt: 101, labelIds: ['opt-in'], mappedFields: {} },
      { submissionId: 'sub-2', submissionIdInt: 102, status: 'Withdrawn', labelIds: ['opt-in'], mappedFields: {} },
      { submissionId: 'sub-3', submissionIdInt: 103, labelIds: ['opt-in'], mappedFields: {} }
    ] }) } as never)
    vi.mocked(GpaRecordModel.deleteMany).mockResolvedValue({ deletedCount: 1 } as never)

    const preview = await previewOptInGpaUpload('upload-1', vi.fn())
    expect(preview).toMatchObject({ skippedWithdrawn: 1, unmatched: 2, wouldClearWithdrawn: 0 })
    expect(preview.rows.find(row => row.submissionIdInt === 102)?.warnings).toEqual(['submission is withdrawn'])

    const result = await commitOptInGpaUpload('upload-1', vi.fn())
    expect(result).toMatchObject({ skippedWithdrawn: 1, clearedWithdrawn: 1 })
    expect(GpaRecordModel.deleteMany).toHaveBeenCalledWith({ cycleId: 'cycle-1', submissionId: { $in: ['sub-2'] } })
  })

  it('combines Opt-In GPAs by term weight and forces multi-school records to partial review', () => {
    const optIn = buildOptInRecord([
      { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', enrolledMinTermsFlag: true, termsEnrolled: 3, cumulativeGpa: 3, schoolName: 'School A', sourceFile: 'a.xlsx', importedAt: new Date('2026-01-01') },
      { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', enrolledMinTermsFlag: true, cumulativeGpa: 3.5, schoolName: 'School B', sourceFile: 'b.xlsx', importedAt: new Date('2026-01-02') }
    ])

    expect(optIn).toMatchObject({
      cumulativeGpa: 3.125,
      termsEnrolled: 3,
      enrolledMinTerms: 'no',
      enrolledMinTermsFlag: false,
      schoolName: 'Multiple schools',
      sourceFile: 'Multiple files',
      schoolNames: ['School A', 'School B'],
      multipleSchools: true
    })
    expect(optIn?.entries).toHaveLength(2)
  })

  it('replaces a prior Opt-In entry for the same normalized school', () => {
    const optIn = buildOptInRecord([
      { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', cumulativeGpa: 3, schoolName: 'School A', sourceFile: 'old.xlsx', importedAt: new Date('2026-01-01') },
      { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', cumulativeGpa: 3.4, schoolName: ' school  A ', sourceFile: 'new.xlsx', importedAt: new Date('2026-01-02') },
      { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', cumulativeGpa: 3.8, schoolName: 'School B', sourceFile: 'b.xlsx', importedAt: new Date('2026-01-03') }
    ])

    expect(optIn?.entries).toHaveLength(2)
    expect(optIn?.entries?.find(entry => entry.schoolKey === 'school a')).toMatchObject({ cumulativeGpa: 3.4, sourceFile: 'new.xlsx' })
    expect(optIn?.cumulativeGpa).toBe(3.6)
  })

  it('previews and commits multi-school Opt-In files as one merged record', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-1', cycleId: 'cycle-1', files: [
      { name: 'a.xlsx', content: optInSchoolWorkbook('School A', [[101, 'Jamie', 'Rivera', 'YES', 3, 3]]).toString('base64') },
      { name: 'b.xlsx', content: optInSchoolWorkbook('School B', [[101, 'Jamie', 'Rivera', 'YES', '', 3.5]]).toString('base64') }
    ] } as never)
    vi.spyOn(SubmissionModel, 'countDocuments').mockResolvedValue(0)
    vi.spyOn(MetadataModel, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ externalId: 'opt-in' }) }) } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'sub-1', submissionIdInt: 101, labelIds: ['opt-in'], mappedFields: {} }
    ] }) } as never)
    vi.mocked(GpaRecordModel.find).mockReturnValue({ select: () => ({ lean: async () => [] }) } as never)
    vi.mocked(GpaRecordModel.bulkWrite).mockResolvedValue({ upsertedCount: 1, modifiedCount: 0 } as never)

    const preview = await previewOptInGpaUpload('upload-1', vi.fn())
    expect(preview.multiSchoolSubmissions).toBe(1)
    expect(preview.rows).toHaveLength(2)
    expect(preview.rows.every(row => row.warnings.some(warning => warning.includes('multiple Opt-In school records')))).toBe(true)

    const result = await commitOptInGpaUpload('upload-1', vi.fn())
    expect(result.multiSchoolSubmissions).toBe(1)
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as unknown as Array<{ updateOne: { update: { $set: { optIn: OptInGpa } } } }>
    expect(operations).toHaveLength(1)
    expect(operations[0]!.updateOne.update.$set.optIn).toMatchObject({
      cumulativeGpa: 3.125,
      enrolledMinTerms: 'no',
      multipleSchools: true,
      schoolNames: ['School A', 'School B']
    })
    expect(operations[0]!.updateOne.update.$set.optIn.entries).toHaveLength(2)
  })

  it('merges a new Opt-In upload with a previously imported school entry', async () => {
    vi.mocked(GpaUploadModel.findOne).mockResolvedValue({ _id: 'upload-2', cycleId: 'cycle-1', files: [
      { name: 'b.xlsx', content: optInSchoolWorkbook('School B', [[101, 'Jamie', 'Rivera', 'YES', 1, 3.5]]).toString('base64') }
    ] } as never)
    vi.spyOn(SubmissionModel, 'countDocuments').mockResolvedValue(0)
    vi.spyOn(MetadataModel, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ externalId: 'opt-in' }) }) } as never)
    vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'sub-1', submissionIdInt: 101, labelIds: ['opt-in'], mappedFields: {} }
    ] }) } as never)
    vi.mocked(GpaRecordModel.find).mockReturnValue({ select: () => ({ lean: async () => [
      { submissionId: 'sub-1', optIn: { studentName: 'Jamie Rivera', firstName: 'Jamie', lastName: 'Rivera', enrolledMinTerms: 'yes', termsEnrolled: 3, cumulativeGpa: 3, schoolName: 'School A', sourceFile: 'a.xlsx', importedAt: new Date('2026-01-01') } }
    ] }) } as never)

    const result = await commitOptInGpaUpload('upload-2', vi.fn())

    expect(result.multiSchoolSubmissions).toBe(1)
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as unknown as Array<{ updateOne: { update: { $set: { optIn: OptInGpa } } } }>
    expect(operations[0]!.updateOne.update.$set.optIn.entries).toHaveLength(2)
    expect(operations[0]!.updateOne.update.$set.optIn.schoolNames).toEqual(['School A', 'School B'])
  })

  it('parses an Opt-In workbook with its school banner and enrollment flag', () => {
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['SCHOOL NAME: Fixture School'],
      ['SubmissionID', 'First Name', 'Last Name', 'Enrolled at least 3 semesters/4 trimesters? (Yes/No)', 'Cumulative Middle School GPA'],
      [101, 'Jamie', 'Rivera', 'YES', 3.75]
    ]), 'GPA')
    const file = parseOptInXlsx('fixture.xlsx', XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }))
    expect(file).toMatchObject({ schoolName: 'Fixture School', errors: [], rows: [{ submissionIdInt: 101, firstName: 'Jamie', lastName: 'Rivera', enrolledMinTermsFlag: true, cumulativeGpa: 3.75 }] })
  })
})
