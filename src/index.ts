import fs from 'node:fs/promises'
import path from 'node:path'

import { CronJob } from 'cron'

import type { ApiError, FollowedArtists, Page } from './api.ts'
import type { PlaylistJob } from './playlist-job.ts'
import type { User } from './storage.ts'
import API from './api.ts'
import auth from './auth.ts'
import config from './config.ts'
import { activeJobs, clearSearchResult, reportEmptySearch } from './playlist-job.ts'
import { checkAuthorizations, refresh } from './tools.ts'
import { includesGuestAppearances, isInReleaseWindow, selectTrackUris } from './track-selection.ts'
import usersDb from './users/db.ts'

interface Playlist {
  id: string
  name: string
  owner: { id: string }
  public: boolean
}

type CrawlAction = 'crawl' | 'createNow' | 'reset'

class SpotifyCrawler {
  readonly username: string
  readonly throughDate: number
  readonly fromDate: number
  includeFeaturing = true
  playlistId: string | null = null
  request!: API

  constructor(username: string, days = 14) {
    this.username = username

    const date = new Date()
    this.throughDate = date.setUTCHours(0, 0, 0, 0)
    this.fromDate = date.setUTCDate(date.getUTCDate() - days)
  }

  log(...args: unknown[]) {
    console.log('Playlist:', ...args)
  }

  error(operation: string, error: unknown) {
    const status = (error as ApiError)?.status
    console.error(operation, Number.isInteger(status) ? status : 'Unknown status')
  }

  async init(user: User, signal: AbortSignal) {
    const token = await refresh(this.username, signal)
    this.includeFeaturing = includesGuestAppearances(user)
    this.playlistId = user.playlistId
    this.request = new API(token, signal)
  }

  async getArtistIds() {
    this.log('Getting artists')
    const artists = new Map<string, string>()
    const endpoint = 'me/following'
    let url: string | null = `${endpoint}?type=artist&limit=50`
    do {
      const { data }: { data: FollowedArtists } = await this.request.get<FollowedArtists>(url)
      for (const artist of data.artists.items) artists.set(artist.id, artist.name)
      url = data.artists.next && endpoint + new URL(data.artists.next).search
    } while (url)
    usersDb.replaceArtists(this.username, artists)
    return [...artists.keys()]
  }

  async preparePublication() {
    const artists = await this.getArtistIds()
    const checkedAlbums = usersDb.publishedAlbums(this.username)
    const publishedTracks = usersDb.publishedTracks(this.username)
    const selection = {
      followedArtists: new Set(artists),
      publishedTracks,
      includeFeaturing: this.includeFeaturing,
    }
    const albumIds = []
    const trackUris = new Set<string>()

    for (const [index, artist] of artists.entries()) {
      this.log(`Artist ${index + 1}/${artists.length}`)
      const albums = await this.request.getArtistAlbums(
        artist,
        this.includeFeaturing,
        this.fromDate
      )
      for (const album of albums) {
        if (
          checkedAlbums.has(album.id) ||
          !isInReleaseWindow(album.release_date, this.fromDate, this.throughDate)
        ) {
          continue
        }
        checkedAlbums.add(album.id)
        const tracks = await this.request.getAlbumTracks(album.id)
        for (const uri of selectTrackUris(album, tracks, selection)) trackUris.add(uri)
        // An unmatched album may qualify if the user follows another artist later.
        if (
          tracks.length &&
          tracks.every(
            track => track?.uri && (publishedTracks.has(track.uri) || trackUris.has(track.uri))
          )
        ) {
          albumIds.push(album.id)
        }
      }
    }

    const publication = { albumIds, trackUris: [...trackUris] }
    return publication
  }

  async getPlaylistId() {
    this.log('Getting playlist id')
    const base = 'me/playlists'
    const description = { description: config.PLAYLIST_DESCRIPTION }
    if (this.playlistId) {
      try {
        await this.request.put(`playlists/${this.playlistId}`, description)
        return this.playlistId
      } catch (error) {
        if ((error as ApiError).status !== 404) throw error
        this.playlistId = null
      }
    }

    let url: string | null = `${base}?limit=50`
    while (url) {
      const { data }: { data: Page<Playlist> } = await this.request.get<Page<Playlist>>(url)
      const playlist = data.items.find(
        p => p.public === true && p.owner.id === this.username && p.name === config.PLAYLIST_NAME
      )
      if (playlist) {
        await this.request.put(`playlists/${playlist.id}`, description)
        usersDb.setPlaylistId(this.username, playlist.id)
        this.playlistId = playlist.id
        return playlist.id
      }
      url = data.next && base + new URL(data.next).search
    }

    const {
      data: { id: playlistId },
    } = await this.request.post<{ id: string }>(base, {
      name: config.PLAYLIST_NAME,
      public: true,
      description: config.PLAYLIST_DESCRIPTION,
    })

    usersDb.setPlaylistId(this.username, playlistId)
    this.playlistId = playlistId

    // Set image
    try {
      const filepath = path.join(import.meta.dirname, '../.github/large.jpg')
      const img = await fs.readFile(filepath, { encoding: 'base64' })
      await this.request.put(`playlists/${playlistId}/images`, img, {
        headers: {
          'Content-Type': 'image/jpeg',
        },
      })
    } catch (e) {
      if ((e as ApiError).code === 'QUOTA_EXCEEDED') throw e
      this.error('Playlist cover upload failed', e)
    }
    return playlistId
  }

  async getPlaylistTrackURIs(playlistId: string) {
    const endpoint = `playlists/${playlistId}/items`
    let url: string | null = `${endpoint}?limit=50&offset=0`
    const uris = []
    do {
      const { data }: { data: Page<{ item: { uri?: string } | null }> } =
        await this.request.get<Page<{ item: { uri?: string } | null }>>(url)
      for (const { item } of data.items) {
        uris.push(item?.uri ?? null)
      }
      url = data.next && endpoint + new URL(data.next).search
    } while (url)
    return uris
  }

  async removeTracks(playlistId: string, trackIds: string[]) {
    this.log(`Removing tracks: ${trackIds.length}`)

    const chunkSize = 100
    const chunks = []
    for (let i = 0, j = trackIds.length; i < j; i += chunkSize) {
      chunks.push(trackIds.slice(i, i + chunkSize))
    }

    if (!chunks.length) {
      return
    }

    const url = `playlists/${playlistId}/items`

    for (const uris of chunks) {
      await this.request.delete(url, {
        data: {
          items: uris.map(uri => ({ uri })),
        },
      })
    }
  }

  async addTracks(playlistId: string, trackIds: string[] = []) {
    this.log('New tracks:', trackIds.length)

    const chunkSize = 100
    const chunks = []
    for (let i = 0, j = trackIds.length; i < j; i += chunkSize) {
      chunks.push(trackIds.slice(i, i + chunkSize))
    }

    if (!chunks.length) {
      return
    }

    const url = `playlists/${playlistId}/items`

    for (const uris of chunks) {
      await this.request.post(url, {
        uris,
      })
    }
  }

  async isUnavailable(uri: string) {
    const id = /^spotify:track:([a-zA-Z0-9]+)$/.exec(uri)?.[1]
    if (!id) return false
    try {
      const { data } = await this.request.get<{ uri: string; is_playable?: boolean }>(
        `tracks/${id}?market=FR`
      )
      return data?.uri === uri && data.is_playable === false
    } catch (error) {
      if ((error as ApiError).status === 404) return true
      throw error
    }
  }

  async replaceTracks(playlistId: string, tracks: string[]) {
    // Null items have no URI to delete. Replace the first batch to clear them too.
    await this.request.put(`playlists/${playlistId}/items`, { uris: tracks.slice(0, 100) })
    await this.addTracks(playlistId, tracks.slice(100))
  }

  async publish(playlistId: string, prepared: string[]) {
    let tracks = prepared
    const current = await this.getPlaylistTrackURIs(playlistId)
    const isPrefix = current.every((uri, index) => uri === tracks[index])
    if (isPrefix && current.length === tracks.length) return tracks

    if (current.includes(null)) {
      // A previous attempt may have left multiple unreadable copies of a track.
      const visible = new Set(current)
      const unavailable = new Set<string>()
      for (const [index, uri] of tracks.entries()) {
        if (current[index] === null && !visible.has(uri) && (await this.isUnavailable(uri))) {
          unavailable.add(uri)
        }
      }
      tracks = tracks.filter(uri => !unavailable.has(uri))
      await this.replaceTracks(playlistId, tracks)
    } else {
      if (!isPrefix)
        await this.removeTracks(playlistId, [...new Set(current.filter(uri => uri !== null))])
      await this.addTracks(playlistId, isPrefix ? tracks.slice(current.length) : tracks)
    }

    const actual = await this.getPlaylistTrackURIs(playlistId)
    const matches = (items: (string | null)[], expected: string[]) =>
      items.length === expected.length && items.every((uri, index) => uri === expected[index])
    if (matches(actual, tracks)) return tracks

    const mismatch = new Error('Spotify playlist does not match the prepared publication')
    const visible = actual.filter(uri => uri !== null)
    const present = new Set(visible)
    const available = tracks.filter(uri => present.has(uri))
    if (available.length === tracks.length || !matches(visible, available)) throw mismatch
    for (const uri of tracks) {
      if (!present.has(uri) && !(await this.isUnavailable(uri))) throw mismatch
    }
    if (actual.includes(null)) {
      await this.replaceTracks(playlistId, available)
      if (!matches(await this.getPlaylistTrackURIs(playlistId), available)) throw mismatch
    }
    return available
  }

  async setError(playlistId: string, message: string) {
    const url = `playlists/${playlistId}`

    await this.request.put(url, {
      description: message,
    })
  }
}

const updatePlaylist = async (
  user: string,
  nbDays: number | undefined,
  action: CrawlAction,
  job: PlaylistJob
) => {
  const crawler = new SpotifyCrawler(user, nbDays)
  const process = performance.now()
  try {
    const account = usersDb.getUser(user)
    if (!account) {
      crawler.log('User not found')
      return false
    }
    await crawler.init(account, job.controller.signal)
    job.controller.signal.throwIfAborted()
    let publication = account.pendingPublication
    if (action === 'reset') {
      usersDb.reset(user)
      publication = null
    }
    if (!publication) {
      publication = await crawler.preparePublication()
      job.controller.signal.throwIfAborted()
      if (action === 'createNow' && publication.trackUris.length === 0) {
        reportEmptySearch(user)
        return true
      }
      usersDb.savePublication(user, publication)
    }
    job.phase = 'updating'
    const playlist = await crawler.getPlaylistId()
    const trackUris = await crawler.publish(playlist, publication.trackUris)
    // Pending publications have no track-to-album mapping. Recheck albums on the next crawl.
    const albumIds = trackUris.length === publication.trackUris.length ? publication.albumIds : []
    usersDb.finishPublication(user, publication, { albumIds, trackUris })
  } catch (crawlErr) {
    if (job.controller.signal.aborted) return false
    if ((crawlErr as ApiError).code === 'invalid_grant') return false
    job.phase = 'updating'
    crawler.error('Playlist update failed', crawlErr)
    const status = (crawlErr as ApiError).status
    if (status === 403) {
      crawler.log(
        'Check Spotify app access and sign in again using Spotify Connect to grant the required permissions.'
      )
    }
    if (
      !crawler.request ||
      !crawler.playlistId ||
      (status !== undefined && [401, 403, 429].includes(status))
    )
      return false

    let message = 'An unexpected error occurred during data retrieval.'
    if (config.DISCUSSION) {
      message += ' Ask for support at spotify.yboyer.dev/ask'
    }

    try {
      await crawler.setError(crawler.playlistId, message)
    } catch (playlistError) {
      crawler.error('Playlist error message update failed', playlistError)
    }
    return false
  } finally {
    crawler.log(`Process: ${performance.now() - process}ms`)
  }

  return true
}

const userJobs = new Map<string, { controllers: Set<AbortController>; done: Promise<boolean> }>()
const crawl = (user: string, nbDays?: number, action: CrawlAction = 'crawl') => {
  const previous = userJobs.get(user)
  if (previous && action !== 'reset' && previous.controllers.size) return previous.done

  const controllers = previous?.controllers ?? new Set<AbortController>()
  const controller = new AbortController()
  controllers.add(controller)

  const run = async () => {
    if (controller.signal.aborted) return false
    const job: PlaylistJob = { phase: 'searching', controller }
    clearSearchResult(user)
    activeJobs.set(user, job)
    try {
      return await updatePlaylist(user, nbDays, action, job)
    } finally {
      controllers.delete(controller)
      activeJobs.delete(user)
    }
  }
  const done = (previous?.done ?? Promise.resolve()).then(run, run).finally(() => {
    if (userJobs.get(user)?.done === done) userJobs.delete(user)
  })
  userJobs.set(user, { controllers, done })
  return done
}

const start = async () => {
  const userIds = usersDb.subscribedIds()

  console.log('Scheduled playlist updates:', userIds.length)

  for (const userId of userIds) {
    await crawl(userId)
  }
}

if (process.env.NODE_ENV === 'production') {
  CronJob.from({ cronTime: '0 3 * * *', onTick: checkAuthorizations, start: true })
  CronJob.from({ cronTime: '0 0 * * 5', onTick: start, start: true })
}

auth.emitter.on('crawl', crawl)
auth.emitter.on('createNow', id => crawl(id, undefined, 'createNow'))
auth.emitter.on('delete', id => {
  clearSearchResult(id)
  const queue = userJobs.get(id)
  if (!queue) return
  for (const controller of queue.controllers) controller.abort()
  queue.controllers.clear()
})
auth.emitter.on('reset', (id, nbDays) => crawl(id, nbDays, 'reset'))

auth.listen(3000, () => console.log('Listening on port 3000'))
