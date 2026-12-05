import type { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

import type { Publication, User } from './storage.ts'

type NeDBRecord = Partial<User> & {
  _id: string
  $$indexCreated?: unknown
  $$indexRemoved?: unknown
  $$deleted?: boolean
  pendingPublication?: Publication | null
}

// NeDB appends replacement documents and tombstones. Only the last state is live.
function readCollection(filename: string) {
  let contents: string | undefined
  for (const candidate of [filename, `${filename}~`]) {
    try {
      contents = fs.readFileSync(candidate, 'utf8')
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const records = new Map<string, NeDBRecord>()
  for (const [index, line] of (contents ?? '').split('\n').entries()) {
    if (!line.trim()) continue
    let doc: NeDBRecord | null
    try {
      doc = JSON.parse(line)
    } catch {
      throw new Error(`Invalid NeDB record in ${filename} at line ${index + 1}`)
    }
    if (doc?.$$indexCreated || doc?.$$indexRemoved) continue
    if (typeof doc?._id !== 'string' || !doc._id) {
      throw new Error(`Missing NeDB identifier in ${filename} at line ${index + 1}`)
    }
    if (doc.$$deleted === true) records.delete(doc._id)
    else records.set(doc._id, doc)
  }
  return records.values()
}

export default function importNeDB(db: DatabaseSync, directory: string) {
  const account = db.prepare(`INSERT INTO users
    (id, name, image, artists, subscribed, appears_on, access_token, refresh_token, playlist_id, pending_publication)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const artist = db.prepare('INSERT INTO followed_artists (user_id, id, name) VALUES (?, ?, ?)')
  const album = db.prepare('INSERT INTO published_albums (user_id, id) VALUES (?, ?)')
  const track = db.prepare('INSERT INTO published_tracks (user_id, id) VALUES (?, ?)')
  for (const user of readCollection(path.join(directory, 'db'))) {
    const id = user._id
    if (id === '.' || id === '..' || /[/\\\0]/.test(id))
      throw new Error('Invalid NeDB user directory')
    const pending = user.pendingPublication
    if (
      pending != null &&
      ![pending.albumIds, pending.trackUris].every(
        ids => Array.isArray(ids) && ids.every(value => typeof value === 'string')
      )
    )
      throw new Error(`Invalid pending publication for ${id}`)
    account.run(
      id,
      user.name ?? null,
      user.image ?? null,
      user.artists ?? null,
      Number(Boolean(user.subscribed)),
      Number(user.appears_on !== false),
      user.access_token ?? null,
      user.refresh_token ?? null,
      user.playlistId ?? null,
      pending == null ? null : JSON.stringify(pending)
    )
    for (const row of readCollection(path.join(directory, id, 'artists')))
      artist.run(id, row._id, row.name ?? null)
    for (const row of readCollection(path.join(directory, id, 'albums'))) album.run(id, row._id)
    for (const row of readCollection(path.join(directory, id, 'tracks'))) track.run(id, row._id)
  }
}
