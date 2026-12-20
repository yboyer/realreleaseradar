import assert from 'node:assert/strict'
import { after, test as it } from 'node:test'
import { format } from 'node:util'

import type { InternalAxiosRequestConfig } from 'axios'
import axios from 'axios'
import { CronJob } from 'cron'
import express from 'express'

import { playlistPhase } from '../playlist-job.ts'
import openStore from '../storage.ts'

const playlistName = 'Real Release Radar'
const playlistPath = '/v1/playlists/radar'
const playlistDescription = 'New releases'

function page<T>(items: T[], url: URL) {
  const offset = Number(url.searchParams.get('offset'))
  const limit = Number(url.searchParams.get('limit') ?? 20)
  const end = offset + limit
  const next = new URL(url)
  next.searchParams.set('offset', String(end))
  return { data: { items: items.slice(offset, end), next: end < items.length ? next.href : null } }
}

interface TestAlbum {
  album_group: string
  artists: { id: string }[]
  id: string
  release_date: string
  tracks: { uri?: string; artists: { id: string }[] }[]
}

function createSpotify(trackUris: string[]) {
  const releaseDate = new Date().toISOString().slice(0, 10)
  const albums: TestAlbum[] = []
  const artists = [{ id: 'artist' }]
  let interruptNextBatch = true
  const spotify = {
    tracks: [] as string[],
    name: null as string | null,
    creations: [] as { name: string; description: string; public: boolean }[],
    descriptions: [] as string[],
    cover: null as { type: unknown; data: string } | null,
    addedBatchSizes: [] as number[],
    removedBatchSizes: [] as number[],
    albumPageOffsets: [] as number[],
    online: true,
    hidden: null as string | null,
    playable: undefined as boolean | undefined,
    failLookup: false,
    relinked: false,
    deleted: null as string | null,
    lookups: [] as string[],
    releaseAlbum(id: string, uris: string[], group = 'single') {
      albums.unshift({
        id,
        artists,
        album_group: group,
        release_date: releaseDate,
        tracks: uris.map(uri => ({ uri, artists })),
      })
    },
    async adapter(config: InternalAxiosRequestConfig) {
      const url = new URL(axios.getUri(config))
      const { pathname } = url
      const route = `${config.method?.toUpperCase()} ${pathname}`

      if (route === `POST ${playlistPath}/items` && spotify.tracks.length && interruptNextBatch) {
        interruptNextBatch = false
        spotify.online = false
      }
      if (!spotify.online) {
        const request = { path: pathname }
        throw new axios.AxiosError('Simulated Spotify timeout', 'ETIMEDOUT', config, request, {
          config,
          request,
          status: 408,
          statusText: '',
          headers: {},
          data: { error: { message: 'Simulated Spotify timeout' } },
        })
      }

      if (config.method === 'get' && pathname.startsWith('/v1/albums/')) {
        const album = albums.find(item => pathname === `/v1/albums/${item.id}/tracks`)
        if (!album) throw new Error(`Unknown album endpoint: ${pathname}`)
        return page(album.tracks, url)
      }
      if (route.startsWith('GET /v1/tracks/')) {
        const uri = `spotify:track:${pathname.split('/').at(-1)}`
        spotify.lookups.push(uri)
        if (uri === spotify.deleted) {
          throw new axios.AxiosError('Track not found', undefined, config, undefined, {
            status: 404,
            statusText: '',
            headers: {},
            config,
            data: null,
          })
        }
        if (spotify.failLookup) throw new Error('Simulated track lookup failure')
        return {
          data: {
            uri: spotify.relinked ? 'spotify:track:other' : uri,
            is_playable: spotify.playable,
          },
        }
      }
      switch (route) {
        case 'POST /api/token':
          return { data: { access_token: 'test-token' } }
        case 'GET /v1/me/following':
          return { data: { artists: { items: [{ id: 'artist' }], total: 1, cursors: {} } } }
        case 'GET /v1/artists/artist/albums': {
          spotify.albumPageOffsets.push(Number(url.searchParams.get('offset')))
          const groups = (url.searchParams.get('include_groups') ?? '').split(',')
          return page(
            albums
              .filter(album => groups.includes(album.album_group))
              .map(album => ({
                id: album.id,
                artists: album.artists,
                release_date: album.release_date,
              })),
            url
          )
        }
        case 'GET /v1/me/playlists': {
          const playlists = Array.from({ length: 50 }, (_, index) => ({
            id: `other-${index}`,
            name: playlistName,
            public: true,
            owner: { id: 'other' },
          }))
          playlists.push({
            id: 'private',
            name: playlistName,
            public: false,
            owner: { id: 'listener' },
          })
          if (spotify.name) {
            playlists.push({
              id: 'radar',
              name: spotify.name,
              public: true,
              owner: { id: 'listener' },
            })
          }
          return page(playlists, url)
        }
        case 'POST /v1/me/playlists': {
          const playlist: { name: string; description: string; public: boolean } = JSON.parse(
            config.data
          )
          spotify.creations.push(playlist)
          spotify.name = playlist.name
          return { status: 201, data: { id: 'radar' } }
        }
        case 'PUT /v1/playlists/missing':
          throw new axios.AxiosError('Playlist not found', undefined, config, undefined, {
            status: 404,
            statusText: '',
            headers: {},
            config,
            data: null,
          })
        case `PUT ${playlistPath}`:
          spotify.descriptions.push(JSON.parse(config.data).description)
          return { status: 200, data: '' }
        case `PUT ${playlistPath}/images`:
          spotify.cover = { type: config.headers.get('Content-Type'), data: config.data }
          return { status: 202, data: '' }
        case `GET ${playlistPath}/items`:
          return page(
            spotify.tracks.map(uri => ({ item: uri === spotify.hidden ? null : { uri } })),
            url
          )
        case `PUT ${playlistPath}/items`:
          spotify.tracks = JSON.parse(config.data).uris
          return { data: {} }
        case `POST ${playlistPath}/items`: {
          const { uris }: { uris: string[] } = JSON.parse(config.data)
          spotify.addedBatchSizes.push(uris.length)
          spotify.tracks.push(...uris.filter(uri => uri !== spotify.deleted))
          return { data: {} }
        }
        case `DELETE ${playlistPath}/items`: {
          const { items }: { items: { uri: string }[] } = JSON.parse(config.data)
          const removed = new Set(items.map(track => track.uri))
          spotify.removedBatchSizes.push(removed.size)
          spotify.tracks = spotify.tracks.filter(uri => !removed.has(uri))
          return { data: {} }
        }
        default:
          throw new Error(`Unexpected Spotify request: ${route}`)
      }
    },
  }
  for (const [index, uri] of trackUris.slice(0, 10).entries()) {
    spotify.releaseAlbum(`single-${index}`, [uri])
  }
  const host = { id: 'host' }
  const firstDay = new Date(releaseDate)
  firstDay.setUTCDate(firstDay.getUTCDate() - 14)
  albums.push({
    id: 'compilation',
    album_group: 'appears_on',
    artists: [host],
    release_date: firstDay.toISOString().slice(0, 10),
    tracks: [
      ...trackUris.slice(10, -1).map(uri => ({ uri, artists: [host] })),
      { uri: trackUris.at(-1), artists: [host, ...artists] },
    ],
  })
  for (let index = 0; index < 10; index++) {
    albums.push({
      id: `old-album-${index}`,
      album_group: 'album',
      artists,
      release_date: '2000-01-01',
      tracks: [],
    })
  }
  return spotify
}

// biome-ignore lint/style/noDoneCallback: Node passes a TestContext for running subtests.
it('retrying a partial playlist update publishes every expected track exactly once', async context => {
  const { mock } = context
  const expectedTracks = Array.from({ length: 101 }, (_, index) => `spotify:track:${index + 1}`)
  const spotify = createSpotify(expectedTracks)
  const store = openStore(':memory:', 'ab'.repeat(32))
  after(() => store.close())
  mock.module('../users/db.ts', { exports: { default: store } })
  mock.module(import.meta.resolve('axios'), {
    exports: {
      default: axios.create({
        adapter: async config => ({
          status: 200,
          statusText: '',
          headers: {},
          config,
          ...(await spotify.adapter(config)),
        }),
      }),
    },
  })
  mock.module('../config.ts', {
    exports: {
      default: {
        PLAYLIST_NAME: playlistName,
        PLAYLIST_DESCRIPTION: playlistDescription,
        ADMIN_KEY: 'fake-admin-key',
        CLIENT_ID: 'test',
        CLIENT_SECRET: 'test',
        REDIRECT_URI: 'https://music.example.org/callback',
      },
    },
  })
  const logs: string[] = []
  const capture = (...args: unknown[]) => logs.push(format(...args))
  const info = mock.method(console, 'log', capture)
  const errors = mock.method(console, 'error', capture)
  mock.method(express.application, 'listen', (_port: number, ready: () => void) => ready())
  mock.method(CronJob, 'from', () => {})
  await import('../index.ts')
  const { emitter } = (await import('../auth.ts')).default
  const [updatePlaylist] = emitter.listeners('crawl')
  store.subscribe('listener', 'test-token', 'test-refresh-token')

  await updatePlaylist('listener')
  info.mock.restore()
  errors.mock.restore()
  const output = logs.join('\n')
  assert.match(output, /Listening on port 3000/)
  assert.match(output, /Playlist update failed 408/)
  assert.doesNotMatch(
    output,
    /fake-admin-key|listener|test-token|test-refresh-token|Simulated Spotify timeout|playlists\/radar/
  )
  assert.deepEqual(spotify.albumPageOffsets, [0, 10])
  assert.ok(spotify.cover)
  assert.equal(spotify.cover.type, 'image/jpeg')
  assert.ok(spotify.cover.data.startsWith('/9j/'))
  assert.ok(Buffer.byteLength(spotify.cover.data) <= 256 * 1024)
  assert.equal(spotify.online, false, 'The outage must interrupt the second batch')
  assert.equal(spotify.tracks.length, 100, 'Spotify must have accepted the first batch')

  const nextTrack = 'spotify:track:102'
  spotify.name = 'My Friday releases'
  spotify.releaseAlbum('next-album', [expectedTracks[0], nextTrack], 'compilation')
  spotify.online = true
  await updatePlaylist('listener')
  assert.equal(spotify.tracks.length, expectedTracks.length)
  assert.deepEqual(new Set(spotify.tracks), new Set(expectedTracks))

  spotify.name = playlistName
  store.setPlaylistId('listener', 'missing')
  await context.test(
    'creating twice without new releases preserves the playlist and history',
    async () => {
      const [createNow] = emitter.listeners('createNow')
      assert.equal(await createNow('listener'), true)
      assert.deepEqual(spotify.tracks, [nextTrack])
      assert.equal(playlistPhase('listener'), 'idle')
      const albums = store.publishedAlbums('listener')
      const tracks = store.publishedTracks('listener')
      const save = mock.method(store, 'savePublication')
      assert.equal(await createNow('listener'), true)
      assert.equal(playlistPhase('listener'), 'noNewTracks')
      assert.equal(save.mock.callCount(), 0)
      save.mock.restore()
      assert.deepEqual(store.publishedAlbums('listener'), albums)
      assert.deepEqual(store.publishedTracks('listener'), tracks)
      assert.deepEqual(spotify.tracks, [nextTrack])
      assert.deepEqual(spotify.creations, [
        { name: playlistName, description: playlistDescription, public: true },
      ])
      assert.deepEqual(spotify.descriptions, [playlistDescription, playlistDescription])
      assert.deepEqual(spotify.addedBatchSizes, [100, 1, 1])
      assert.deepEqual(spotify.removedBatchSizes, [100, 1])
      assert.equal(store.getUser('listener')?.playlistId, 'radar')
    }
  )

  await context.test(
    'an unreadable track needs confirmation before recovery and can return later',
    async () => {
      const first = 'spotify:track:103'
      const missing = 'spotify:track:104'
      const last = 'spotify:track:105'
      spotify.releaseAlbum('partial', [first, missing, last])
      spotify.hidden = missing
      spotify.failLookup = true
      assert.equal(await updatePlaylist('listener'), false)
      const pending = store.getUser('listener')?.pendingPublication
      assert.deepEqual(pending?.trackUris, [first, missing, last])
      assert.equal(store.publishedTracks('listener').has(first), false)

      spotify.failLookup = false
      for (const playable of [true, undefined]) {
        spotify.playable = playable
        assert.equal(await updatePlaylist('listener'), false)
        assert.deepEqual(store.getUser('listener')?.pendingPublication, pending)
      }

      spotify.playable = false
      spotify.relinked = true
      assert.equal(await updatePlaylist('listener'), false)
      assert.deepEqual(store.getUser('listener')?.pendingPublication, pending)
      spotify.relinked = false

      // Older versions could append the same unreadable track more than once.
      spotify.tracks.push(missing)
      spotify.playable = false
      const fresh = 'spotify:track:106'
      spotify.releaseAlbum('fresh', [fresh])
      assert.equal(await updatePlaylist('listener'), true)
      assert.deepEqual(spotify.tracks, [first, last])
      assert.ok(spotify.lookups.length && spotify.lookups.every(uri => uri === missing))
      assert.equal(store.getUser('listener')?.pendingPublication, null)
      assert.equal(store.publishedAlbums('listener').has('partial'), false)
      assert.equal(store.publishedTracks('listener').has(missing), false)
      assert.ok(store.publishedTracks('listener').has(last))

      spotify.hidden = null
      spotify.playable = true
      assert.equal(await updatePlaylist('listener'), true)
      assert.deepEqual(spotify.tracks, [fresh, missing])
      assert.ok(store.publishedAlbums('listener').has('partial'))
    }
  )

  await context.test('a confirmed unavailable track does not block a new publication', async () => {
    const missing = 'spotify:track:107'
    spotify.releaseAlbum('another', [missing, 'spotify:track:108'])
    spotify.hidden = missing
    spotify.playable = false
    assert.equal(await updatePlaylist('listener'), true)
    assert.deepEqual(spotify.tracks, ['spotify:track:108'])
    assert.equal(store.publishedTracks('listener').has(missing), false)
    assert.equal(store.publishedAlbums('listener').has('another'), false)
  })

  await context.test(
    'Spotify omits a deleted track and confirms its removal with a 404',
    async () => {
      spotify.deleted = spotify.hidden
      spotify.hidden = null
      spotify.releaseAlbum('latest', ['spotify:track:109'])
      assert.equal(await updatePlaylist('listener'), true)
      assert.deepEqual(spotify.tracks, ['spotify:track:109'])
      assert.equal(store.publishedTracks('listener').has('spotify:track:107'), false)
      assert.equal(store.getUser('listener')?.pendingPublication, null)
    }
  )

  const beforeDeletion = [...spotify.tracks]
  // Unsubscribe while Spotify is processing a write, with a reset already queued.
  const started = Promise.withResolvers<void>()
  const originalAdapter = spotify.adapter
  const adapter = mock.method(spotify, 'adapter', async (config: InternalAxiosRequestConfig) => {
    assert.ok(config.timeout && config.timeout > 0)
    if (config.method === 'delete') {
      const signal = config.signal as AbortSignal
      started.resolve()
      await new Promise<void>(resolve =>
        signal.addEventListener('abort', () => resolve(), { once: true })
      )
      signal.throwIfAborted()
    }
    return originalAdapter(config)
  })
  const running = updatePlaylist('listener')
  await started.promise
  assert.equal(playlistPhase('listener'), 'updating')
  const [reset] = emitter.listeners('reset')
  const queued = reset('listener')
  store.removeUser('listener')
  const requestsAtDeletion = adapter.mock.callCount()
  emitter.emit('delete', 'listener')
  await Promise.all([running, queued])
  assert.equal(adapter.mock.callCount(), requestsAtDeletion)
  assert.deepEqual(spotify.tracks, beforeDeletion)
  assert.equal(store.getUser('listener'), null)
})
