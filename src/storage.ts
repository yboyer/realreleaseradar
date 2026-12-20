import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import importNeDB from './migrate-nedb.ts'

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

export default function openStore(directory: string) {
  let filename = ':memory:'
  if (directory !== ':memory:') {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    filename = path.join(directory, 'release-radar.sqlite')
    fs.closeSync(fs.openSync(filename, 'a', 0o600))
  }
  const db = new DatabaseSync(filename)
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 1) return
      if (version !== 0) throw new Error(`Unsupported SQLite schema version: ${version}`)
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
      if (directory !== ':memory:') importNeDB(db, directory)
      db.exec('PRAGMA user_version = 1')
    })
  } catch (error) {
    db.close()
    throw error
  }

  return {
    close() {
      db.close()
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
        access_token: row.access_token,
        refresh_token: row.refresh_token,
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
        accessToken,
        refreshToken
      )
    },
    subscribe(id: string, accessToken: string, refreshToken: string) {
      db.prepare(`INSERT INTO users (id, subscribed, access_token, refresh_token) VALUES (?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET subscribed = 1, access_token = excluded.access_token, refresh_token = excluded.refresh_token`).run(
        id,
        accessToken,
        refreshToken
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
      return (
        db.prepare('DELETE FROM users WHERE id = ? AND refresh_token = ?').run(id, refreshToken)
          .changes > 0
      )
    },
    updateTokens(
      id: string,
      expectedRefreshToken: string | null,
      accessToken: string | null,
      refreshToken: string | null
    ) {
      const result = db
        .prepare(
          'UPDATE users SET access_token = ?, refresh_token = ? WHERE id = ? AND refresh_token IS ?'
        )
        .run(accessToken, refreshToken, id, expectedRefreshToken)
      return result.changes > 0
    },
    setFeaturing(id: string, enabled: boolean, accessToken: string, refreshToken: string) {
      db.prepare(
        'UPDATE users SET appears_on = ?, access_token = ?, refresh_token = ? WHERE id = ?'
      ).run(Number(enabled), accessToken, refreshToken, id)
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
