import { describe, expect, it } from 'vitest'
import {
  assignGroups,
  assessExamMember,
  resolveExamReviews,
  classifySpecialGroup,
  detectSessions,
  examSeasonYear,
  examSessionForSubmission,
  examSessionTokens,
  formatSessionDateLong,
  formatSessionDateShort,
  resolveSessionDate,
  EXAM_GROUP_DEFS,
  normalizeExamSchedulingConfig,
  type LabelInfo,
  type SchedulableSubmission
} from './examScheduling'

const labels: LabelInfo[] = [
  { externalId: 'hspt-jan', name: 'HSPT Jan 10' },
  { externalId: 'hspt-feb', name: 'HSPT Feb 7' },
  { externalId: 'iep', name: 'IEP' },
  { externalId: '504', name: '504 Plan' },
  { externalId: 'mll', name: 'MLL' },
  { externalId: 'exam-a', name: 'Exam - A' },
  { externalId: 'exam-d', name: 'Exam - D' },
  { externalId: 'green', name: '00-Green' },
  { externalId: 'blue', name: '00-Blue' },
  { externalId: 'resched', name: '00-Reschedule Exam' }
]

const baseConfig = () => normalizeExamSchedulingConfig({
  iep504LabelIds: ['iep', '504'],
  mllLabelId: 'mll',
  groups: {
    'A-green': { min: 2, max: 3 },
    'A-blue': { min: 2, max: 3 },
    'B-green': { min: 0, max: 3 },
    'B-blue': { min: 0, max: 3 },
    'C-green': { min: 0, max: 3 },
    'C-blue': { min: 0, max: 3 },
    'D': { min: 0, max: 3 },
    'E': { min: 0, max: 3 },
    'F': { min: 0, max: 3 },
    'G': { min: 0, max: 3 }
  }
})

const sub = (id: string, overrides: Partial<SchedulableSubmission> = {}): SchedulableSubmission => ({
  submissionId: id,
  status: 'submitted',
  labelIds: ['hspt-jan'],
  reviewCompletion: [],
  ...overrides
})

const completeIepLedger = [{ name: 'IEP Review', required: true, complete: true }]

describe('resolveExamReviews', () => {
  it('selects completed reviews by application and stage identity, ignoring newer drafts', () => {
    const submission = sub('s', { applicationId: 'app' })
    const stages = [{ applicationId: 'app', stageId: 'iep', name: 'IEP Review' }]
    const completed = { applicationId: 'app', stageId: 'iep', status: 'completed', completedAt: '2026-01-01', mappedData: { CompleteIEP: 'Yes' } }
    const result = resolveExamReviews(submission, [
      completed,
      { applicationId: 'app', stageId: 'iep', status: 'draft', createdAt: '2026-02-01' },
      { applicationId: 'other', stageId: 'iep', status: 'complete', completedAt: '2026-03-01' },
      { applicationId: 'app', stageId: 'foreign', stageName: 'IEP Review', status: 'complete', completedAt: '2026-04-01' }
    ], stages)
    expect(result.actual).toEqual(completed)
    expect(result.iep).toEqual(completed)
    expect(result.plan504).toBeUndefined()
    expect(result.completion).toBeUndefined()
  })

  it('keeps individual review types and the latest combined actual assessment', () => {
    const iep = { stageName: 'IEP Review', status: 'complete', completedAt: '2026-01-01' }
    const plan504 = { stageName: '504 Review', status: 'complete', completedAt: '2026-02-01' }
    const completion = { stageName: 'IEP/ 504 Completion', status: 'completed' }
    const mll = { stageName: 'MLL Review', status: 'complete' }
    const result = resolveExamReviews(sub('s'), [iep, plan504, completion, mll])
    expect(result).toMatchObject({ iep, plan504, actual: plan504, completion, mll })
  })
})

describe('detectSessions', () => {
  it('counts session labels and skips withdrawn submissions', () => {
    const result = detectSessions([
      sub('a'), sub('b'), sub('c', { labelIds: ['hspt-feb'] }),
      sub('w', { status: 'Withdrawn' })
    ], labels, '^HSPT\\s+')
    expect(result).toEqual([
      { labelId: 'hspt-feb', name: 'HSPT Feb 7', count: 1 },
      { labelId: 'hspt-jan', name: 'HSPT Jan 10', count: 2 }
    ])
  })
})

describe('classifySpecialGroup', () => {
  const config = baseConfig()

  it('returns white when an actual review is missing without an explicit Completion No', () => {
    const submission = sub('x', {
      labelIds: ['hspt-jan', 'iep'],
      reviewCompletion: [{ name: 'IEP Review', required: true, complete: false }]
    })
    expect(classifySpecialGroup(submission, [], config)).toBe('IEP504')
  })

  it('returns white when an IEP-labeled submission has no required Completion stage', () => {
    expect(classifySpecialGroup(sub('x', { labelIds: ['hspt-jan', '504'] }), [], config)).toBe('IEP504')
  })

  it('returns null (general pool) when accommodations say none required', () => {
    const submission = sub('x', { labelIds: ['hspt-jan', 'iep'], reviewCompletion: completeIepLedger })
    const reviews = [{ stageName: 'IEP Review', completedAt: new Date(), mappedData: { Accommodations: 'No Accommodations Required' } }]
    expect(classifySpecialGroup(submission, reviews, config)).toBeNull()
  })

  it('returns IEP504 for a completed review with real accommodations', () => {
    const submission = sub('x', { labelIds: ['hspt-jan', 'iep'], reviewCompletion: completeIepLedger })
    const reviews = [{ stageName: 'IEP Review', completedAt: new Date(), mappedData: { Accommodations: 'Extended time' } }]
    expect(classifySpecialGroup(submission, reviews, config)).toBe('IEP504')
  })

  it('returns MLL for the MLL label, but IEP/504 wins when both apply', () => {
    expect(classifySpecialGroup(sub('x', { labelIds: ['hspt-jan', 'mll'] }), [], config)).toBe('MLL')
    const both = sub('x', { labelIds: ['hspt-jan', 'mll', 'iep'], reviewCompletion: completeIepLedger })
    const reviews = [{ stageName: 'IEP Review', completedAt: new Date(), mappedData: { Accommodations: 'Extended time' } }]
    expect(classifySpecialGroup(both, reviews, config)).toBe('IEP504')
  })
})

describe('assignGroups', () => {
  const run = (submissions: SchedulableSubmission[], config = baseConfig(), reviews = new Map()) =>
    assignGroups({ submissions, labels, reviewsBySubmission: reviews, sessionLabelId: 'hspt-jan', config, random: () => 0.5 })

  it('keeps pre-assigned Exam+color groups', () => {
    const result = run([sub('keep', { labelIds: ['hspt-jan', 'exam-a', 'green'] })])
    expect(result.groups['A-green']).toEqual(['keep'])
  })

  it('keeps pre-assigned letter-only groups for D–G', () => {
    const result = run([sub('keep', { labelIds: ['hspt-jan', 'exam-d'] })])
    expect(result.groups.D).toEqual(['keep'])
  })

  it('returns letter-only A–C submissions to the pool with a diagnostic', () => {
    const result = run([sub('x', { labelIds: ['hspt-jan', 'exam-a'] })])
    expect(result.diagnostics.some(d => d.includes('no 00-Green/00-Blue'))).toBe(true)
    expect(result.assignments.x).toBeDefined()
  })

  it('fills groups to min first, then balances without exceeding max', () => {
    const submissions = Array.from({ length: 8 }, (_, i) => sub(`s${i}`))
    const result = run(submissions)
    expect(result.groups['A-green']!.length).toBeGreaterThanOrEqual(2)
    expect(result.groups['A-blue']!.length).toBeGreaterThanOrEqual(2)
    const counts = Object.entries(result.groups)
      .filter(([key]) => EXAM_GROUP_DEFS.find(d => d.key === key)?.schedulable)
      .map(([, ids]) => ids.length)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2)
    for (const def of EXAM_GROUP_DEFS.filter(d => d.schedulable)) {
      expect(result.groups[def.key]!.length).toBeLessThanOrEqual(3)
    }
  })

  it('balances above the minimum so different mins stay offset', () => {
    const config = baseConfig()
    for (const key of Object.keys(config.groups.king)) config.groups.king[key] = { min: 0, max: 0 }
    config.groups.king['A-green'] = { min: 2, max: 10 }
    config.groups.king['A-blue'] = { min: 4, max: 10 }
    const submissions = Array.from({ length: 10 }, (_, i) => sub(`s${i}`))
    const result = run(submissions, config)
    expect(result.groups['A-green']!.length + result.groups['A-blue']!.length).toBe(10)
    // min-fill leaves 2/4; balancing above the min keeps the +2 offset → 4/6
    expect(result.groups['A-blue']!.length - result.groups['A-green']!.length).toBe(2)
  })

  it('overflows to Exam H when all groups are at max', () => {
    const config = baseConfig()
    for (const key of Object.keys(config.groups.king)) config.groups.king[key] = { min: 0, max: 1 }
    const submissions = Array.from({ length: 15 }, (_, i) => sub(`s${i}`))
    const result = run(submissions, config)
    expect(result.groups.H!.length).toBe(15 - 10)
    expect(result.diagnostics.some(d => d.includes('overflowed'))).toBe(true)
  })

  it('sends rescheduled submissions to Exam G up to its max, then Exam H', () => {
    const config = baseConfig()
    config.groups.king.G = { min: 0, max: 2 }
    const submissions = [1, 2, 3].map(i => sub(`r${i}`, { labelIds: ['hspt-jan', 'resched'] }))
    const result = run(submissions, config)
    expect(result.groups.G).toEqual(['r1', 'r2'])
    expect(result.groups.H).toEqual(['r3'])
    expect(result.diagnostics.some(d => d.includes('rescheduled'))).toBe(true)
    for (const id of ['r1', 'r2', 'r3']) expect(result.members[id]!.rescheduled).toBe(true)
  })

  it('lets special-group classification win over the reschedule label', () => {
    const mll = sub('mll', { labelIds: ['hspt-jan', 'mll', 'resched'] })
    const result = run([mll])
    expect(result.groups.MLL).toEqual(['mll'])
    expect(result.groups.G).toEqual([])
  })

  it('still blocks rescheduled submissions on a missing required Completion form', () => {
    const blocked = sub('blocked', {
      applicationId: 'app',
      labelIds: ['hspt-jan', 'iep', 'resched'],
      reviewCompletion: [{ stageId: 'completion', name: 'IEP/ 504 Completion', required: true, complete: true }]
    })
    const stages = [{ applicationId: 'app', stageId: 'completion', name: 'IEP/ 504 Completion' }]
    const result = assignGroups({ submissions: [blocked], labels, reviewsBySubmission: new Map(), sessionLabelId: 'hspt-jan', config: baseConfig(), stages })
    expect(result.unassignedIds).toEqual(['blocked'])
    expect(result.groups.G).toEqual([])
  })

  it('excludes withdrawn submissions', () => {
    const result = run([sub('w', { status: 'Withdrawn' }), sub('a')])
    expect(result.assignments.w).toBeUndefined()
    expect(result.assignments.a).toBeDefined()
  })

  it('routes special groups before pooling', () => {
    const red = sub('red', { labelIds: ['hspt-jan', 'iep'], reviewCompletion: [{ name: 'IEP Review', required: true, complete: false }] })
    const mll = sub('mll', { labelIds: ['hspt-jan', 'mll'] })
    const result = run([red, mll], baseConfig(), new Map([
      ['red', [{ stageName: 'IEP/ 504 Completion', status: 'completed', mappedData: { CompleteIEP504: 'No' } }]]
    ]))
    expect(result.groups.RED).toEqual(['red'])
    expect(result.groups.MLL).toEqual(['mll'])
  })
})

describe('Completion form prerequisite', () => {
  const config = baseConfig()
  const student = sub('blocked', {
    applicationId: 'app',
    labelIds: ['hspt-jan', 'iep', 'mll', 'exam-a', 'green'],
    reviewCompletion: [
      { stageId: 'completion', name: 'IEP/ 504 Completion', required: true, complete: true },
      { stageId: 'actual', name: 'IEP Review', required: true, complete: true }
    ]
  })
  const actual = { applicationId: 'app', stageId: 'actual', stageName: 'IEP Review', status: ' Completed ', mappedData: { Accommodations: 'Extended time' } }
  const completion = { applicationId: 'app', stageId: 'completion', stageName: 'IEP/504 Completion Review', status: 'complete', mappedData: { CompleteIEP504: 'No' } }

  it('excludes blockers before preassignment, MLL and actual-review classification', () => {
    const result = assignGroups({ submissions: [student, sub('general')], labels, reviewsBySubmission: new Map([['blocked', [actual]]]), sessionLabelId: 'hspt-jan', config })
    expect(result.unassignedIds).toEqual(['blocked'])
    expect(result.assignments.blocked).toBeUndefined()
    expect(Object.values(result.groups).flat()).toEqual(['general'])
    expect(Object.keys(result.assignments).length + result.unassignedIds.length).toBe(2)
  })

  it('accepts a completed No form despite an incomplete ledger and warns about the actual review', () => {
    const detail = assessExamMember({ ...student, reviewCompletion: student.reviewCompletion!.map(entry => ({ ...entry, complete: false })) }, [completion], config)
    expect(detail.completionBlocked).toBe(false)
    expect(detail.specialGroup).toBe('RED')
    expect(detail.missingRequiredReviews).toEqual(['IEP Review'])
    expect(detail.accommodations).toEqual([])
  })

  it.each(['Yes', '', undefined])('uses white for a completed Completion form answering %s without an actual review', (answer) => {
    const detail = assessExamMember(student, [{ ...completion, mappedData: { CompleteIEP504: answer } }], config)
    expect(detail.completionBlocked).toBe(false)
    expect(detail.specialGroup).toBe('IEP504')
    expect(detail.reviewNeeded).toBe(true)
  })

  it('lets an actual review override No only after the prerequisite is satisfied', () => {
    expect(assessExamMember(student, [completion, actual], config).specialGroup).toBe('IEP504')
    const none = { ...actual, mappedData: { Accommodations: config.noAccommodationsValue } }
    expect(assessExamMember(student, [completion, none], config).specialGroup).toBeNull()
    expect(assessExamMember(student, [none], config).completionBlocked).toBe(true)
  })

  it('does not accept draft forms, another application, or another stage with the same name', () => {
    for (const invalid of [
      { ...completion, status: 'draft' },
      { ...completion, applicationId: 'other' },
      { ...completion, stageId: 'other' }
    ]) expect(assessExamMember(student, [invalid], config).completionBlocked).toBe(true)
  })

  it('uses per-application stage metadata instead of stale review names', () => {
    const stages = [{ applicationId: 'app', stageId: 'completion', name: 'IEP/ 504 Completion' }]
    expect(assessExamMember(student, [{ ...completion, stageName: 'stale', status: 'draft', completedAt: new Date() }], config, stages).completionBlocked).toBe(false)
  })

  it('exempts non-required and unlabeled students', () => {
    expect(assessExamMember({ ...student, labelIds: ['hspt-jan'] }, [], config).completionBlocked).toBe(false)
    expect(assessExamMember({ ...student, reviewCompletion: [] }, [], config).completionBlocked).toBe(false)
  })

  it('ignores other dates and withdrawn blockers', () => {
    const result = assignGroups({ submissions: [{ ...student, status: 'Withdrawn' }, { ...student, submissionId: 'other', labelIds: ['iep', 'hspt-feb'] }], labels, reviewsBySubmission: new Map(), sessionLabelId: 'hspt-jan', config })
    expect(result.unassignedIds).toEqual([])
    expect(result.members).toEqual({})
  })

  it('selects the latest completed Completion form and exposes both accommodation sources', () => {
    const reviews = [
      { ...completion, completedAt: '2026-01-01' },
      { ...completion, completedAt: '2026-02-01', mappedData: { CompleteIEP504: 'Yes' } }
    ]
    expect(assessExamMember(student, reviews, config).specialGroup).toBe('IEP504')
    const detail = assessExamMember(student, [...reviews, actual, { stageName: 'MLL Review', status: 'complete', mappedData: { MLLAccommodations: 'Dictionary' } }], config)
    expect(detail.accommodations.map(item => item.value)).toEqual(['Extended time', 'Dictionary'])
  })
})

describe('resolveSessionDate', () => {
  // "Now" is mid-November 2026 in Detroit.
  const now = new Date('2026-11-15T12:00:00-05:00')

  it('uses the current year for upcoming dates', () => {
    const date = resolveSessionDate('HSPT Nov 21', now)!
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 10, 21])
  })

  it('rolls to next year when the date has passed', () => {
    const date = resolveSessionDate('HSPT Nov 7', now)!
    expect(date.getFullYear()).toBe(2027)
  })

  it('formats long and short dates', () => {
    expect(formatSessionDateLong('HSPT Nov 21', now)).toBe('Saturday, November 21, 2026')
    expect(formatSessionDateShort('HSPT Nov 21', now)).toBe('11/21/2026')
  })

  it('returns null for unparseable names', () => {
    expect(resolveSessionDate('HSPT Session A', now)).toBeNull()
  })

  it('anchors Jul–Dec months to the season year even when the date has passed', () => {
    const date = resolveSessionDate('HSPT Nov 21', new Date('2026-12-01T12:00:00-05:00'), 2026)!
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 10, 21])
  })

  it('anchors Jan–Jun months to the year after the season year', () => {
    const date = resolveSessionDate('HSPT Jan 10', new Date('2026-12-01T12:00:00-05:00'), 2026)!
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2027, 0, 10])
  })

  it('maps academic-year cycle labels to the preceding fall exam season', () => {
    // Cycle "2027-2028" enrolls students in fall 2027; exams run Nov 2026–spring 2027.
    expect(examSeasonYear('2027-2028')).toBe(2026)
    expect(examSeasonYear('2026-2027')).toBe(2025)
    expect(examSeasonYear('2026')).toBe(2025)
    expect(examSeasonYear(undefined)).toBeUndefined()
    expect(examSeasonYear('')).toBeUndefined()
  })
})

describe('examSessionTokens / examSessionForSubmission', () => {
  const config = normalizeExamSchedulingConfig({
    testDurations: { iep504: 'about 4.5 hours', mll: 'about 4 hours', general: 'about 3 hours' },
    groups: { RED: { min: 0, max: 0, note: 'Please bring a copy of your IEP.' } },
    schedules: {
      'hspt-jan': { sessionLabelId: 'hspt-jan', sessionName: 'HSPT Jan 10', generatedAt: 'x', assignments: { s1: 'B-green', s2: 'RED' } }
    }
  })

  it('emits group tokens', () => {
    const now = new Date('2026-11-15T12:00:00-05:00')
    expect(examSessionTokens('B-green', 'HSPT Jan 10', config, now)).toMatchObject({
      label: 'Exam - B', arrivalTime: '9:20 a.m.', entrance: 'Main Entrance', date: 'Sunday, January 10, 2027'
    })
    expect(examSessionTokens('RED', 'HSPT Jan 10', config).note).toBe('Please bring a copy of your IEP.')
  })

  it('emits entrance-specific location text and markup', () => {
    const main = examSessionTokens('B-green', 'HSPT Jan 10', config)
    expect(main.location).toContain('You will enter the building at the Main Entrance')
    expect(main.locationHtml).toContain('<strong>Main Entrance</strong>')
    const quote = main.locationHtml.match(/<blockquote><p[^>]*>(.*?)<\/p><\/blockquote>/)![1]
    expect(quote).toBe('You will enter the building at the <strong>Main Entrance</strong>, which is in the center of the building, where you can see the flagpoles.')
    const entry = main.locationHtml.match(/<\/blockquote>(.*)$/)![1]
    expect(entry).toMatch(/<strong>Building Entry<\/strong> — Students should enter through the Main Entrance\./)
    const pa = examSessionTokens('B-blue', 'HSPT Jan 10', config)
    expect(pa.location).toContain('Performing Arts Entrance')
    expect(pa.locationHtml).toContain('<strong>Performing Arts Entrance</strong>')
    expect(examSessionTokens('unknown', 'HSPT Jan 10', config).location).toBe('')
  })

  it('emits the configured test duration per group category', () => {
    expect(examSessionTokens('B-green', 'HSPT Jan 10', config).testDuration).toBe('about 3 hours')
    expect(examSessionTokens('H', 'HSPT Jan 10', config).testDuration).toBe('about 3 hours')
    expect(examSessionTokens('IEP504', 'HSPT Jan 10', config).testDuration).toBe('about 4.5 hours')
    expect(examSessionTokens('RED', 'HSPT Jan 10', config).testDuration).toBe('about 4.5 hours')
    expect(examSessionTokens('MLL', 'HSPT Jan 10', config).testDuration).toBe('about 4 hours')
    expect(examSessionTokens('unknown', 'HSPT Jan 10', config).testDuration).toBe('')
  })

  it('resolves a persisted assignment for a submission', () => {
    expect(examSessionForSubmission('s1', config)?.label).toBe('Exam - B')
    expect(examSessionForSubmission('s2', config)?.label).toBe('00-Red')
    expect(examSessionForSubmission('nope', config)).toBeUndefined()
  })

  it('resolves Mumford schedules via the stored location', () => {
    const mumfordConfig = normalizeExamSchedulingConfig({
      schedules: {
        'hspt-jan': { sessionLabelId: 'hspt-jan', sessionName: 'HSPT Jan 10', generatedAt: 'x', location: 'mumford', assignments: { s1: 'B' } }
      }
    })
    expect(examSessionForSubmission('s1', mumfordConfig)).toMatchObject({
      label: 'Exam - B', arrivalTime: '4:50 p.m.', entrance: 'Main Entrance'
    })
    expect(examSessionForSubmission('s1', mumfordConfig)?.location).toContain('Mumford High School')
  })
})

describe('Mumford location', () => {
  const mumfordConfig = () => normalizeExamSchedulingConfig({
    iep504LabelIds: ['iep', '504'],
    mllLabelId: 'mll',
    groups: {
      mumford: {
        A: { min: 0, max: 3 },
        B: { min: 0, max: 3 },
        C: { min: 0, max: 3 },
        D: { min: 0, max: 3 },
        E: { min: 0, max: 2 }
      }
    }
  })
  const runMumford = (submissions: SchedulableSubmission[], config = mumfordConfig(), reviews = new Map()) =>
    assignGroups({ submissions, labels, reviewsBySubmission: reviews, sessionLabelId: 'hspt-jan', config, location: 'mumford', random: () => 0.5 })

  it('treats legacy flat group bounds as King bounds', () => {
    const config = mumfordConfig()
    expect(config.groups.king['A-green']).toMatchObject({ min: 50, max: 70 })
    expect(config.groups.mumford.A).toMatchObject({ min: 0, max: 3 })
    const legacy = normalizeExamSchedulingConfig({ groups: { D: { min: 5, max: 9 } } })
    expect(legacy.groups.king.D).toMatchObject({ min: 5, max: 9 })
    expect(legacy.groups.mumford.D).toMatchObject({ min: 60, max: 80 })
  })

  it('pre-assigns letter-only labels directly without a color split', () => {
    const result = runMumford([sub('keep', { labelIds: ['hspt-jan', 'exam-a'] })])
    expect(result.groups.A).toEqual(['keep'])
    expect(result.diagnostics.some(d => d.includes('no 00-Green/00-Blue'))).toBe(false)
  })

  it('keeps special groups and emits Mumford tokens', () => {
    const mll = sub('mll', { labelIds: ['hspt-jan', 'mll'] })
    const result = runMumford([mll])
    expect(result.groups.MLL).toEqual(['mll'])
    const tokens = examSessionTokens('C', 'HSPT Jan 10', mumfordConfig(), undefined, undefined, 'mumford')
    expect(tokens).toMatchObject({ label: 'Exam - C', arrivalTime: '5:10 p.m.', entrance: 'Main Entrance' })
    expect(tokens.location).toContain('Mumford High School')
  })

  it('sends all rescheduled submissions to Exam F, the last session of the day', () => {
    const submissions = [1, 2, 3].map(i => sub(`r${i}`, { labelIds: ['hspt-jan', 'resched'] }))
    const result = runMumford(submissions)
    expect(result.groups.F).toEqual(['r1', 'r2', 'r3'])
    expect(result.groups.E).toEqual([])
  })

  it('never schedules reschedules earlier than the general pool', () => {
    const submissions = [
      ...Array.from({ length: 20 }, (_, i) => sub(`s${i}`)),
      sub('resched', { labelIds: ['hspt-jan', 'resched'] })
    ]
    const result = runMumford(submissions)
    expect(result.groups.F).toContain('resched')
    expect(result.groups.E).not.toContain('resched')
  })

  it('overflows the general pool to Exam F', () => {
    const submissions = Array.from({ length: 20 }, (_, i) => sub(`s${i}`))
    const result = runMumford(submissions)
    for (const key of ['A', 'B', 'C', 'D']) expect(result.groups[key]!.length).toBe(3)
    expect(result.groups.E!.length).toBe(2)
    expect(result.groups.F!.length).toBe(20 - 14)
  })
})
