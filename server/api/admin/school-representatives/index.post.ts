import { SchoolModel } from '../../../models/School'
import { MetadataModel } from '../../../models/Metadata'
import { SchoolRepresentativeModel } from '../../../models/SchoolRepresentative'
import { auditDirectory, representativeSchema } from '../../../utils/schoolDirectory'
import { isValidObjectId } from 'mongoose'

export default defineEventHandler(async (event) => {
  const user = await requireRole(event, 'site_admin')
  await connectDb()
  const parsed = representativeSchema.safeParse(await readBody(event))
  if (!parsed.success || parsed.data.schoolIds.some(id => !isValidObjectId(id))) throw createError({ statusCode: 400, statusMessage: 'Invalid representative configuration' })
  const data = parsed.data
  const before = await SchoolRepresentativeModel.findOne({ userId: data.userId }).lean()
  if (!before && !await MetadataModel.exists({ type: 'team', externalId: data.userId })) throw createError({ statusCode: 400, statusMessage: 'Select a synced Submittable member' })
  if (await SchoolModel.countDocuments({ _id: { $in: data.schoolIds } }) !== data.schoolIds.length) throw createError({ statusCode: 400, statusMessage: 'Unknown school' })
  const representative = await SchoolRepresentativeModel.findOneAndUpdate({ userId: data.userId }, { $set: data }, { upsert: true, new: true })
  await auditDirectory(user.email, 'school_representative', data.userId, before, representative!.toObject())
  // Each (school, group) pair has at most one authoritative representative: strip
  // transferred primary groups from any other reps and audit-log each change.
  const claimed = Object.entries(data.schoolPrimaryGroups).flatMap(([schoolId, groups]) => groups.map(group => ({ schoolId, group })))
  if (claimed.length) {
    const others = await SchoolRepresentativeModel.find({ userId: { $ne: data.userId } }).lean()
    for (const other of others) {
      const schoolPrimaryGroups = Object.fromEntries(Object.entries(other.schoolPrimaryGroups || {})
        .map(([schoolId, groups]) => [schoolId, groups.filter(group => !claimed.some(entry => entry.schoolId === schoolId && entry.group === group))])
        .filter(([, groups]) => (groups as string[]).length))
      if (JSON.stringify(schoolPrimaryGroups) === JSON.stringify(other.schoolPrimaryGroups || {})) continue
      await SchoolRepresentativeModel.updateOne({ _id: other._id }, { $set: { schoolPrimaryGroups } })
      await auditDirectory(user.email, 'school_representative', other.userId, other, { ...other, schoolPrimaryGroups })
    }
  }
  return representative
})
