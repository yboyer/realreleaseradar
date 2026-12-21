import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type { Publication, User } from './storage.ts'
import type { TokenCipher } from './token-cipher.ts'

type NeDBRecord = Partial<User> & {
  _id: string
  $$indexCreated?: unknown
  $$indexRemoved?: unknown
  $$deleted?: boolean
  pendingPublication?: Publication | null
}

function isFile(filename: string) {
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) throw new Error('Expected a regular NeDB file.')
  return !!stat
}

function userDirectory(directory: string, id: string) {
  if (id === '.' || id === '..' || /[/\\\0]/.test(id))
    throw new Error('Invalid NeDB user directory')
  const folder = path.join(directory, id)
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new Error('Expected a real NeDB user directory.')
  return folder
}

// NeDB appends replacement documents and tombstones. Only the last state is live.
function readCollection(filename: string, remember: (file: string, bytes: Buffer) => void) {
  let contents: string | undefined
  for (const candidate of [filename, `${filename}~`]) {
    if (!isFile(candidate)) continue
    const bytes = fs.readFileSync(candidate)
    remember(candidate, bytes)
    contents = bytes.toString('utf8')
    break
  }
  const records = new Map<string, NeDBRecord>()
  for (const [index, line] of (contents ?? '').split('\n').entries()) {
    if (!line.trim()) continue
    let doc: NeDBRecord | null
    try {
      doc = JSON.parse(line)
    } catch {
      throw new Error(`Invalid NeDB record in ${path.basename(filename)} at line ${index + 1}`)
    }
    if (doc?.$$indexCreated || doc?.$$indexRemoved) continue
    if (typeof doc?._id !== 'string' || !doc._id) {
      throw new Error(`Missing NeDB identifier in ${path.basename(filename)} at line ${index + 1}`)
    }
    if (doc.$$deleted === true) records.delete(doc._id)
    else records.set(doc._id, doc)
  }
  return records.values()
}

export default function importNeDB(db: DatabaseSync, directory: string, cipher: TokenCipher) {
  // The import transaction records only the files whose bytes were actually parsed.
  db.exec('CREATE TABLE nedb_import (file TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT')
  const insert = db.prepare('INSERT INTO nedb_import VALUES (?, ?)')
  const read = (filename: string) =>
    readCollection(filename, (file, bytes) => {
      insert.run(path.relative(directory, file), createHash('sha256').update(bytes).digest('hex'))
    })
  const account = db.prepare(`INSERT INTO users
    (id, name, image, artists, subscribed, appears_on, access_token, refresh_token, playlist_id, pending_publication)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const artist = db.prepare('INSERT INTO followed_artists (user_id, id, name) VALUES (?, ?, ?)')
  const album = db.prepare('INSERT INTO published_albums (user_id, id) VALUES (?, ?)')
  const track = db.prepare('INSERT INTO published_tracks (user_id, id) VALUES (?, ?)')
  for (const user of read(path.join(directory, 'db'))) {
    const id = user._id
    const folder = userDirectory(directory, id)
    const pending = user.pendingPublication
    if (
      pending != null &&
      ![pending.albumIds, pending.trackUris].every(
        ids => Array.isArray(ids) && ids.every(value => typeof value === 'string')
      )
    )
      throw new Error('Invalid pending publication')
    account.run(
      id,
      user.name ?? null,
      user.image ?? null,
      user.artists ?? null,
      Number(Boolean(user.subscribed)),
      Number(user.appears_on !== false),
      cipher.encrypt(id, 'access_token', user.access_token ?? null),
      cipher.encrypt(id, 'refresh_token', user.refresh_token ?? null),
      user.playlistId ?? null,
      pending == null ? null : JSON.stringify(pending)
    )
    for (const row of read(path.join(folder, 'artists'))) artist.run(id, row._id, row.name ?? null)
    for (const row of read(path.join(folder, 'albums'))) album.run(id, row._id)
    for (const row of read(path.join(folder, 'tracks'))) track.run(id, row._id)
  }
}

export function cleanupImport(db: DatabaseSync, directory: string) {
  // Neither v1 databases nor older interrupted upgrades have proof of import.
  if (
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'nedb_import'").get()
  )
    return
  const files = db.prepare('SELECT file, digest FROM nedb_import ORDER BY rowid DESC').all()
  for (const { file, digest } of files) {
    if (typeof file !== 'string') throw new Error('Invalid NeDB import record.')
    const parts = file.split(path.sep)
    let filename: string
    if (parts.length === 1 && /^db~?$/.test(file)) {
      filename = path.join(directory, file)
    } else if (parts.length === 2 && parts[0] && /^(artists|albums|tracks)~?$/.test(parts[1])) {
      filename = path.join(userDirectory(directory, parts[0]), parts[1])
    } else {
      throw new Error('Invalid NeDB import path.')
    }
    if (!isFile(filename)) continue
    const current = createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
    if (current === digest) fs.unlinkSync(filename)
    else console.warn('Changed NeDB file preserved after migration.')
  }
  db.exec('DROP TABLE nedb_import')
}
