import { describe, expect, it } from 'vitest'
import { discoverGpaFiles } from './gpaDocumentFiles'

const field = (files: unknown[]) => ({ formFieldId: 'f1', fieldType: 'file_upload', files })

describe('discoverGpaFiles', () => {
  it('collects files from configured upload fields', () => {
    const { refs, issues } = discoverGpaFiles([
      { entryId: 'e1', fieldData: [field([{ fileId: 'a', fileName: 'report.pdf' }])] },
      { entryId: 'e2', fieldData: [{ formFieldId: 'other', fieldType: 'file_upload', files: [{ fileId: 'b', fileName: 'skip.pdf' }] }] }
    ], ['f1'])
    expect(refs.map(r => r.fileId)).toEqual(['a'])
    expect(issues).toEqual([])
  })

  it('counts a file uploaded under the same name only once', () => {
    const { refs, issues } = discoverGpaFiles([
      { entryId: 'e1', fieldData: [field([{ fileId: 'a', fileName: 'report.pdf' }])] },
      { entryId: 'e2', fieldData: [field([{ fileId: 'b', fileName: ' Report.PDF ' }])] },
      { entryId: 'e3', fieldData: [field([{ fileId: 'c', fileName: 'other.pdf' }])] }
    ], ['f1'])
    expect(refs.map(r => r.fileId)).toEqual(['a', 'c'])
    expect(issues.some(i => i.code === 'DUPLICATE_FILE' && i.severity === 'info')).toBe(true)
  })
})
