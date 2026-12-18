import type { ReportContext, ReportDefinition } from './types'

const text = (value: unknown) => String(value ?? '').trim()

function applicantName(ctx: ReportContext, submissionId: string): string {
  const mapped = ctx.submissions.find(submission => submission.submissionId === submissionId)?.mappedFields || {}
  return text(mapped.FullName) || `${text(mapped.FirstName)} ${text(mapped.LastName)}`.trim() || submissionId
}

function currentStage(ctx: ReportContext, submissionId: string): string {
  return text(ctx.submissions.find(submission => submission.submissionId === submissionId)?.currentStageName)
}

export const compiledScoresReport: ReportDefinition = {
  key: 'compiled-scores',
  name: 'Compiled Scores',
  description: 'Persisted score compilation rows, including configured inputs, totals where applicable, proposal status, and internal form sync state.',
  applicationNamePattern: '.*',
  requiresScoreRecords: true,
  columns: [
    { key: 'applicant', header: 'Applicant' },
    { key: 'submittableId', header: 'Submittable ID' },
    { key: 'currentStage', header: 'Current Stage' },
    { key: 'placementPathway', header: 'Pathway' },
    { key: 'inputsComplete', header: 'Inputs Complete' },
    { key: 'missingInputs', header: 'Missing Inputs' },
    { key: 'hsptTaken', header: 'HSPT Taken' },
    { key: 'gpaRecorded', header: 'GPA Recorded' },
    { key: 'essayScored', header: 'Essay Scored' },
    { key: 'gpa', header: 'GPA' },
    { key: 'gpaSource', header: 'GPA Source' },
    { key: 'gpaMultiplier', header: 'GPA Multiplier' },
    { key: 'gpaBonus', header: 'GPA Bonus' },
    { key: 'gpaScore', header: 'GPA Score' },
    { key: 'examReading', header: 'Exam Reading' },
    { key: 'examMath', header: 'Exam Math' },
    { key: 'examLanguage', header: 'Exam Language' },
    { key: 'examScience', header: 'Exam Science' },
    { key: 'examScore', header: 'Exam Score' },
    { key: 'essayScore', header: 'Essay Score' },
    { key: 'essayReviewCount', header: 'Essay Reviews' },
    { key: 'dpscdBonus', header: 'DPSCD Bonus' },
    { key: 'marygroveCatchment', header: 'Marygrove Catchment' },
    { key: 'marygroveBonus', header: 'Marygrove Bonus' },
    { key: 'totalAppScore', header: 'Total App Score' },
    { key: 'totalMarygroveScore', header: 'Total Marygrove Score' },
    { key: 'percentileTotal', header: 'Total Percentile' },
    { key: 'proposedSchool', header: 'Proposed School' },
    { key: 'proposedChoice', header: 'Proposed Choice' },
    { key: 'decisionWorkflowStatus', header: 'Decision Status' },
    { key: 'internalFormSyncStatus', header: 'Internal Form Sync' },
    { key: 'compiledAt', header: 'Compiled At' }
  ],
  buildRows: ctx => (ctx.scoreRecords || []).map((record) => {
    const submission = ctx.submissions.find(item => item.submissionId === record.submissionId)
    return {
      submissionId: record.submissionId,
      applicant: applicantName(ctx, record.submissionId),
      submittableId: submission?.submissionIdInt ?? '',
      currentStage: currentStage(ctx, record.submissionId),
      placementPathway: record.placementPathway || '',
      inputsComplete: record.inputsComplete ? 'Y' : 'N',
      missingInputs: (record.missingInputs || []).join('; '),
      hsptTaken: record.hsptTaken ? 'Y' : 'N',
      gpaRecorded: record.gpaRecorded ? 'Y' : 'N',
      essayScored: record.essayScored ? 'Y' : 'N',
      gpa: record.gpa?.raw ?? '',
      gpaSource: record.gpa?.source || '',
      gpaMultiplier: record.gpa?.multiplier ?? '',
      gpaBonus: record.gpa?.bonus ?? '',
      gpaScore: record.gpa?.score ?? '',
      examReading: record.exam?.reading ?? '',
      examMath: record.exam?.math ?? '',
      examLanguage: record.exam?.language ?? '',
      examScience: record.exam?.science ?? '',
      examScore: record.exam?.overall ?? '',
      essayScore: record.essay?.score ?? '',
      essayReviewCount: record.essay?.reviewCount ?? '',
      dpscdBonus: record.dpscdBonus,
      marygroveCatchment: record.marygroveCatchment || '',
      marygroveBonus: record.marygroveBonus,
      totalAppScore: record.totalAppScore ?? '',
      totalMarygroveScore: record.totalMarygroveScore ?? '',
      percentileTotal: record.percentiles?.total ?? '',
      proposedSchool: record.decision?.proposed?.schoolName || '',
      proposedChoice: record.decision?.proposed?.rank ?? '',
      decisionWorkflowStatus: record.decisionStatus?.status || '',
      internalFormSyncStatus: record.internalFormSyncStatus || '',
      compiledAt: record.compiledAt || ''
    }
  })
}

export const decisionSchoolStatusReport: ReportDefinition = {
  key: 'decision-school-status',
  name: 'Decision School Status',
  description: 'School Decision workflow status for each applicant-selected school: expected reviewer, assignment, review completion, and outcome.',
  applicationNamePattern: '.*',
  requiresScoreRecords: true,
  decisionPathwayOnly: true,
  columns: [
    { key: 'applicant', header: 'Applicant' },
    { key: 'submittableId', header: 'Submittable ID' },
    { key: 'workflowStatus', header: 'Workflow Status' },
    { key: 'inDecisionStage', header: 'In Decision Stage' },
    { key: 'choice', header: 'Choice' },
    { key: 'school', header: 'School' },
    { key: 'primaryReviewer', header: 'Primary Reviewer' },
    { key: 'assigned', header: 'Assigned' },
    { key: 'reviewCompleted', header: 'Review Completed' },
    { key: 'reviewStatus', header: 'Review Status' },
    { key: 'reviewerId', header: 'Reviewer' },
    { key: 'outcome', header: 'Outcome' },
    { key: 'compiledAt', header: 'Compiled At' }
  ],
  buildRows: ctx => (ctx.scoreRecords || []).flatMap((record) => {
    const submission = ctx.submissions.find(item => item.submissionId === record.submissionId)
    return (record.decisionStatus?.schools || []).map(school => ({
      submissionId: record.submissionId,
      applicant: applicantName(ctx, record.submissionId),
      submittableId: submission?.submissionIdInt ?? '',
      workflowStatus: record.decisionStatus?.status || '',
      inDecisionStage: record.decisionStatus?.inDecisionStage ? 'Y' : 'N',
      choice: school.rank ?? '',
      school: school.schoolName,
      primaryReviewer: school.primaryUserId || '',
      assigned: school.assigned ? 'Y' : 'N',
      reviewCompleted: school.completed ? 'Y' : 'N',
      reviewStatus: school.reviewStatus || '',
      reviewerId: school.reviewerId || '',
      outcome: record.decision?.schools.find(item => item.schoolId === school.schoolId)?.outcome || '',
      compiledAt: record.compiledAt || ''
    }))
  })
}

export const decisionEvidenceReport: ReportDefinition = {
  key: 'decision-evidence',
  name: 'Decision Evidence',
  description: 'Attributed and unattributed school decision review evidence used by the latest score compilation.',
  applicationNamePattern: '.*',
  requiresScoreRecords: true,
  decisionPathwayOnly: true,
  columns: [
    { key: 'applicant', header: 'Applicant' },
    { key: 'submittableId', header: 'Submittable ID' },
    { key: 'school', header: 'School' },
    { key: 'choice', header: 'Choice' },
    { key: 'entryId', header: 'Entry ID' },
    { key: 'reviewerId', header: 'Reviewer' },
    { key: 'stageId', header: 'Stage ID' },
    { key: 'value', header: 'Value' },
    { key: 'outcome', header: 'Outcome' },
    { key: 'authoritative', header: 'Authoritative' },
    { key: 'controlling', header: 'Controlling' },
    { key: 'completedAt', header: 'Completed At' },
    { key: 'createdAt', header: 'Created At' },
    { key: 'compiledAt', header: 'Compiled At' }
  ],
  buildRows: ctx => (ctx.scoreRecords || []).flatMap((record) => {
    const submission = ctx.submissions.find(item => item.submissionId === record.submissionId)
    const base = {
      submissionId: record.submissionId,
      applicant: applicantName(ctx, record.submissionId),
      submittableId: submission?.submissionIdInt ?? '',
      compiledAt: record.compiledAt || ''
    }
    return [
      ...(record.decision?.schools || []).flatMap(school => school.evidence.map(item => ({
        ...base,
        school: school.schoolName,
        choice: school.rank ?? '',
        entryId: item.entryId,
        reviewerId: item.reviewerId || '',
        stageId: item.stageId,
        value: typeof item.value === 'object' ? JSON.stringify(item.value) : item.value ?? '',
        outcome: item.outcome,
        authoritative: item.authoritative ? 'Y' : 'N',
        controlling: school.controllingEntryIds.includes(item.entryId) ? 'Y' : 'N',
        completedAt: item.completedAt || '',
        createdAt: item.createdAt || ''
      }))),
      ...(record.decision?.unattributedEvidence || []).map(item => ({
        ...base,
        school: '',
        choice: '',
        entryId: item.entryId,
        reviewerId: item.reviewerId || '',
        stageId: item.stageId,
        value: typeof item.value === 'object' ? JSON.stringify(item.value) : item.value ?? '',
        outcome: item.outcome,
        authoritative: 'N',
        controlling: 'N',
        completedAt: item.completedAt || '',
        createdAt: item.createdAt || ''
      }))
    ]
  })
}
