import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GpaRecordModel } from '../models/GpaRecord'
import { GpaUploadModel } from '../models/GpaUpload'
import { SubmissionModel } from '../models/Submission'
import { ApplicationModel } from '../models/Application'
import { importHsGpaUpload, parseHsGpaCsv } from './hsGpaImport'

const CSV_HEADER = 'SchoolID,[schools]name,student_number,State_StudentNumber,First_Name,Last_Name,Enroll_Status,EntryDate,ExitDate,Gender,Grade_Level,DOB,Street,City,State,Zip,Home_Phone,Geocode,Overall_GPA_HS,Simple_GPA_89'

function csvFile(rows: string[]) {
  return [CSV_HEADER, ...rows].join('\n')
}

function hsUpload(files: string[]) {
  vi.mocked(GpaUploadModel.findOne).mockResolvedValue({
    _id: 'upload-1',
    cycleId: 'cycle-1',
    files: files.map((content, index) => ({ name: `export-${index}.csv`, content: Buffer.from(content).toString('base64') }))
  } as never)
}

function mockSubmissions(submissions: Array<Record<string, unknown>>) {
  vi.mocked(SubmissionModel.find).mockReturnValue({ select: () => ({ lean: async () => submissions }) } as never)
}

function mockApplications(applications: Array<Record<string, unknown>>) {
  vi.mocked(ApplicationModel.find).mockReturnValue({ select: () => ({ lean: async () => applications }) } as never)
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(GpaUploadModel, 'findOne')
  vi.spyOn(GpaUploadModel, 'findByIdAndUpdate').mockResolvedValue(null)
  vi.spyOn(SubmissionModel, 'find')
  vi.spyOn(ApplicationModel, 'find')
  vi.spyOn(GpaRecordModel, 'bulkWrite').mockResolvedValue({ upsertedCount: 1, modifiedCount: 0 } as never)
  vi.spyOn(GpaRecordModel, 'deleteMany').mockResolvedValue({ deletedCount: 0 } as never)
  vi.spyOn(GpaRecordModel, 'countDocuments').mockResolvedValue(0)
})

describe('parseHsGpaCsv', () => {
  it('normalizes the SIS export columns', () => {
    const file = parseHsGpaCsv('ehs.csv', Buffer.from(csvFile([
      '554,Cass Technical High School,86702,1101006036,Ahmad,Abdul-Aziz,0,08/24/2026,08-06-27,M,9,02/28/2012,79 Massachusetts St,Highland Park,MI,48203-3536,5177126710,,4.0000,3.6667',
      '666666,99NDS,21167954,145226421,Ahmed,Abdullah,0,08/24/2026,08-06-27,M,9,04/24/2012,5798 Trenton St,Detroit,MI,48210,313-429-7474,,,'
    ])))
    expect(file.errors).toEqual([])
    expect(file.rows).toHaveLength(2)
    expect(file.rows[0]).toMatchObject({
      studentNumber: 86702,
      studentNumberKey: '86702',
      studentName: 'Ahmad Abdul-Aziz',
      schoolNumber: 554,
      schoolName: 'Cass Technical High School',
      sisGradeLevel: 9,
      gpa89: 3.6667,
      overallHsGpa: 4
    })
    expect(file.rows[0]!.dob).toBeInstanceOf(Date)
    expect(file.rows[0]!.extra).toMatchObject({ State_StudentNumber: 1101006036 })
    expect(file.rows[1]).toMatchObject({ studentNumberKey: '21167954' })
    expect(file.rows[1]!.gpa89).toBeUndefined()
    expect(file.rows[1]!.overallHsGpa).toBeUndefined()
  })

  it('reports a missing header row', () => {
    const file = parseHsGpaCsv('bad.csv', Buffer.from('a,b,c\n1,2,3\n'))
    expect(file.errors[0]).toContain('student_number')
  })
})

describe('importHsGpaUpload', () => {
  it('resolves GPA from GradeEntering and overwrites the dpscd block', async () => {
    hsUpload([csvFile([
      '554,Cass,111,0,Ninth,Grader,0,,,M,9,,,,,,,,,3.7',
      '554,Cass,222,0,Tenth,Grader,0,,,M,10,,,,,,,,3.8,2.1'
    ])])
    mockSubmissions([
      { submissionId: 'sub-9', submissionIdInt: 1, applicationId: 'a1', mappedFields: { StudentNumber: '111', GradeEntering: '9' } },
      { submissionId: 'sub-10', submissionIdInt: 2, applicationId: 'a1', mappedFields: { StudentNumber: '222', GradeEntering: '10' } }
    ])
    mockApplications([{ _id: 'a1', scoring: { gpaImportSource: 'hs_upload' } }])

    const result = await importHsGpaUpload('upload-1', 'job-1', vi.fn())

    expect(result).toMatchObject({ processed: 2, matched: 2, unmatched: 0 })
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as Array<{ updateOne: { filter: { submissionId: string }, update: { $set: { dpscd: Record<string, unknown> } } } }>
    const bySub = new Map(operations.map(operation => [operation.updateOne.filter.submissionId, operation.updateOne.update.$set.dpscd]))
    expect(bySub.get('sub-9')).toMatchObject({ importSource: 'hs_upload', gpa89: 3.7, cumulativeGpa: 3.7, gpaStatus: 'Complete', importJobId: 'job-1', sourceFile: 'export-0.csv' })
    expect(bySub.get('sub-9')!.importedAt).toBeInstanceOf(Date)
    expect(bySub.get('sub-10')).toMatchObject({ cumulativeGpa: 3.8, gpaStatus: 'Complete' })
  })

  it('marks records incomplete when the GradeEntering-required GPA is missing', async () => {
    hsUpload([csvFile([
      '554,Cass,111,0,Ninth,Grader,0,,,M,9,,,,,,,,3.9,', // grade 9 needs Simple_GPA_89
      '554,Cass,222,0,Unknown,Grade,0,,,M,9,,,,,,,,3.9,3.9'
    ])])
    mockSubmissions([
      { submissionId: 'sub-9', applicationId: 'a1', mappedFields: { StudentNumber: '111', GradeEntering: '9' } },
      { submissionId: 'sub-none', applicationId: 'a1', mappedFields: { StudentNumber: '222' } }
    ])
    mockApplications([{ _id: 'a1', scoring: { gpaImportSource: 'hs_upload' } }])

    const result = await importHsGpaUpload('upload-1', 'job-1', vi.fn())

    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as Array<{ updateOne: { filter: { submissionId: string }, update: { $set: { dpscd: Record<string, unknown> } } } }>
    const bySub = new Map(operations.map(operation => [operation.updateOne.filter.submissionId, operation.updateOne.update.$set.dpscd]))
    expect(bySub.get('sub-9')).toMatchObject({ cumulativeGpa: undefined, gpaStatus: 'Incomplete' })
    expect(bySub.get('sub-none')).toMatchObject({ cumulativeGpa: undefined, gpaStatus: 'Incomplete' })
    expect(result.warnings.join(' ')).toContain('Simple_GPA_89')
    expect(result.warnings.join(' ')).toContain('GradeEntering')
  })

  it('skips submissions in DPSCD-API applications and withdrawn submissions', async () => {
    hsUpload([csvFile([
      '554,Cass,111,0,One,Student,0,,,M,9,,,,,,,,,3.7',
      '554,Cass,333,0,Gone,Student,0,,,M,9,,,,,,,,,3.7',
      '554,Cass,999,0,Missing,Student,0,,,M,9,,,,,,,,,3.7'
    ])])
    mockSubmissions([
      { submissionId: 'hs-sub', applicationId: 'a1', mappedFields: { StudentNumber: '111', GradeEntering: '9' } },
      { submissionId: 'ninth-sub', applicationId: 'a2', mappedFields: { StudentNumber: '111', GradeEntering: '9' } },
      { submissionId: 'withdrawn-sub', applicationId: 'a1', status: 'Withdrawn', mappedFields: { StudentNumber: '333', GradeEntering: '9' } }
    ])
    mockApplications([
      { _id: 'a1', scoring: { gpaImportSource: 'hs_upload' } },
      { _id: 'a2', scoring: {} }
    ])
    vi.mocked(GpaRecordModel.deleteMany).mockResolvedValue({ deletedCount: 1 } as never)

    const result = await importHsGpaUpload('upload-1', 'job-1', vi.fn())

    expect(result).toMatchObject({ matched: 1, unmatched: 1, skippedIneligible: 1, skippedWithdrawn: 1, clearedWithdrawn: 1 })
    const operations = vi.mocked(GpaRecordModel.bulkWrite).mock.calls[0]![0] as unknown as Array<{ updateOne: { filter: { submissionId: string } } }>
    expect(operations.map(operation => operation.updateOne.filter.submissionId)).toEqual(['hs-sub'])
  })

  it('previews without writing when dryRun is set', async () => {
    hsUpload([csvFile(['554,Cass,111,0,Ninth,Grader,0,,,M,9,,,,,,,,,3.7'])])
    mockSubmissions([{ submissionId: 'sub-9', applicationId: 'a1', mappedFields: { StudentNumber: '111', GradeEntering: '9' } }])
    mockApplications([{ _id: 'a1', scoring: { gpaImportSource: 'hs_upload' } }])

    const result = await importHsGpaUpload('upload-1', 'job-1', vi.fn(), true)

    expect(result.dryRun).toBe(true)
    expect(result.preview).toEqual([expect.objectContaining({ submissionId: 'sub-9', gradeEntering: 9, cumulativeGpa: 3.7 })])
    expect(GpaRecordModel.bulkWrite).not.toHaveBeenCalled()
  })
})
