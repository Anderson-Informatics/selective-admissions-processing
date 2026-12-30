import { afterEach, describe, expect, it, vi } from 'vitest'
import { decisionAuthorities, loadSchoolDirectory, representativeSchema, schoolKey, schoolSchema } from './schoolDirectory'
import { SchoolModel } from '../models/School'
import { SchoolRepresentativeModel } from '../models/SchoolRepresentative'
import { MetadataModel } from '../models/Metadata'
import { decisionConfigSchema, rewriteDecisionStageIds } from './decisionConfig'

afterEach(() => vi.restoreAllMocks())

describe('school directory team member names', () => {
  it('prefers name.full and includes title/email with legacy fallbacks', async () => {
    const empty = { sort: () => ({ lean: async () => [] }) }
    vi.spyOn(SchoolModel, 'find').mockReturnValue(empty as never)
    vi.spyOn(SchoolRepresentativeModel, 'find').mockReturnValue(empty as never)
    const select = vi.fn(() => ({ lean: async () => [
      { externalId: 'u1', name: 'Legacy Name', data: { name: { full: ' Jordan Rivera ', first: ' Jordan ', last: ' Rivera ' }, title: ' Principal ', email: ' jordan@example.test ' } },
      { externalId: 'u2', name: 'Legacy Name', data: { name: { full: ' ' }, title: null } },
      { externalId: 'u3', name: '', data: {} }
    ] }))
    vi.spyOn(MetadataModel, 'find').mockReturnValue({ select } as never)
    const directory = await loadSchoolDirectory('cycle')
    expect(directory.members[0]).toMatchObject({ userId: 'u1', name: 'Jordan Rivera', firstName: 'Jordan', lastName: 'Rivera', title: 'Principal', email: 'jordan@example.test' })
    expect(directory.members[1]).toMatchObject({ userId: 'u2', name: 'Legacy Name' })
    expect(directory.members[1]?.title).toBeUndefined()
    expect(directory.members[2]?.name).toBe('u3')
    expect(select).toHaveBeenCalledWith(expect.stringContaining('data.name'))
    expect(select).toHaveBeenCalledWith(expect.stringContaining('data.title'))
  })
})

describe('school directory configuration', () => {
  it('normalizes names without fuzzy matching', () => {
    expect(schoolKey('  School   A  ')).toBe('school a')
    expect(schoolKey('School-A')).not.toBe(schoolKey('School A'))
    expect(schoolSchema.safeParse({ name: ' ' }).success).toBe(false)
  })
  it('validates representative groups and per-school primary groups', () => {
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: [] }).success).toBe(true)
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: ['s1'], groups: ['decision', 'petition'], schoolPrimaryGroups: { s1: ['decision'] } }).success).toBe(true)
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: [], groups: ['bogus'] }).success).toBe(false)
    // Primary groups require membership and school affiliation.
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: ['s1'], groups: ['decision'], schoolPrimaryGroups: { s1: ['essay'] } }).success).toBe(false)
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: ['s1'], groups: ['decision'], schoolPrimaryGroups: { s2: ['decision'] } }).success).toBe(false)
    expect(representativeSchema.safeParse({ userId: 'u1', schoolIds: ['s1'], groups: ['decision'], schoolPrimaryGroups: { s1: ['decision', 'decision'] } }).success).toBe(false)
  })
  it('derives per-school decision authorities from decision-primary representatives', () => {
    const result = decisionAuthorities([
      { userId: 'u1', schoolIds: ['s1', 's2'], schoolPrimaryGroups: { s1: ['decision'], s2: ['petition'] }, active: true },
      { userId: 'u2', schoolIds: ['s2'], schoolPrimaryGroups: { s2: ['decision'] }, active: false },
      { userId: 'u3', schoolIds: ['s3'], groups: ['decision'], active: true }
    ])
    expect(result).toEqual([{ schoolId: 's1', userId: 'u1', applicationId: '', version: 0 }])
  })
  it('rejects ambiguous outcome mappings and duplicate preference fields', () => {
    const config = { preferenceFields: ['First'], schoolIds: ['school'], sources: [{ stageId: 'decision', kind: 'field', field: 'Decision', accept: ['Yes'], decline: [' yes '], waitlist: [] }] }
    expect(decisionConfigSchema.safeParse(config).success).toBe(false)
    expect(decisionConfigSchema.safeParse({ ...config, preferenceFields: ['First', 'First'] }).success).toBe(false)
  })
  it('requires numeric mappings for score sources', () => {
    expect(decisionConfigSchema.safeParse({ preferenceFields: ['First'], schoolIds: ['school'], sources: [{ stageId: 'decision', kind: 'score', accept: ['10'] }] }).success).toBe(false)
  })
  it('rewrites only unambiguous supplied decision-stage mappings', () => {
    const config = decisionConfigSchema.parse({ preferenceFields: ['First'], schoolIds: ['school'], sources: [{ stageId: 'old', kind: 'score', accept: [10] }] })
    expect(rewriteDecisionStageIds(config, new Map([['old', 'new']])).sources[0]?.stageId).toBe('new')
    expect(config.sources[0]?.stageId).toBe('old')
  })
})
