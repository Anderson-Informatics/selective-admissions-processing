import { describe, expect, it } from 'vitest'
import { normalizeCycleRounds, resolveSubmissionRound } from './cycleRounds'
import { buildReviewCompletionForSubmission } from './reviewCompletionRefresh'
import { computeReviewCompletion, deriveGpaStatus, evaluateCondition, isConflictOfInterestReview, resolveGpa, routeSubmission, type RoutingContext, type RoutingStage } from './routingEvaluator'

const stage = (stageId: string, order: number, role: RoutingStage['role'], routing: Partial<RoutingStage['routing']> = {}): RoutingStage => ({
  stageId,
  name: stageId,
  order,
  role,
  routing: {
    enabled: true,
    statusRules: [],
    outcomeRules: [],
    entryActions: [],
    exitActions: [],
    ...routing
  }
})

const context = (overrides: Partial<RoutingContext> = {}): RoutingContext => ({
  submission: {
    submissionId: 'sub-1',
    mappedFields: {},
    isMapped: true,
    labelIds: [],
    currentStageId: 'new'
  },
  reviews: [],
  ...overrides
})

describe('review completion evaluator', () => {
  const recordingReview = (gpa: unknown, answer = 'Yes', completed = true) => ({
    stageId: 'recording',
    stageName: 'GPA Recording',
    status: completed ? 'complete' : 'in_progress',
    completedAt: completed ? new Date('2026-10-21') : undefined,
    mappedData: { CumulativeGPA: gpa, AbleToRecord: answer }
  })

  it('prioritizes the latest valid completed GPA Recording review over external records', () => {
    const input = context({
      reviews: [recordingReview(2.5), { ...recordingReview(0), completedAt: new Date('2026-10-22') }],
      gpa: { dpscd: { quartersAvailable: 6, cumulativeGpa: 3.7 }, optIn: { cumulativeGpa: 3.8 } }
    })
    expect(resolveGpa(input)).toEqual({ status: 'Complete', cumulativeGpa: 0, source: 'recording' })
    expect(buildReviewCompletionForSubmission(input.submission, [
      { stageId: 'recording', name: 'GPA Recording' }
    ], [{ ...recordingReview(0), stageName: '' }], input.gpa).resolvedGpa).toEqual({
      status: 'Complete', cumulativeGpa: 0, source: 'recording'
    })
  })

  it.each([[-1], [4.31], [''], ['not a GPA']])('rejects an invalid recording GPA of %s', (gpa) => {
    expect(resolveGpa(context({
      reviews: [recordingReview(gpa)],
      gpa: { dpscd: { quartersAvailable: 6, cumulativeGpa: 3.4 } }
    }))).toEqual({ status: 'Complete', cumulativeGpa: 3.4, source: 'dpscd' })
  })

  it('does not use incomplete, rejected, or stale recording reviews', () => {
    for (const review of [recordingReview(3.1, 'No'), recordingReview(3.1, 'Yes', false)]) {
      expect(resolveGpa(context({ reviews: [review] }))).toEqual({
        status: 'Incomplete', cumulativeGpa: null, source: null
      })
    }
    expect(resolveGpa(context({ reviews: [
      recordingReview(3.1),
      { ...recordingReview(4.8), completedAt: new Date('2026-10-22') }
    ] }))).toEqual({ status: 'Incomplete', cumulativeGpa: null, source: null })
  })

  it('uses DPSCD before Opt-In, and preserves insufficient-history statuses', () => {
    expect(resolveGpa(context({ gpa: {
      dpscd: { quartersAvailable: 6, cumulativeGpa: 3.2 },
      optIn: { cumulativeGpa: 3.8, enrolledMinTerms: 'yes' }
    } }))).toEqual({ status: 'Complete', cumulativeGpa: 3.2, source: 'dpscd' })
    expect(resolveGpa(context({ gpa: {
      dpscd: { quartersAvailable: 4, cumulativeGpa: 3.2 },
      optIn: { cumulativeGpa: 3.8, enrolledMinTerms: 'yes' }
    } }))).toEqual({ status: 'DPSCD Partial', cumulativeGpa: null, source: null })
    expect(resolveGpa(context({ gpa: { dpscd: { quartersAvailable: 4, cumulativeGpa: 3.2 } } }))).toEqual({
      status: 'DPSCD Partial', cumulativeGpa: null, source: null
    })
  })

  it('resolves an hs_upload DPSCD record as Complete without quarters, and Incomplete without a GPA', () => {
    expect(resolveGpa(context({ gpa: { dpscd: { importSource: 'hs_upload', cumulativeGpa: 3.4 } } }))).toEqual({
      status: 'Complete', cumulativeGpa: 3.4, source: 'dpscd'
    })
    expect(resolveGpa(context({ gpa: { dpscd: { importSource: 'hs_upload' } } }))).toEqual({
      status: 'Incomplete', cumulativeGpa: null, source: null
    })
  })

  it('uses a completed Partial GPA review after full sources, before partial fallback statuses', () => {
    const partial = {
      stageId: 'partial', stageName: 'Partial GPA', status: 'complete', mappedData: { PartialGPA: '2.9' }
    }
    expect(resolveGpa(context({ reviews: [partial], gpa: {
      dpscd: { quartersAvailable: 4 },
      optIn: { enrolledMinTerms: 'no', cumulativeGpa: 3 }
    } }))).toEqual({ status: 'Partial', cumulativeGpa: 2.9, source: 'partial' })
    expect(resolveGpa(context({ reviews: [{ ...partial, status: 'in_progress' }], gpa: {
      optIn: { enrolledMinTerms: 'no', cumulativeGpa: 3 }
    } }))).toEqual({ status: 'Opt-In Partial', cumulativeGpa: null, source: null })
    expect(resolveGpa(context({ reviews: [partial], gpa: {
      dpscd: { quartersAvailable: 6, cumulativeGpa: 3.6 }
    } })).source).toBe('dpscd')
    expect(resolveGpa(context({ reviews: [{ ...partial, mappedData: { PartialGPA: 4.4 } }] }))).toEqual({
      status: 'Incomplete', cumulativeGpa: null, source: null
    })
  })

  it('ignores legacy accepted document GPAs in official resolution', () => {
    const files = { runId: 'run-1', cumulativeGpa: 3.1, complete: true, multiplier: 1 }
    const legacyGpa = { dpscd: {}, files }
    expect(resolveGpa(context({ gpa: legacyGpa }))).toEqual({ status: 'Incomplete', cumulativeGpa: null, source: null })
    // Opt-In remains an official source.
    expect(resolveGpa(context({ gpa: { ...legacyGpa, optIn: { cumulativeGpa: 3.8 } } }))).toEqual({
      status: 'Complete', cumulativeGpa: 3.8, source: 'optIn'
    })
    // Document evidence never overrides a partial review.
    const partial = { stageId: 'p', stageName: 'Partial GPA', status: 'complete', mappedData: { PartialGPA: '2.5' } }
    expect(resolveGpa(context({ reviews: [partial], gpa: legacyGpa }))).toEqual({
      status: 'Partial', cumulativeGpa: 2.5, source: 'partial'
    })
    // Partial document evidence remains advisory.
    const partialFiles = { dpscd: {}, files: { ...files, complete: false, multiplier: 0.6 } }
    expect(resolveGpa(context({ gpa: partialFiles }))).toEqual({
      status: 'Incomplete', cumulativeGpa: null, source: null
    })
    // Without an accepted run the files data is also inert.
    const unaccepted = { dpscd: {}, files: { cumulativeGpa: 3.1 } }
    expect(resolveGpa(context({ gpa: unaccepted }))).toEqual({
      status: 'Incomplete', cumulativeGpa: null, source: null
    })
    // Recording remains the preferred official source.
    expect(resolveGpa(context({ reviews: [recordingReview(2.0)], gpa: legacyGpa }))).toEqual({
      status: 'Complete', cumulativeGpa: 2.0, source: 'recording'
    })
  })

  it('classifies an uploaded Opt-In GPA with explicitly insufficient attendance as Opt-In Partial', () => {
    const partial = context({
      submission: { ...context().submission, mappedFields: { CumulativeGPA: 3.5 } },
      gpa: { optIn: { enrolledMinTerms: 'no', enrolledMinTermsFlag: false, termsEnrolled: 2, cumulativeGpa: 3.2, multipleSchools: true } }
    })

    expect(deriveGpaStatus(partial)).toBe('Opt-In Partial')
    expect(evaluateCondition({ kind: 'gpaStatus', op: 'eq', value: 'Opt-In Partial' }, partial)).toBe(true)
    expect(evaluateCondition({ kind: 'gpaStatus', op: 'eq', value: 'OOD Partial' }, partial)).toBe(true)
    expect(deriveGpaStatus({ ...partial, gpaStatus: 'OOD Partial' })).toBe('Opt-In Partial')
    expect(buildReviewCompletionForSubmission(partial.submission, [], [], partial.gpa).gpaStatus).toBe('Opt-In Partial')
  })

  it('does not classify sufficient or unanswered Opt-In attendance as Opt-In Partial', () => {
    for (const attendance of ['yes', ''] as const) {
      expect(deriveGpaStatus(context({
        gpa: { optIn: { enrolledMinTerms: attendance, enrolledMinTermsFlag: attendance === 'yes', cumulativeGpa: 3.2 } }
      }))).toBe('Complete')
    }
    expect(deriveGpaStatus(context({ gpa: { dpscd: { quartersAvailable: 4 } } }))).toBe('DPSCD Partial')
    expect(deriveGpaStatus(context())).toBe('Incomplete')
  })

  it('builds a persistence-ready ledger from plain submission data', () => {
    const result = buildReviewCompletionForSubmission({
      submissionId: 'sub-1',
      mappedFields: {},
      isMapped: true,
      labelIds: [],
      currentStageId: 'essay'
    }, [stage('essay', 10, 'work', { statusRules: [{ name: 'default', status: 'Needs Two Reviews', complete: false }] })])

    expect(result.reviewCompletion).toEqual([expect.objectContaining({ stageId: 'essay', status: 'Needs Two Reviews', complete: false })])
  })

  it('ignores ConflictOfInterest=Yes reviews in status rules and completion', () => {
    const essay = stage('essay', 10, 'work', {
      statusRules: [
        { name: 'done', when: { all: [{ kind: 'reviewCount', stageId: 'essay', op: 'gte', value: 1 }] }, status: 'Essay Scoring Complete', complete: true },
        { name: 'default', status: 'Needs Two Reviews', complete: false }
      ]
    })
    const review = (conflict: string) => ({
      stageId: 'essay',
      status: 'complete',
      completedAt: '2026-01-01',
      mappedData: { ConflictOfInterest: conflict }
    })

    expect(isConflictOfInterestReview(review('Yes'))).toBe(true)
    expect(isConflictOfInterestReview(review('yes'))).toBe(true)
    expect(isConflictOfInterestReview(review('No'))).toBe(false)
    expect(isConflictOfInterestReview(review(''))).toBe(false)

    const conflicted = buildReviewCompletionForSubmission(
      { submissionId: 'sub-1', mappedFields: {}, isMapped: true },
      [essay],
      [review('Yes')]
    )
    expect(conflicted.reviewCompletion[0]).toMatchObject({ status: 'Needs Two Reviews', complete: false })

    const clean = buildReviewCompletionForSubmission(
      { submissionId: 'sub-1', mappedFields: {}, isMapped: true },
      [essay],
      [review('No')]
    )
    expect(clean.reviewCompletion[0]).toMatchObject({ status: 'Essay Scoring Complete', complete: true, required: true })
  })

  it('marks a mapped initial stage complete through its status rules', () => {
    const initial = stage('new', 0, 'initial', {
      statusRules: [
        { name: 'mapped', when: { all: [{ kind: 'mappedInitialForm', op: 'eq', value: true }] }, status: 'Mapped', complete: true },
        { name: 'default', status: 'Awaiting Initial Mapping', complete: false }
      ]
    })
    const mapped = computeReviewCompletion([initial, stage('essay', 10, 'work')], context())
    const unmapped = computeReviewCompletion([initial], context({
      submission: { ...context().submission, isMapped: false }
    }))

    expect(mapped.reviewCompletion[0]).toMatchObject({ stageId: 'new', required: true, status: 'Mapped', complete: true })
    expect(unmapped.reviewCompletion[0]).toMatchObject({ stageId: 'new', required: true, status: 'Awaiting Initial Mapping', complete: false })
  })

  it('holds a submission in an incomplete initial stage until its status rules complete it', () => {
    const initial = stage('new', 0, 'initial', {
      statusRules: [
        { name: 'reviewed', when: { all: [{ kind: 'reviewCount', stageId: 'new', op: 'gte', value: 1 }] }, status: 'Reviewed', complete: true },
        { name: 'default', status: 'Awaiting Review', complete: false }
      ]
    })
    const stages = [initial, stage('essay', 10, 'work', { requiredWhen: { all: [] } })]

    const held = routeSubmission(stages, context())
    expect(held).toMatchObject({ action: 'stay', reason: 'stage_incomplete', fromStageId: 'new' })

    const released = routeSubmission(stages, context({
      reviews: [{ stageId: 'new', status: 'complete', completedAt: '2026-01-01' }]
    }))
    expect(released).toMatchObject({ action: 'move', reason: 'next_required', toStageId: 'essay' })
  })

  it('does not run initial-stage outcome rules while the stage is incomplete', () => {
    const initial = stage('new', 0, 'initial', {
      statusRules: [{ name: 'default', status: 'Awaiting Review', complete: false }],
      outcomeRules: [{ name: 'skip', enabled: true, when: { operator: 'and', conditions: [] }, moveToStageId: 'essay' }]
    })
    const stages = [initial, stage('essay', 10, 'work')]

    expect(routeSubmission(stages, context())).toMatchObject({ action: 'stay', reason: 'stage_incomplete' })
  })

  it('selects the earliest of multiple required incomplete stages without warning', () => {
    const stages = [
      stage('essay', 10, 'work'),
      stage('new', 0, 'initial', { statusRules: [{ name: 'mapped', status: 'Mapped', complete: true }] }),
      stage('gpa', 5, 'work')
    ]
    const completion = computeReviewCompletion(stages, context())
    const decision = routeSubmission(stages, context())

    expect(completion.reviewCompletion.map(entry => entry.stageId)).toEqual(['new', 'gpa', 'essay'])
    expect(completion.diagnostics).toEqual([])
    expect(decision).toMatchObject({ action: 'move', reason: 'next_required', toStageId: 'gpa', diagnostics: [] })
  })

  it('routes a completed round-one IEP application to its earlier required stage', () => {
    const rounds = normalizeCycleRounds([
      { key: 'round-1', name: 'Round 1', order: 1, startDate: '2026-10-12', endDate: '2027-01-31' }
    ])
    const submission = { ...context().submission, mappedFields: { IEPorNPSPor504: 'IEP or NPSP', DPSCD: 'No' }, completedAt: new Date('2026-10-21') }
    const decision = routeSubmission([
      stage('new', 0, 'initial', { statusRules: [{ name: 'mapped', status: 'Mapped', complete: true }] }),
      stage('iep-completion', 1, 'work', { requiredWhen: { operator: 'and', conditions: [
        { kind: 'field', name: 'IEPorNPSPor504', op: 'eq', value: 'IEP or NPSP' },
        { kind: 'cycleRound', op: 'eq', value: 'round-1' },
        { kind: 'field', name: 'DPSCD', op: 'ne', value: 'Yes' }
      ] } }),
      stage('gpa-completion', 5, 'work', { requiredWhen: { operator: 'and', conditions: [{ kind: 'gpaStatus', op: 'eq', value: 'Incomplete' }] } })
    ], context({ submission, cycleRound: resolveSubmissionRound(submission, rounds).key }))

    expect(decision).toMatchObject({ action: 'move', toStageId: 'iep-completion', reason: 'next_required' })
  })

  it('keeps final stages incomplete for ledger reporting', () => {
    const result = computeReviewCompletion([
      stage('accepted', 100, 'final', {
        statusRules: [{ name: 'final', status: 'Accepted', complete: true }]
      })
    ], context())

    expect(result.reviewCompletion[0]).toMatchObject({ role: 'final', required: false, status: 'Accepted', complete: false })
  })

  it('calculates required stages even when routing execution is disabled', () => {
    const result = computeReviewCompletion([
      stage('essay', 10, 'work', {
        enabled: false,
        requiredWhen: { all: [] },
        statusRules: [{ name: 'default', status: 'Needs Essay Review', complete: false }]
      })
    ], context())

    expect(result.reviewCompletion[0]).toMatchObject({ required: true, status: 'Needs Essay Review', complete: false })
    expect(routeSubmission([
      stage('essay', 10, 'work', {
        enabled: false,
        requiredWhen: { all: [] }
      })
    ], context({ submission: { ...context().submission, currentStageId: undefined } }))).toMatchObject({ action: 'stay' })
  })

  it('selects GPA Pending while external data is missing', () => {
    const stages = [
      stage('gpa-pending', 20, 'hold', {
        requiredWhen: { all: [
          { kind: 'label', op: 'hasLabel', labelId: 'opt-in' },
          { kind: 'gpaRecord', source: 'any', exists: false }
        ] }
      }),
      stage('gpa-recording', 30, 'work', {
        requiredWhen: { all: [{ kind: 'gpaStatus', op: 'in', value: ['DPSCD Partial', 'Partial'] }] }
      })
    ]
    const result = computeReviewCompletion(stages, context({
      submission: { ...context().submission, labelIds: ['opt-in'] }
    }))

    expect(result.reviewCompletion).toEqual(expect.arrayContaining([
      expect.objectContaining({ stageId: 'gpa-pending', required: true, complete: false }),
      expect.objectContaining({ stageId: 'gpa-recording', required: false })
    ]))
  })

  it('clears GPA Pending and selects GPA Recording for insufficient DPSCD history', () => {
    const stages = [
      stage('gpa-pending', 20, 'hold', {
        requiredWhen: { all: [
          { kind: 'label', op: 'hasLabel', labelId: 'dpscd' },
          { kind: 'gpaRecord', source: 'dpscd', exists: false }
        ] }
      }),
      stage('gpa-recording', 30, 'work', {
        requiredWhen: { all: [
          { kind: 'gpaStatus', op: 'eq', value: 'DPSCD Partial' }
        ] },
        statusRules: [{ name: 'default', status: 'Needs GPA Recording', complete: false }]
      })
    ]
    const result = computeReviewCompletion(stages, context({
      submission: { ...context().submission, labelIds: ['dpscd'] },
      gpa: { dpscd: { quartersAvailable: 4 } }
    }))

    expect(result.reviewCompletion).toEqual([
      expect.objectContaining({ stageId: 'gpa-pending', required: false }),
      expect.objectContaining({ stageId: 'gpa-recording', required: true, status: 'Needs GPA Recording', complete: false })
    ])
  })

  it('keeps a stage required once a completed review exists, even when requiredWhen no longer matches', () => {
    const stages = [
      stage('gpa-recording', 30, 'work', {
        requiredWhen: { all: [{ kind: 'gpaStatus', op: 'eq', value: 'Incomplete' }] },
        statusRules: [{ name: 'done', when: { all: [{ kind: 'reviewCount', stageId: 'gpa-recording', op: 'gte', value: 1 }] }, status: 'Recorded', complete: true }]
      })
    ]
    const completed = context({ reviews: [{
      stageId: 'gpa-recording',
      stageName: 'GPA Recording',
      status: 'complete',
      completedAt: new Date('2026-10-21'),
      mappedData: {}
    }] })

    expect(deriveGpaStatus(completed)).toBe('Incomplete')
    expect(computeReviewCompletion(stages, context({ gpa: { dpscd: { quartersAvailable: 6, cumulativeGpa: 3.2 } } })).reviewCompletion[0]).toMatchObject({ required: false })
    expect(computeReviewCompletion(stages, { ...completed, gpa: { dpscd: { quartersAvailable: 6, cumulativeGpa: 3.2 } } }).reviewCompletion[0]).toMatchObject({ required: true })
  })

  it('requires GPA Recording until GPA and AbleToRecord are valid', () => {
    const recording = stage('gpa-recording', 30, 'work', {
      statusRules: [
        {
          name: 'complete',
          when: { all: [
            { kind: 'field', name: 'CumulativeGPA', op: 'gte', value: 0 },
            { kind: 'field', name: 'CumulativeGPA', op: 'lte', value: 4.3 },
            { kind: 'field', name: 'AbleToRecord', op: 'eq', value: 'Yes' }
          ] },
          status: 'GPA Complete',
          complete: true
        },
        { name: 'default', status: 'Needs GPA Recording', complete: false }
      ]
    })

    const incomplete = computeReviewCompletion([recording], context({
      submission: { ...context().submission, mappedFields: { CumulativeGPA: 4.1, AbleToRecord: 'No' } }
    }))
    const complete = computeReviewCompletion([recording], context({
      submission: { ...context().submission, mappedFields: { CumulativeGPA: 4.3, AbleToRecord: 'Yes' } }
    }))

    expect(incomplete.reviewCompletion[0]).toMatchObject({ complete: false, status: 'Needs GPA Recording' })
    expect(complete.reviewCompletion[0]).toMatchObject({ complete: true, status: 'GPA Complete' })
  })

  it('uses essay review count and spread to mark a third review needed', () => {
    const essay = stage('essay', 40, 'work', {
      statusRules: [
        {
          name: 'third',
          when: { all: [
            { kind: 'reviewCount', stageIds: ['essay'], op: 'eq', value: 2 },
            { kind: 'reviewSpread', stageId: 'essay', op: 'gte', value: 6 }
          ] },
          status: 'Needs Third Review',
          complete: false
        },
        { name: 'default', status: 'Needs Two Reviews', complete: false }
      ]
    })
    const result = computeReviewCompletion([essay], context({
      reviews: [
        { stageId: 'essay', score: 10, status: 'completed', completedAt: '2026-01-01' },
        { stageId: 'essay', score: 3, status: 'completed', completedAt: '2026-01-02' }
      ]
    }))

    expect(result.reviewCompletion[0]).toMatchObject({ status: 'Needs Third Review', complete: false })
  })

  it('selects only the DSA audition stage matching AuditionArea', () => {
    const stages = [
      stage('dance', 20, 'work', { requiredWhen: { all: [{ kind: 'field', name: 'AuditionArea', op: 'eq', value: 'Dance' }] } }),
      stage('vocal', 21, 'work', { requiredWhen: { all: [{ kind: 'field', name: 'AuditionArea', op: 'eq', value: 'Vocal Music' }] } })
    ]
    const result = computeReviewCompletion(stages, context({
      submission: { ...context().submission, mappedFields: { AuditionArea: 'Vocal Music' } }
    }))

    expect(result.reviewCompletion).toEqual([
      expect.objectContaining({ stageId: 'dance', required: false }),
      expect.objectContaining({ stageId: 'vocal', required: true })
    ])
  })

  it('moves from NO EXAM to Ready for Placement when HSPT is linked', () => {
    const stages = [
      stage('no-exam', 90, 'hold', {
        requiredWhen: { all: [
          { kind: 'pipelinePrerequisitesComplete' },
          { kind: 'hsptLinked', exists: false }
        ] }
      }),
      stage('ready', 100, 'work', {
        requiredWhen: { all: [
          { kind: 'pipelinePrerequisitesComplete' },
          { kind: 'hsptLinked', exists: true }
        ] }
      })
    ]
    const result = routeSubmission(stages, context({
      submission: { ...context().submission, currentStageId: 'no-exam', hsptResultId: 'hspt-1' },
      prerequisitesComplete: true
    }))

    expect(result).toMatchObject({ action: 'move', toStageId: 'ready', reason: 'next_required' })
  })

  it('applies App-HS outcome overrides before next-stage selection', () => {
    const decision = stage('decision', 20, 'work', {
      outcomeRules: [{
        name: 'decline',
        enabled: true,
        when: { all: [{ kind: 'reviewScore', stageId: 'decision', op: 'eq', value: -5 }] },
        moveToStageId: 'declined'
      }]
    })
    const declined = stage('declined', 30, 'final')
    const result = routeSubmission([decision, declined], context({
      submission: { ...context().submission, currentStageId: 'decision' },
      reviews: [{ stageId: 'decision', score: -5, status: 'completed', completedAt: '2026-01-01' }]
    }))

    expect(result).toMatchObject({ action: 'move', toStageId: 'declined', reason: 'outcome' })
  })

  it('still reports an outcome rule targeting a missing stage', () => {
    const result = routeSubmission([
      stage('new', 0, 'initial', {
        statusRules: [{ name: 'mapped', status: 'Mapped', complete: true }],
        outcomeRules: [{
          name: 'missing destination',
          enabled: true,
          when: { operator: 'and', conditions: [] },
          moveToStageId: 'missing'
        }]
      }),
      stage('essay', 10, 'work')
    ], context())

    expect(result).toMatchObject({
      action: 'stay',
      reason: 'invalid_target',
      diagnostics: [{ code: 'invalid_target_stage', stageIds: ['missing'] }]
    })
  })

  it('limits withdrawn submissions to the Withdrawn Application stage and system move', () => {
    const withdrawnStage = { ...stage('withdrawn', 99, 'final', { enabled: false }), name: 'Withdrawn Application' }
    const stages = [
      stage('new', 0, 'initial'),
      stage('essay', 10, 'work'),
      withdrawnStage
    ]
    const withdrawn = context({ submission: { ...context().submission, status: 'Withdrawn', currentStageId: 'essay' } })

    const completion = computeReviewCompletion(stages, withdrawn)
    expect(completion.diagnostics).toEqual([])
    expect(completion.reviewCompletion.filter(entry => entry.required)).toEqual([
      expect.objectContaining({ stageId: 'withdrawn', status: 'Withdrawn', complete: false })
    ])
    expect(routeSubmission(stages, withdrawn)).toMatchObject({ action: 'move', reason: 'withdrawn', toStageId: 'withdrawn' })
  })

  it('marks the withdrawn stage complete only when the submission is already there', () => {
    const withdrawnStage = { ...stage('withdrawn', 99, 'final', { enabled: false }), name: 'Withdrawn Application' }
    const withdrawn = context({ submission: { ...context().submission, status: 'withdrawn', currentStageId: 'withdrawn' } })

    expect(computeReviewCompletion([withdrawnStage], withdrawn).reviewCompletion[0]).toMatchObject({
      stageId: 'withdrawn',
      required: true,
      status: 'Withdrawn',
      complete: true
    })
    expect(routeSubmission([withdrawnStage], withdrawn)).toMatchObject({ action: 'stay', reason: 'already_current' })
  })

  it('evaluates schoolSelected against choice fields, aliases, and missing schools', () => {
    const schools = [
      { id: 's1', name: 'Cass Tech', aliases: ['Cass Technical', 'Cass'] },
      { id: 's2', name: 'Renaissance', aliases: [] }
    ]
    const ctx = context({
      submission: { ...context().submission, mappedFields: { SecondChoiceSchool: '  cass   technical  ' } },
      schools,
      preferenceFields: ['FirstChoiceSchool', 'SecondChoiceSchool']
    })
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's1' }, ctx)).toBe(true)
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's1', value: false }, ctx)).toBe(false)
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's2' }, ctx)).toBe(false)
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's2', value: false }, ctx)).toBe(true)
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 'missing' }, ctx)).toBe(false)
    // Falls back to the default preference fields when none are configured.
    const fallback = context({
      submission: { ...context().submission, mappedFields: { FifthChoiceSchool: 'Renaissance' } },
      schools
    })
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's2' }, fallback)).toBe(true)
    // Without a school catalog the condition never matches.
    expect(evaluateCondition({ kind: 'schoolSelected', schoolId: 's1' }, context())).toBe(false)
  })

  it('does not fail withdrawn evaluation when the Withdrawn Application stage is missing', () => {
    const withdrawn = context({ submission: { ...context().submission, status: 'Withdrawn' } })
    const completion = computeReviewCompletion([stage('essay', 10, 'work')], withdrawn)
    const decision = routeSubmission([stage('essay', 10, 'work')], withdrawn)

    expect(completion.reviewCompletion.every(entry => !entry.required)).toBe(true)
    expect(decision).toMatchObject({ action: 'stay', reason: 'no_required_stage' })
    expect(decision.diagnostics).toEqual([expect.objectContaining({ code: 'missing_withdrawn_stage' })])
  })
})
