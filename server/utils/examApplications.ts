export function isExamHsApplicationName(name: string | undefined): boolean {
  const normalized = (name || '').trim().replace(/\s+/g, ' ').toLowerCase()
  return ['9th grade', 'current hs'].includes(normalized)
    || /^9th grade exam hs application\s*-\s*fall(?: \d{4})?$/.test(normalized)
    || /^exam high school application for current high school students(?: \d{4})?$/.test(normalized)
}
