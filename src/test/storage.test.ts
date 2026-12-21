import assert from 'node:assert/strict'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, test as it } from 'node:test'

import openStore from '../storage.ts'

const testKey = 'ab'.repeat(32)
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
  writeLog(directory, 'db', [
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

  writeLog(directory, 'db~', [account])
  writeLog(directory, 'removed/albums', [{ _id: 'obsolete' }])
  writeFileSync(path.join(directory, 'listener/notes'), 'keep')
  let store = openStore(directory, testKey)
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
    for (const file of [
      'db',
      'listener/artists',
      'listener/albums',
      'listener/tracks~',
      'other/tracks',
    ]) {
      assert.equal(existsSync(path.join(directory, file)), false, file)
    }
    assert.ok(existsSync(path.join(directory, 'db~')))
    assert.ok(existsSync(path.join(directory, 'removed/albums')))
    assert.equal(readFileSync(path.join(directory, 'listener/notes'), 'utf8'), 'keep')
    store.setPlaylistId('listener', 'playlist')
    store.removeUser('other')
  } finally {
    store.close()
  }

  store = openStore(directory, testKey)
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
  assert.throws(() => openStore(directory, testKey), /Invalid NeDB record .*tracks at line 1$/)
  for (const file of ['db', 'listener/albums', 'listener/tracks']) {
    assert.ok(existsSync(path.join(directory, file)))
  }
  writeLog(directory, 'listener/tracks', [{ _id: 'second' }])
  const store = openStore(directory, testKey)
  try {
    assert.deepEqual(store.publishedTracks('listener'), new Set(['second']))
    assert.deepEqual(store.publishedAlbums('listener'), new Set(['first']))
  } finally {
    store.close()
  }
})

it('only deletes records for the matching authorization, including one-time listeners', () => {
  const store = openStore(':memory:', testKey)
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
  const store = openStore(':memory:', testKey)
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

it('encrypts both tokens on every write and binds them to the account and field', () => {
  const directory = temporaryDirectory()
  const file = path.join(directory, 'release-radar.sqlite')
  for (const key of ['', 'ab', 'xx'.repeat(32)]) {
    assert.throws(() => openStore(directory, key), /TOKEN_ENCRYPTION_KEY/)
    assert.equal(existsSync(file), false)
  }
  const store = openStore(directory, testKey)
  const db = new DatabaseSync(file)
  const access = 'fictional-access-token'
  const refresh = 'fictional-refresh-token'
  const read = () =>
    db.prepare('SELECT access_token, refresh_token FROM users WHERE id = ?').get('listener')
  try {
    store.connect('listener', null, null, 0, access, refresh)
    let previous = read()
    for (const write of [
      () => store.subscribe('listener', access, refresh),
      () => store.setFeaturing('listener', false, access, refresh),
      () => store.updateTokens('listener', refresh, access, refresh),
    ]) {
      write()
      const current = read()
      assert.notEqual(current?.access_token, previous?.access_token)
      assert.notEqual(current?.refresh_token, previous?.refresh_token)
      assert.equal(store.getUser('listener')?.access_token, access)
      assert.equal(store.getUser('listener')?.refresh_token, refresh)
      previous = current
    }
    assert.equal(readFileSync(file).includes(access), false)
    assert.equal(readFileSync(file).includes(refresh), false)
    store.subscribe('other', access, refresh)
    db.exec(
      "UPDATE users SET refresh_token = (SELECT refresh_token FROM users WHERE id = 'listener') WHERE id = 'other'"
    )
    assert.throws(() => store.getUser('other'))
    db.exec("UPDATE users SET refresh_token = access_token WHERE id = 'listener'")
    assert.throws(() => store.removeIfTokenMatches('listener', access))
    assert.equal(store.authorizedIds().length, 2)
  } finally {
    db.close()
    store.close()
  }
})

it('upgrades SQLite v1 without deleting unproven NeDB sources or restoring accounts', () => {
  const directory = temporaryDirectory()
  const file = path.join(directory, 'release-radar.sqlite')
  openStore(directory, testKey).close()
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      DROP TABLE storage_state;
      PRAGMA user_version = 1;
      INSERT INTO users (id, access_token, refresh_token) VALUES ('listener', 'old-access-value', 'old-refresh-value'), ('expired', NULL, NULL);
    `)
  } finally {
    db.close()
  }
  writeLog(directory, 'db~', [{ _id: 'listener' }, { _id: 'deleted' }])
  writeLog(directory, 'listener/tracks', [{ _id: 'old-track' }])
  openStore(directory, testKey).close()
  assert.throws(() => openStore(directory, 'cd'.repeat(32)), /TOKEN_ENCRYPTION_KEY/)
  assert.ok(existsSync(path.join(directory, 'db~')))
  const store = openStore(directory, testKey)
  try {
    assert.equal(store.getUser('listener')?.access_token, 'old-access-value')
    assert.equal(store.getUser('listener')?.refresh_token, 'old-refresh-value')
    assert.equal(store.getUser('expired')?.refresh_token, null)
    assert.equal(store.getUser('deleted'), null)
    assert.ok(existsSync(path.join(directory, 'db~')))
    assert.ok(existsSync(path.join(directory, 'listener/tracks')))
    assert.equal(readFileSync(file).includes('old-access-value'), false)
    assert.equal(readFileSync(file).includes('old-refresh-value'), false)
  } finally {
    store.close()
  }
})

it('keeps NeDB files when SQLite validation fails after the migration commit', () => {
  const directory = temporaryDirectory()
  openStore(directory, testKey).close()
  const db = new DatabaseSync(path.join(directory, 'release-radar.sqlite'))
  try {
    db.exec(`
      DROP TABLE storage_state;
      PRAGMA user_version = 1;
      PRAGMA foreign_keys = OFF;
      INSERT INTO published_tracks VALUES ('missing-user', 'track');
    `)
  } finally {
    db.close()
  }
  writeLog(directory, 'db', [{ _id: 'listener' }])
  writeLog(directory, 'listener/tracks', [{ _id: 'track' }])
  assert.throws(() => openStore(directory, testKey), /SQLite migration validation failed/)
  assert.ok(existsSync(path.join(directory, 'db')))
  assert.ok(existsSync(path.join(directory, 'listener/tracks')))
})

it('resumes only the original import and hides account paths on filesystem failures', ({
  mock,
}) => {
  const directory = temporaryDirectory()
  const id = 'private-fixture'
  writeLog(directory, 'db', [{ _id: id }])
  writeLog(directory, `${id}/albums`, [{ _id: 'before' }])
  writeLog(directory, `${id}/tracks`, [{ _id: 'track' }])
  const fail = mock.method(fs, 'unlinkSync', (file: string) => {
    throw Object.assign(new Error(`Cannot unlink ${file}`), { path: file, code: 'EACCES' })
  })
  assert.throws(
    () => openStore(directory, testKey),
    (error: Error) => {
      assert.match(error.message, /EACCES/)
      assert.doesNotMatch(error.stack ?? '', /private-fixture/)
      return true
    }
  )
  fail.mock.restore()
  unlinkSync(path.join(directory, id, 'tracks'))
  const modified = writeLog(directory, `${id}/albums`, [{ _id: 'after' }])
  const added = writeLog(directory, `${id}/artists`, [{ _id: 'late' }])
  const root = writeLog(directory, 'db', [{ _id: 'new-account' }])
  assert.throws(() => openStore(directory, 'cd'.repeat(32)), /TOKEN_ENCRYPTION_KEY/)
  const store = openStore(directory, testKey)
  try {
    assert.deepEqual(store.publishedAlbums(id), new Set(['before']))
    assert.equal(store.getUser('new-account'), null)
    assert.equal(readFileSync(path.join(directory, 'db'), 'utf8'), root)
    assert.equal(readFileSync(path.join(directory, id, 'albums'), 'utf8'), modified)
    assert.equal(readFileSync(path.join(directory, id, 'artists'), 'utf8'), added)
  } finally {
    store.close()
  }
})

it('rejects a linked account directory without deleting the source', () => {
  const directory = temporaryDirectory()
  writeLog(directory, 'db', [{ _id: 'linked' }])
  symlinkSync(directory, path.join(directory, 'linked'))
  assert.throws(() => openStore(directory, testKey), /real NeDB user directory/)
  assert.ok(existsSync(path.join(directory, 'db')))
})

it('allows verified reconnection after token corruption without losing the playlist', () => {
  const directory = temporaryDirectory()
  const store = openStore(directory, testKey)
  const db = new DatabaseSync(path.join(directory, 'release-radar.sqlite'))
  try {
    store.subscribe('listener', 'access', 'refresh')
    store.setPlaylistId('listener', 'original')
    db.exec("UPDATE users SET refresh_token = 'corrupt'")
    assert.throws(() => store.getUser('listener'))
    assert.equal(store.hasUsableAuthorization('listener'), false)
    assert.equal(store.connectionState('listener')?.subscribed, true)
    store.connect('listener', 'Listener', null, 2, 'renewed', 'replaced')
    assert.equal(store.hasUsableAuthorization('listener'), true)
    assert.equal(store.getUser('listener')?.refresh_token, 'replaced')
    assert.equal(store.getUser('listener')?.playlistId, 'original')
    assert.equal(store.getUser('listener')?.subscribed, true)
  } finally {
    db.close()
    store.close()
  }
})

it('refuses to restore an obsolete NeDB account when SQLite disappears or is empty', () => {
  const directory = temporaryDirectory()
  const file = path.join(directory, 'release-radar.sqlite')
  writeLog(directory, 'db', [{ _id: 'current' }])
  const backup = writeLog(directory, 'db~', [{ _id: 'removed' }])
  const store = openStore(directory, testKey)
  assert.ok(store.getUser('current'))
  assert.equal(store.getUser('removed'), null)
  store.close()
  fs.renameSync(file, `${file}.backup`)
  assert.throws(() => openStore(directory, testKey), /SQLite database missing/)
  assert.equal(existsSync(file), false)
  writeFileSync(file, '')
  assert.throws(() => openStore(directory, testKey), /SQLite database uninitialized/)
  assert.equal(readFileSync(path.join(directory, 'db~'), 'utf8'), backup)
  fs.renameSync(`${file}.backup`, file)
  const restored = openStore(directory, testKey)
  try {
    assert.ok(restored.getUser('current'))
    assert.equal(restored.getUser('removed'), null)
  } finally {
    restored.close()
  }
})
