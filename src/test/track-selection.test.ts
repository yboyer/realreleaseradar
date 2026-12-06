import assert from 'node:assert/strict'
import { test as it } from 'node:test'

import { includesGuestAppearances, isInReleaseWindow, selectTrackUris } from '../track-selection.ts'

it('accounts include guest appearances unless the user disabled them', () => {
  assert.equal(includesGuestAppearances({}), true)
  assert.equal(includesGuestAppearances({ appears_on: true }), true)
  assert.equal(includesGuestAppearances({ appears_on: false }), false)
})

it('only releases from the first through the last day of the window are eligible', () => {
  const from = Date.UTC(2026, 9, 2)
  const through = Date.UTC(2026, 9, 16)
  for (const date of ['2026-10-02', '2026-10-09', '2026-10-16']) {
    assert.equal(isInReleaseWindow(date, from, through), true)
  }
  for (const date of ['2026-10-01', '2026-10-17', undefined]) {
    assert.equal(isInReleaseWindow(date, from, through), false)
  }
})

const followedArtists = new Set(['lead'])
const album = { artists: [{ id: 'other' }, { id: 'lead' }] }
const compilation = { artists: [{ id: 'various-artists' }] }
const tracks = [
  { uri: 'solo', artists: [{ id: 'other' }] },
  { uri: 'duet', artists: [{ id: 'other' }] },
  { uri: 'already-published', artists: [{ id: 'lead' }] },
  { uri: 'duet', artists: [{ id: 'other' }] },
]
const publishedTracks = new Set(['already-published'])

it('one guest credit qualifies the entire compilation even if that track was already published', () => {
  const options = { followedArtists, publishedTracks, includeFeaturing: true }
  assert.deepEqual([...selectTrackUris(compilation, tracks, options)], ['solo', 'duet'])
  assert.deepEqual([...selectTrackUris(compilation, [tracks[0]], options)], [])
})

it('without guest appearances only releases credited to a followed artist qualify in full', () => {
  const options = { followedArtists, publishedTracks, includeFeaturing: false }
  assert.deepEqual([...selectTrackUris(album, tracks, options)], ['solo', 'duet'])
  assert.deepEqual([...selectTrackUris(compilation, tracks, options)], [])
})
