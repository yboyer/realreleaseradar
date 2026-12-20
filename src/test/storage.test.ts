import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, test as it } from 'node:test'

import openStore from '../storage.ts'

const directories: string[] = []
function temporaryDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), 'release-radar-'))
  directories.push(directory)
  return directory
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function writeLog(directory: string, filename: string, records: unknown[]) {
  const file = path.join(directory, filename)
  mkdirSync(path.dirname(file), { recursive: true })
  const contents = `${records.map(record => JSON.stringify(record)).join('\n')}\n`
  writeFileSync(file, contents)
  return contents
}

it('imports live NeDB data once and resumes a pending publication after reopening SQLite', () => {
  const directory = temporaryDirectory()
  const publication = { albumIds: ['new-album'], trackUris: ['track-b', 'track-a'] }
  const account = {
    _id: 'listener',
    name: 'Listener',
    artists: 2,
    image: 'image',
    subscribed: true,
    appears_on: false,
    access_token: 'access',
    refresh_token: 'refresh',
    pendingPublication: publication,
  }
  const original = writeLog(directory, 'db', [
    { _id: 'removed' },
    { _id: 'removed', $$deleted: true },
    { ...account, refresh_token: 'obsolete' },
    account,
    { _id: 'other' },
  ])
  writeLog(directory, 'listener/artists', [{ _id: 'artist', name: 'Artist' }])
  writeLog(directory, 'listener/albums', [
    { $$indexCreated: { fieldName: 'name' } },
    { _id: 'old-album' },
  ])
  writeLog(directory, 'listener/tracks~', [
    { _id: 'removed-track' },
    { _id: 'removed-track', $$deleted: true },
    { _id: 'old-track' },
  ])
  writeLog(directory, 'other/tracks', [{ _id: 'old-track' }])

  let store = openStore(directory)
  try {
    assert.deepEqual(store.subscribedIds(), ['listener'])
    assert.deepEqual(store.getUser('listener'), {
      id: 'listener',
      name: 'Listener',
      image: 'image',
      artists: 2,
      appears_on: false,
      subscribed: true,
      access_token: 'access',
      refresh_token: 'refresh',
      playlistId: null,
      pendingPublication: publication,
    })
    assert.equal(store.getUser('removed'), null)
    assert.equal(store.getUser('other')?.appears_on, true)
    assert.deepEqual(store.publishedAlbums('listener'), new Set(['old-album']))
    assert.deepEqual(store.publishedTracks('listener'), new Set(['old-track']))
    assert.equal(readFileSync(path.join(directory, 'db'), 'utf8'), original)
    store.setPlaylistId('listener', 'playlist')
    store.removeUser('other')
  } finally {
    store.close()
  }

  store = openStore(directory)
  try {
    assert.equal(store.getUser('other'), null)
    const user = store.getUser('listener')
    assert.ok(user?.pendingPublication)
    assert.equal(user.playlistId, 'playlist')
    store.finishPublication('listener', user.pendingPublication)
    assert.equal(store.getUser('listener')?.pendingPublication, null)
    assert.deepEqual(
      store.publishedTracks('listener'),
      new Set(['old-track', 'track-b', 'track-a'])
    )
    assert.deepEqual(store.publishedAlbums('listener'), new Set(['old-album', 'new-album']))
    assert.deepEqual(store.publishedTracks('other'), new Set())
    const sqlite = new DatabaseSync(path.join(directory, 'release-radar.sqlite'), {
      readOnly: true,
    })
    try {
      assert.equal(
        sqlite
          .prepare('SELECT name FROM followed_artists WHERE user_id = ? AND id = ?')
          .get('listener', 'artist')?.name,
        'Artist'
      )
    } finally {
      sqlite.close()
    }
    store.reset('listener')
    assert.deepEqual(store.publishedTracks('listener'), new Set())
    assert.deepEqual(store.publishedAlbums('listener'), new Set())
    assert.equal(store.getUser('listener')?.playlistId, 'playlist')
  } finally {
    store.close()
  }
})

it('a malformed legacy file rolls back the import and permits a corrected retry', () => {
  const directory = temporaryDirectory()
  writeLog(directory, 'db', [{ _id: 'listener' }])
  writeLog(directory, 'listener/albums', [{ _id: 'first' }])
  writeFileSync(path.join(directory, 'listener/tracks'), '{"refresh_token":"private')
  assert.throws(() => openStore(directory), /Invalid NeDB record .*tracks at line 1$/)
  writeLog(directory, 'listener/tracks', [{ _id: 'second' }])
  const store = openStore(directory)
  try {
    assert.deepEqual(store.publishedTracks('listener'), new Set(['second']))
    assert.deepEqual(store.publishedAlbums('listener'), new Set(['first']))
  } finally {
    store.close()
  }
})

it('only deletes records for the matching authorization, including one-time listeners', () => {
  const store = openStore(':memory:')
  try {
    store.connect('once', 'Listener', null, 1, 'access', 'new')
    store.subscribe('weekly', 'access', 'other')
    store.replaceArtists('once', new Map([['artist', 'Artist']]))
    const publication = { albumIds: ['album'], trackUris: ['track'] }
    store.savePublication('once', publication)
    store.finishPublication('once', publication)
    store.savePublication('once', publication)
    assert.deepEqual(new Set(store.authorizedIds()), new Set(['once', 'weekly']))
    assert.equal(store.removeIfTokenMatches('once', 'old'), false)
    assert.deepEqual(store.getUser('once')?.pendingPublication, publication)
    assert.equal(store.removeIfTokenMatches('once', 'new'), true)
    assert.equal(store.getUser('once'), null)
    assert.equal(store.publishedAlbums('once').size, 0)
    assert.equal(store.publishedTracks('once').size, 0)
    assert.deepEqual(store.authorizedIds(), ['weekly'])
  } finally {
    store.close()
  }
})

it('updating a profile and renewing tokens preserve the subscription and pending playlist', () => {
  const store = openStore(':memory:')
  const publication = { albumIds: ['album'], trackUris: ['track'] }
  try {
    store.subscribe('listener', 'old-access', 'old-refresh')
    store.setFeaturing('listener', false, 'old-access', 'old-refresh')
    store.savePublication('listener', publication)
    store.setPlaylistId('listener', 'playlist')
    store.connect('listener', 'Listener', undefined, 7, 'access', 'refresh')
    assert.equal(store.updateTokens('listener', 'refresh', 'renewed', 'refresh'), true)
    assert.deepEqual(store.getUser('listener'), {
      id: 'listener',
      name: 'Listener',
      image: null,
      artists: 7,
      subscribed: true,
      appears_on: false,
      access_token: 'renewed',
      refresh_token: 'refresh',
      playlistId: 'playlist',
      pendingPublication: publication,
    })
    assert.equal(store.removeUser('listener'), true)
    assert.equal(store.getUser('listener'), null)
  } finally {
    store.close()
  }
})
