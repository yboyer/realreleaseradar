import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import importNeDB, { cleanupImport } from './migrate-nedb.ts'
import { tokenCipher } from './token-cipher.ts'

export interface Publication {
  albumIds: string[]
  trackUris: string[]
}

interface UserRow {
  access_token: string | null
  appears_on: number
  artists: number | null
  id: string
  image: string | null
  name: string | null
  pending_publication: string | null
  playlist_id: string | null
  refresh_token: string | null
  subscribed: number
}

export type User = Omit<
  UserRow,
  'subscribed' | 'appears_on' | 'playlist_id' | 'pending_publication'
> & {
  subscribed: boolean
  appears_on: boolean
  playlistId: string | null
  pendingPublication: Publication | null
}

function transaction<T>(db: DatabaseSync, work: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export default function openStore(directory: string, secret: string) {
  const cipher = tokenCipher(secret)
  // Keep the migration decision outside SQLite so losing the database cannot replay NeDB.
  const marker = path.join(directory, '.sqlite-initialized')
  const initialized = directory !== ':memory:' && fs.existsSync(marker)
  let filename = ':memory:'
  if (directory !== ':memory:') {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    filename = path.join(directory, 'release-radar.sqlite')
    if (initialized && !fs.existsSync(filename)) {
      throw new Error('SQLite database missing. Restore the database from backup.')
    }
    if (!initialized) fs.closeSync(fs.openSync(filename, 'a', 0o600))
  }
  const db = new DatabaseSync(filename)
  try {
    db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 2) return
      if (version !== 0 && version !== 1)
        throw new Error(`Unsupported SQLite schema version: ${version}`)
      if (version === 0 && initialized) {
        throw new Error('SQLite database uninitialized. Restore the database from backup.')
      }
      if (version === 0) {
        db.exec(`
          CREATE TABLE users (
            id TEXT PRIMARY KEY, name TEXT, image TEXT, artists INTEGER,
            subscribed INTEGER NOT NULL DEFAULT 0, appears_on INTEGER NOT NULL DEFAULT 1,
            access_token TEXT, refresh_token TEXT, playlist_id TEXT, pending_publication TEXT
          ) STRICT;
          CREATE TABLE followed_artists (
            user_id TEXT REFERENCES users(id) ON DELETE CASCADE, id TEXT, name TEXT,
            PRIMARY KEY (user_id, id)
          ) STRICT;
          CREATE TABLE published_albums (
            user_id TEXT REFERENCES users(id) ON DELETE CASCADE, id TEXT,
            PRIMARY KEY (user_id, id)
          ) STRICT;
          CREATE TABLE published_tracks (
            user_id TEXT REFERENCES users(id) ON DELETE CASCADE, id TEXT,
            PRIMARY KEY (user_id, id)
          ) STRICT;
        `)
        if (directory !== ':memory:') importNeDB(db, directory, cipher)
      } else {
        const update = db.prepare(
          'UPDATE users SET access_token = ?, refresh_token = ? WHERE id = ?'
        )
        const rows = db.prepare('SELECT id, access_token, refresh_token FROM users').all() as Pick<
          UserRow,
          'id' | 'access_token' | 'refresh_token'
        >[]
        for (const row of rows) {
          update.run(
            cipher.encrypt(row.id, 'access_token', row.access_token),
            cipher.encrypt(row.id, 'refresh_token', row.refresh_token),
            row.id
          )
        }
      }
      db.exec(
        'CREATE TABLE storage_state (key_check TEXT NOT NULL, cleanup_pending INTEGER NOT NULL) STRICT'
      )
      db.prepare('INSERT INTO storage_state VALUES (?, 1)').run(
        cipher.encrypt('', 'key_check', 'ok')
      )
      db.exec('PRAGMA user_version = 2')
    })
    const state = db.prepare('SELECT * FROM storage_state').get()
    try {
      if (!state || cipher.decrypt('', 'key_check', state.key_check as string) !== 'ok')
        throw new Error()
    } catch {
      throw new Error('Invalid TOKEN_ENCRYPTION_KEY or damaged storage key check.')
    }
    if (directory !== ':memory:' && !initialized) {
      fs.closeSync(fs.openSync(marker, 'wx', 0o600))
    }
    if (state.cleanup_pending) {
      if (directory !== ':memory:') {
        // Rebuild the file before discarding legacy data, including free pages from v1.
        db.exec('VACUUM')
        if (
          db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
          db.prepare('PRAGMA foreign_key_check').get()
        )
          throw new Error('SQLite migration validation failed.')
        for (const row of db
          .prepare('SELECT id, access_token, refresh_token FROM users')
          .iterate()) {
          cipher.decrypt(row.id as string, 'access_token', row.access_token as string | null)
          cipher.decrypt(row.id as string, 'refresh_token', row.refresh_token as string | null)
        }
        // A v1 database must include all three collections before we discard their source.
        for (const table of ['followed_artists', 'published_albums', 'published_tracks']) {
          db.prepare(`SELECT user_id, id FROM ${table} LIMIT 0`).all()
        }
        cleanupImport(db, directory)
      }
      db.exec('UPDATE storage_state SET cleanup_pending = 0')
    }
  } catch (error) {
    db.close()
    // Native filesystem errors can include the Spotify account directory in their path.
    if (error instanceof Error && 'path' in error) {
      const code = (error as NodeJS.ErrnoException).code
      throw new Error(
        `Storage migration failed (${code && /^E[A-Z0-9]+$/.test(code) ? code : 'IO'}).`
      )
    }
    throw error
  }

  // Compare the plaintext once, then use the exact encrypted value as a concurrency guard.
  function matchingToken(id: string, expected: string | null) {
    const row = db.prepare('SELECT refresh_token FROM users WHERE id = ?').get(id)
    if (!row) return undefined
    const stored = row.refresh_token as string | null
    return cipher.decrypt(id, 'refresh_token', stored) === expected ? stored : undefined
  }

  return {
    close() {
      db.close()
    },
    hasUsableAuthorization(id: string) {
      const row = db.prepare('SELECT access_token, refresh_token FROM users WHERE id = ?').get(id)
      if (!row?.refresh_token) return false
      try {
        cipher.decrypt(id, 'access_token', row.access_token as string | null)
        cipher.decrypt(id, 'refresh_token', row.refresh_token as string)
        return true
      } catch {
        // A verified sign-in can replace damaged tokens without deleting the account.
        return false
      }
    },
    connectionState(id: string) {
      const row = db
        .prepare(
          'SELECT subscribed, pending_publication IS NOT NULL AS pending, refresh_token IS NOT NULL AS authorized FROM users WHERE id = ?'
        )
        .get(id)
      if (!row) return null
      return {
        subscribed: Boolean(row.subscribed),
        pending: Boolean(row.pending),
        authorized: Boolean(row.authorized),
      }
    },
    getUser(id: string): User | null {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined
      if (!row) return null
      return {
        id: row.id,
        name: row.name,
        image: row.image,
        artists: row.artists,
        subscribed: Boolean(row.subscribed),
        appears_on: Boolean(row.appears_on),
        access_token: cipher.decrypt(id, 'access_token', row.access_token),
        refresh_token: cipher.decrypt(id, 'refresh_token', row.refresh_token),
        playlistId: row.playlist_id,
        pendingPublication: JSON.parse(row.pending_publication ?? 'null') as Publication | null,
      }
    },
    connect(
      id: string,
      name: string | null | undefined,
      image: string | null | undefined,
      artists: number,
      accessToken: string,
      refreshToken: string
    ) {
      db.prepare(`INSERT INTO users (id, name, image, artists, access_token, refresh_token) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, image = excluded.image, artists = excluded.artists,
        access_token = excluded.access_token, refresh_token = excluded.refresh_token`).run(
        id,
        name ?? null,
        image ?? null,
        artists,
        cipher.encrypt(id, 'access_token', accessToken),
        cipher.encrypt(id, 'refresh_token', refreshToken)
      )
    },
    subscribe(id: string, accessToken: string, refreshToken: string) {
      db.prepare(`INSERT INTO users (id, subscribed, access_token, refresh_token) VALUES (?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET subscribed = 1, access_token = excluded.access_token, refresh_token = excluded.refresh_token`).run(
        id,
        cipher.encrypt(id, 'access_token', accessToken),
        cipher.encrypt(id, 'refresh_token', refreshToken)
      )
    },
    subscribedIds() {
      return db
        .prepare('SELECT id FROM users WHERE subscribed = 1 AND refresh_token IS NOT NULL')
        .all()
        .map(row => row.id as string)
    },
    authorizedIds() {
      return db
        .prepare('SELECT id FROM users WHERE refresh_token IS NOT NULL')
        .all()
        .map(row => row.id as string)
    },
    removeIfTokenMatches(id: string, refreshToken: string) {
      const stored = matchingToken(id, refreshToken)
      if (stored == null) return false
      return (
        db.prepare('DELETE FROM users WHERE id = ? AND refresh_token = ?').run(id, stored).changes >
        0
      )
    },
    updateTokens(
      id: string,
      expectedRefreshToken: string | null,
      accessToken: string | null,
      refreshToken: string | null
    ) {
      const stored = matchingToken(id, expectedRefreshToken)
      if (stored === undefined) return false
      const result = db
        .prepare(
          'UPDATE users SET access_token = ?, refresh_token = ? WHERE id = ? AND refresh_token IS ?'
        )
        .run(
          cipher.encrypt(id, 'access_token', accessToken),
          cipher.encrypt(id, 'refresh_token', refreshToken),
          id,
          stored
        )
      return result.changes > 0
    },
    setFeaturing(id: string, enabled: boolean, accessToken: string, refreshToken: string) {
      db.prepare(
        'UPDATE users SET appears_on = ?, access_token = ?, refresh_token = ? WHERE id = ?'
      ).run(
        Number(enabled),
        cipher.encrypt(id, 'access_token', accessToken),
        cipher.encrypt(id, 'refresh_token', refreshToken),
        id
      )
    },
    setPlaylistId(id: string, playlistId: string) {
      db.prepare('UPDATE users SET playlist_id = ? WHERE id = ?').run(playlistId, id)
    },
    removeUser(id: string) {
      return db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0
    },
    replaceArtists(id: string, artists: ReadonlyMap<string, string | null>) {
      transaction(db, () => {
        db.prepare('DELETE FROM followed_artists WHERE user_id = ?').run(id)
        const insert = db.prepare(
          'INSERT INTO followed_artists (user_id, id, name) VALUES (?, ?, ?)'
        )
        for (const [artistId, name] of artists) insert.run(id, artistId, name ?? null)
      })
    },
    publishedAlbums(id: string) {
      return new Set(
        db
          .prepare('SELECT id FROM published_albums WHERE user_id = ?')
          .all(id)
          .map(row => row.id as string)
      )
    },
    publishedTracks(id: string) {
      return new Set(
        db
          .prepare('SELECT id FROM published_tracks WHERE user_id = ?')
          .all(id)
          .map(row => row.id as string)
      )
    },
    reset(id: string) {
      transaction(db, () => {
        db.prepare('DELETE FROM followed_artists WHERE user_id = ?').run(id)
        db.prepare('DELETE FROM published_albums WHERE user_id = ?').run(id)
        db.prepare('DELETE FROM published_tracks WHERE user_id = ?').run(id)
        db.prepare('UPDATE users SET pending_publication = NULL WHERE id = ?').run(id)
      })
    },
    savePublication(id: string, publication: Publication) {
      const result = db
        .prepare('UPDATE users SET pending_publication = ? WHERE id = ?')
        .run(JSON.stringify(publication), id)
      if (!result.changes) throw new Error('User no longer exists')
    },
    finishPublication(id: string, pending: Publication, publication = pending) {
      transaction(db, () => {
        const result = db
          .prepare(
            'UPDATE users SET pending_publication = NULL WHERE id = ? AND pending_publication = ?'
          )
          .run(id, JSON.stringify(pending))
        if (!result.changes) throw new Error('Pending publication no longer exists')
        const album = db.prepare(
          'INSERT INTO published_albums VALUES (?, ?) ON CONFLICT DO NOTHING'
        )
        const track = db.prepare(
          'INSERT INTO published_tracks VALUES (?, ?) ON CONFLICT DO NOTHING'
        )
        for (const albumId of publication.albumIds) album.run(id, albumId)
        for (const uri of publication.trackUris) track.run(id, uri)
      })
    },
  }
}
