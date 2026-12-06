export type PlaylistPhase = 'searching' | 'cancelling' | 'updating'

export interface PlaylistJob {
  controller: AbortController
  phase: PlaylistPhase
}

export const activeJobs = new Map<string, PlaylistJob>()
