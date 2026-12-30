import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  authorityFind: vi.fn(),
  representativeFind: vi.fn(),
  updateOne: vi.fn()
}))

vi.mock('../models/SchoolAuthority', () => ({ SchoolAuthorityModel: { collection: { find: mocks.authorityFind } } }))
vi.mock('../models/SchoolRepresentative', () => ({ SchoolRepresentativeModel: { collection: { find: mocks.representativeFind }, updateOne: mocks.updateOne } }))

const { migrateSchoolAuthoritiesToRepresentatives } = await import('./migrateSchoolAuthorities')

const toArray = (docs: unknown[]) => ({ toArray: async () => docs })

describe('migrateSchoolAuthoritiesToRepresentatives', () => {
  beforeEach(() => vi.clearAllMocks())

  it('stamps cycle-default authorities as decision primaries on the rep', async () => {
    mocks.authorityFind.mockReturnValue(toArray([
      { _id: 'a1', cycleId: 'c', applicationId: '', schoolId: 's1', userId: 'u1' }
    ]))
    mocks.representativeFind.mockReturnValue(toArray([
      { _id: 'r1', userId: 'u1', schoolIds: ['s1'], schoolPrimaryGroups: {} }
    ]))
    await migrateSchoolAuthoritiesToRepresentatives()
    expect(mocks.updateOne).toHaveBeenCalledWith({ _id: 'r1' }, { $set: { schoolPrimaryGroups: { s1: ['decision'] } } })
  })

  it('skips application overrides, missing reps, unaffiliated users, and conflicting claims', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.authorityFind.mockReturnValue(toArray([
      { _id: 'a1', cycleId: 'c', applicationId: 'app', schoolId: 's1', userId: 'u1' },
      { _id: 'a2', cycleId: 'c', applicationId: '', schoolId: 's1', userId: 'ghost' },
      { _id: 'a3', cycleId: 'c', applicationId: '', schoolId: 's2', userId: 'u1' },
      { _id: 'a4', cycleId: 'c', applicationId: '', schoolId: 's2', userId: 'u2' }
    ]))
    mocks.representativeFind.mockReturnValue(toArray([
      { _id: 'r1', userId: 'u1', schoolIds: ['s1'], schoolPrimaryGroups: {} },
      { _id: 'r2', userId: 'u2', schoolIds: ['s2'], schoolPrimaryGroups: {} }
    ]))
    await migrateSchoolAuthoritiesToRepresentatives()
    // a3 applies (u1 is affiliated to s2? no — u1 is only affiliated to s1) so it skips too;
    // a4 then claims s2 for u2.
    expect(mocks.updateOne).toHaveBeenCalledTimes(1)
    expect(mocks.updateOne).toHaveBeenCalledWith({ _id: 'r2' }, { $set: { schoolPrimaryGroups: { s2: ['decision'] } } })
    expect(warn).toHaveBeenCalled()
  })
})
