import { isWithdrawnSubmission } from '../submissionStatus'
import { currentSchool } from './ehsCurrentHsAdmissions'
import type { ReportDefinition } from './types'

const text = (value: unknown) => String(value ?? '').trim()

export const unlinkedHsptReport: ReportDefinition = {
  key: 'unlinked-hspt',
  name: 'Unlinked HSPT Results',
  description: 'Non-withdrawn applicants without a linked HSPT result, including applicants marked taken or exempt who have no linked result.',
  applicationNamePattern: '^\\s*(?:9th\\s+grade(?:\\s+exam\\s+hs\\s+application\\s*-\\s*fall(?:\\s+\\d{4})?)?|current\\s+hs|exam\\s+high\\s+school\\s+application\\s+for\\s+current\\s+high\\s+school\\s+students(?:\\s+\\d{4})?)\\s*$',
  columns: [
    { key: 'submissionIdInt', header: 'Submission ID Int' },
    { key: 'fullName', header: 'Full Name' },
    { key: 'firstName', header: 'First Name' },
    { key: 'lastName', header: 'Last Name' },
    { key: 'dob', header: 'DOB' },
    { key: 'dpscd', header: 'DPSCD' },
    { key: 'currentSchool', header: 'Current School' }
  ],
  buildRows: ctx => ctx.submissions
    .filter(submission => !isWithdrawnSubmission(submission) && !submission.hsptResultId)
    .map((submission) => {
      const mapped = submission.mappedFields || {}
      const firstName = text(mapped.FirstName)
      const lastName = text(mapped.LastName)
      return {
        submissionId: submission.submissionId,
        submissionIdInt: submission.submissionIdInt ?? '',
        fullName: text(mapped.FullName) || `${firstName} ${lastName}`.trim(),
        firstName,
        lastName,
        dob: text(mapped.DOB),
        dpscd: /^(yes|true|y)\b/i.test(text(mapped.DPSCD)) ? 'Yes' : 'No',
        currentSchool: currentSchool(mapped)
      }
    })
}
