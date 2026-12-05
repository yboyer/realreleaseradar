interface ArtistCredits {
  artists?: { id: string }[]
}

export interface CatalogTrack extends ArtistCredits {
  uri?: string
}

interface TrackSelection {
  followedArtists: ReadonlySet<string>
  includeFeaturing: boolean
  publishedTracks: ReadonlySet<string>
}

function includesGuestAppearances(user: { appears_on?: boolean }) {
  return user.appears_on !== false
}

function isInReleaseWindow(releaseDate: string | undefined, from: number, through: number) {
  const date = Date.parse(releaseDate ?? '')
  return date >= from && date <= through
}

function selectTrackUris(
  album: ArtistCredits,
  tracks: (CatalogTrack | null)[],
  { followedArtists, publishedTracks, includeFeaturing }: TrackSelection
) {
  const selected = new Set<string>()
  const creditsFollowedArtist = (item: ArtistCredits | null) =>
    item?.artists?.some(artist => followedArtists.has(artist.id))
  if (!creditsFollowedArtist(album) && !(includeFeaturing && tracks.some(creditsFollowedArtist))) {
    return selected
  }

  for (const track of tracks) {
    if (track?.uri && !publishedTracks.has(track.uri)) {
      selected.add(track.uri)
    }
  }
  return selected
}

export { includesGuestAppearances, isInReleaseWindow, selectTrackUris }
