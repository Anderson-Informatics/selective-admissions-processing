import { describe, expect, it } from 'vitest'
import { compiledScoresReport, decisionEvidenceReport, decisionSchoolStatusReport } from './scoring'
import type { ReportContext } from './types'

const ctx: ReportContext = {
  submissions: [{ submissionId: 'sub', submissionIdInt: 12, applicationId: 'app', currentStageName: 'School Decision', mappedFields: { FullName: 'Student One' } }],
  gpaRecords: new Map(),
  reviewsBySubmission: new Map(),
  labels: [],
  cycle: {},
  scoreRecords: [{
    cycleId: 'cycle',
    applicationId: 'app',
    submissionId: 'sub',
    hsptTaken: true,
    gpaRecorded: true,
    essayScored: false,
    dpscdBonus: 0,
    marygroveBonus: 0,
    totalAppScore: null,
    totalMarygroveScore: null,
    placementPathway: 'decision',
    inputsComplete: true,
    missingInputs: [],
    gpa: { raw: 3.8, source: 'dpscd', multiplier: 1, bonus: 5, score: 35 },
    exam: { overall: 40 },
    decision: {
      schools: [{ schoolId: 'school', schoolName: 'School', rank: 1, outcome: 'accept', primaryUserId: 'primary', evidence: [{ entryId: 'entry', reviewerId: 'primary', stageId: 'decision', value: 'Accept', outcome: 'accept', authoritative: true }], controllingEntryIds: ['entry'] }],
      unattributedEvidence: [],
      choices: [],
      proposed: { schoolId: 'school', schoolName: 'School', rank: 1 },
      candidate: null,
      waitlists: [],
      diagnostics: [],
      needsAttention: false
    },
    decisionStatus: {
      status: 'complete',
      inputsComplete: true,
      missingInputs: [],
      inDecisionStage: true,
      allAssigned: true,
      allReviewsCompleted: true,
      schools: [{ schoolId: 'school', schoolName: 'School', rank: 1, primaryUserId: 'primary', assigned: true, completed: true, reviewStatus: 'completed', reviewerId: 'primary', entryId: 'entry' }]
    },
    compiledAt: new Date('2026-01-01')
  }]
}

describe('scoring reports', () => {
  it('marks scoring reports as persisted-data reports and decision reports as pathway-specific', () => {
    expect(compiledScoresReport.requiresScoreRecords).toBe(true)
    expect(decisionSchoolStatusReport.decisionPathwayOnly).toBe(true)
    expect(decisionEvidenceReport.decisionPathwayOnly).toBe(true)
  })
  it('builds persisted compiled score rows', () => {
    expect(compiledScoresReport.buildRows(ctx)[0]).toMatchObject({
      submissionId: 'sub',
      applicant: 'Student One',
      submittableId: 12,
      currentStage: 'School Decision',
      gpaScore: 35,
      examScore: 40,
      proposedSchool: 'School',
      decisionWorkflowStatus: 'complete'
    })
  })
  it('builds per-school decision status rows', () => {
    expect(decisionSchoolStatusReport.buildRows(ctx)[0]).toMatchObject({
      submissionId: 'sub',
      school: 'School',
      primaryReviewer: 'primary',
      assigned: 'Y',
      reviewCompleted: 'Y',
      outcome: 'accept'
    })
  })
  it('builds decision evidence rows with controlling provenance', () => {
    expect(decisionEvidenceReport.buildRows(ctx)[0]).toMatchObject({
      submissionId: 'sub',
      school: 'School',
      entryId: 'entry',
      reviewerId: 'primary',
      controlling: 'Y'
    })
  })
})
