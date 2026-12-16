import { describe, expect, it } from 'vitest'
import { discoverGpaFiles } from './gpaDocumentFiles'

const field = (files: unknown[]) => ({ formFieldId: 'f1', fieldType: 'file_upload', files })

describe('discoverGpaFiles', () => {
  it('fails closed when no upload fields are configured', () => {
    expect(discoverGpaFiles([{ entryId: 'e', fieldData: [field([{ fileId: 'a' }])] }], []).refs).toEqual([])
  })

  it('deduplicates repeated references rather than filenames', () => {
    const { refs } = discoverGpaFiles([{ entryId: 'e', fieldData: [field([{ fileId: 'a' }, { fileId: 'a' }])] }], ['f1'])
    expect(refs).toHaveLength(1)
  })

  it('collects files from configured upload fields', () => {
    const { refs, issues } = discoverGpaFiles([
      { entryId: 'e1', fieldData: [field([{ fileId: 'a', fileName: 'report.pdf' }])] },
      { entryId: 'e2', fieldData: [{ formFieldId: 'other', fieldType: 'file_upload', files: [{ fileId: 'b', fileName: 'skip.pdf' }] }] }
    ], ['f1'])
    expect(refs.map(r => r.fileId)).toEqual(['a'])
    expect(issues).toEqual([])
  })

  it('preserves distinct files sharing a filename', () => {
    const { refs, issues } = discoverGpaFiles([
      { entryId: 'e1', fieldData: [field([{ fileId: 'a', fileName: 'report.pdf' }])] },
      { entryId: 'e2', fieldData: [field([{ fileId: 'b', fileName: ' Report.PDF ' }])] },
      { entryId: 'e3', fieldData: [field([{ fileId: 'c', fileName: 'other.pdf' }])] }
    ], ['f1'])
    expect(refs.map(r => r.fileId)).toEqual(['a', 'b', 'c'])
    expect(issues).toEqual([])
  })
})
