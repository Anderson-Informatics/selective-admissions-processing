import { SchoolAuthorityModel } from '../models/SchoolAuthority'
import { SchoolRepresentativeModel } from '../models/SchoolRepresentative'

/**
 * One-time migration: fold `SchoolAuthority` records into each representative's
 * `schoolPrimaryGroups` (`decision` group). Cycle-default authorities become the
 * rep's per-school decision primary. Application-scoped overrides and cases that
 * can't be applied cleanly are left in place and logged. Idempotent.
 */
export async function migrateSchoolAuthoritiesToRepresentatives() {
  const authorities = await SchoolAuthorityModel.collection.find({}).toArray() as Array<{
    _id: unknown
    cycleId: string
    applicationId: string
    schoolId: string
    userId: string
  }>
  if (!authorities.length) return
  const representatives = await SchoolRepresentativeModel.collection.find({}).toArray() as Array<{
    _id: unknown
    userId: string
    schoolIds?: string[]
    schoolPrimaryGroups?: Record<string, string[]>
  }>
  const repByUserId = new Map(representatives.map(rep => [rep.userId, rep]))
  const claimed = new Map<string, string>() // schoolId -> userId of the applied decision primary
  for (const authority of authorities) {
    const rep = repByUserId.get(authority.userId)
    let reason = ''
    if (authority.applicationId) reason = 'application-scoped override'
    else if (!rep) reason = 'representative record missing'
    else if (!(rep.schoolIds || []).includes(authority.schoolId)) reason = 'user is not affiliated to the school'
    else if (claimed.has(authority.schoolId)) reason = `school already claimed by ${claimed.get(authority.schoolId)}`
    if (reason || !rep) {
      console.warn(`School authority ${authority._id} skipped during migration: ${reason || 'representative record missing'}`)
      continue
    }
    const schoolPrimaryGroups = { ...(rep.schoolPrimaryGroups || {}) }
    schoolPrimaryGroups[authority.schoolId] = [...new Set([...(schoolPrimaryGroups[authority.schoolId] || []), 'decision'])]
    await SchoolRepresentativeModel.updateOne({ _id: rep._id }, { $set: { schoolPrimaryGroups } })
    rep.schoolPrimaryGroups = schoolPrimaryGroups
    claimed.set(authority.schoolId, authority.userId)
    console.log(`Migrated school authority ${authority._id} to ${authority.userId}'s decision primary for ${authority.schoolId}`)
  }
}
