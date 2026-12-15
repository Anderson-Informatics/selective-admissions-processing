import { ApplicationModel } from '../models/Application'
import { normalizeScoringConfig } from './scoreCompilation'

export type GpaImportSource = 'dpscd_api' | 'hs_upload'

/**
 * Per-application GPA ingestion routing. An application's submissions are
 * written by exactly one ingestion: the DPSCD JSON API ('dpscd_api', the
 * default) or the manual SIS CSV upload ('hs_upload').
 */
export async function loadGpaImportScope(cycleId: string): Promise<Map<string, GpaImportSource>> {
  const applications = await ApplicationModel.find({ cycleId }).select('scoring').lean()
  return new Map(applications.map(application => [
    String(application._id),
    normalizeScoringConfig(application.scoring).gpaImportSource || 'dpscd_api'
  ]))
}
