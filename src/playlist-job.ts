export type PlaylistPhase = 'searching' | 'cancelling' | 'updating'

export interface PlaylistJob {
  controller: AbortController
  phase: PlaylistPhase
}

export const activeJobs = new Map<string, PlaylistJob>()

const emptySearches = new Map<string, NodeJS.Timeout>()

export function clearSearchResult(user: string) {
  clearTimeout(emptySearches.get(user))
  emptySearches.delete(user)
}

export function reportEmptySearch(user: string) {
  clearSearchResult(user)
  emptySearches.set(user, setTimeout(() => emptySearches.delete(user), 30_000).unref())
}

export function playlistPhase(user: string) {
  return activeJobs.get(user)?.phase ?? (emptySearches.has(user) ? 'noNewTracks' : 'idle')
}
