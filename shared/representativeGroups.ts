export const REPRESENTATIVE_GROUPS = [
  { value: 'decision', label: 'Decision' },
  { value: 'petition', label: 'Petition' },
  { value: 'essay', label: 'Essay' },
  { value: 'enrollment', label: 'Enrollment' }
] as const

export type RepresentativeGroup = typeof REPRESENTATIVE_GROUPS[number]['value']

export const REPRESENTATIVE_GROUP_VALUES = REPRESENTATIVE_GROUPS.map(group => group.value)

export const representativeGroupLabel = (value: string) =>
  REPRESENTATIVE_GROUPS.find(group => group.value === value)?.label || value
