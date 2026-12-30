import { z } from 'zod'
import { REPRESENTATIVE_GROUP_VALUES } from '../../shared/representativeGroups'
import { SchoolModel } from '../models/School'
import { SchoolRepresentativeModel } from '../models/SchoolRepresentative'
import { MetadataModel } from '../models/Metadata'
import { AuditLogModel } from '../models/AuditLog'

export const schoolKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
const id = z.string().trim().min(1)
export const schoolSchema = z.object({ name: id, aliases: z.array(id).default([]), active: z.boolean().default(true) })
const groupList = z.array(z.enum(REPRESENTATIVE_GROUP_VALUES as [string, ...string[]])).default([])
export const representativeSchema = z.object({
  userId: id,
  schoolIds: z.array(id).refine(values => new Set(values).size === values.length),
  groups: groupList.refine(values => new Set(values).size === values.length),
  schoolPrimaryGroups: z.record(id, groupList).default({}),
  active: z.boolean().default(true)
}).superRefine((data, ctx) => {
  for (const [schoolId, groups] of Object.entries(data.schoolPrimaryGroups)) {
    if (!data.schoolIds.includes(schoolId)) ctx.addIssue({ code: 'custom', message: 'Primary groups can only be set for affiliated schools' })
    if (new Set(groups).size !== groups.length) ctx.addIssue({ code: 'custom', message: 'Duplicate primary groups' })
    if (groups.some(group => !data.groups.includes(group))) ctx.addIssue({ code: 'custom', message: 'Primary groups must be groups the representative belongs to' })
  }
})

export interface DecisionAuthority { schoolId: string, userId: string, applicationId: string, version: number }

/**
 * The per-school decision authority is the active rep marked `decision`-primary for
 * that school. Derived from representatives; there is no separate authority store.
 */
export function decisionAuthorities(representatives: Array<{ userId: string, schoolIds: string[], groups?: string[], schoolPrimaryGroups?: Record<string, string[]>, active?: boolean }>): DecisionAuthority[] {
  const result: DecisionAuthority[] = []
  for (const rep of representatives) {
    if (rep.active === false) continue
    for (const schoolId of rep.schoolIds) {
      if ((rep.schoolPrimaryGroups?.[schoolId] || []).includes('decision')) {
        result.push({ schoolId, userId: rep.userId, applicationId: '', version: 0 })
      }
    }
  }
  return result
}

export async function loadSchoolDirectory(_cycleId = '', _applicationId = '') {
  const [schools, representatives, members] = await Promise.all([
    SchoolModel.find().sort({ name: 1 }).lean(),
    SchoolRepresentativeModel.find().sort({ userId: 1 }).lean(),
    MetadataModel.find({ type: 'team' }).select('externalId name data.name data.title data.email syncedAt').lean()
  ])
  const authorities = decisionAuthorities(representatives)
  return {
    schools: schools.map(school => ({ ...school, id: String(school._id) })),
    representatives,
    authorities,
    effectiveAuthorities: authorities,
    members: members.map((member) => {
      const rawName = member.data?.name
      const nameParts = rawName && typeof rawName === 'object' ? rawName as Record<string, unknown> : {}
      const part = (key: string) => typeof nameParts[key] === 'string' ? (nameParts[key] as string).trim() || undefined : undefined
      const fullName = part('full')
      return {
        userId: member.externalId,
        name: fullName || member.name || member.externalId,
        firstName: part('first'),
        lastName: part('last'),
        title: typeof member.data?.title === 'string' ? member.data.title.trim() || undefined : undefined,
        email: typeof member.data?.email === 'string' ? member.data.email.trim() || undefined : undefined,
        syncedAt: member.syncedAt
      }
    })
  }
}

export async function auditDirectory(actor: string, entityType: string, entityId: string, before: unknown, after: unknown, cycleId?: string) {
  await AuditLogModel.create({ actor, action: `${entityType}_updated`, entityType, entityId, cycleId, changes: [{ path: 'configuration', before, after }] })
}
