import type { Server } from 'node:http'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test as it } from 'node:test'

import cookieParser from 'cookie-parser'
import express from 'express'

import { mountPages, setProfileCookie } from './pages.ts'
import { activeJobs, clearSearchResult, reportEmptySearch } from './playlist-job.ts'

let server: Server
let origin: string

before(async () => {
  const app = express()
  app.use(cookieParser('test-secret'))
  app.get('/callback', (_req, res) => {
    setProfileCookie(res, { name: 'Chloé', subscribed: true, appears_on: true }, true)
    res.cookie('playlistAccount', 'listener', { signed: true })
    res.redirect('/')
  })
  mountPages(app)
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP server address')
  origin = `http://127.0.0.1:${address.port}`
})

after(() => new Promise<void>(resolve => server.close(() => resolve())))

function profileCookie(profile: unknown) {
  const encoded = Buffer.from(JSON.stringify(profile)).toString('base64')
  return `user=${encodeURIComponent(encoded)}`
}

it('shows Spotify Connect without a valid profile', async () => {
  for (const cookie of ['', 'user=invalid', profileCookie(null), profileCookie([])]) {
    const response = await fetch(origin, { headers: { cookie } })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /href="\/connect"/)
    assert.doesNotMatch(html, /\/logout|<script/)
  }
})

it('sets a profile cookie that can accompany the redirect back from Spotify', async () => {
  const response = await fetch(`${origin}/callback`, { redirect: 'manual' })
  const cookie = response.headers.get('set-cookie')
  assert.ok(cookie)
  assert.match(cookie, /SameSite=Lax/)
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /Secure/)
  const home = await fetch(origin, { headers: { cookie: cookie.split(';')[0] } })
  const html = await home.text()
  assert.match(html, /Chloé/)
  assert.match(html, /role="switch" aria-checked="true"/)
})

it('renders settings from an existing Spotify profile cookie', async () => {
  const cookie = profileCookie({
    name: 'Chloé & Zoë',
    image: 'https://i.scdn.co/image/example',
    artists: 1,
    subscribed: true,
    includeFeaturing: true,
  })
  const html = await (await fetch(origin, { headers: { cookie } })).text()
  assert.match(html, /Chloé &amp; Zoë/)
  assert.match(html, /src="https:\/\/i\.scdn\.co\/image\/example"/)
  assert.match(html, /1 followed artist</)
  assert.match(html, /method="get" action="\/toggleFeaturing"/)
  assert.match(html, /role="switch" aria-checked="true"[^>]*>/)
  assert.doesNotMatch(html, /\bdisabled\b/)
  assert.match(html, /method="post" action="\/unsubscribe"/)
  assert.match(html, /method="post" action="\/logout"/)
})

it('keeps the switch disabled before subscribing and handles missing profile fields', async () => {
  const cookie = profileCookie({ artists: 0 })
  const html = await (await fetch(origin, { headers: { cookie } })).text()
  assert.match(html, /0 followed artists</)
  assert.doesNotMatch(html, /class="avatar"/)
  assert.match(html, /role="switch" aria-checked="false"[^>]*\bdisabled\b/)
  assert.match(html, /method="get" action="\/subscribe"/)
})

it('logs out by clearing the display cookie and returning to the connect screen', async () => {
  const response = await fetch(`${origin}/logout`, {
    method: 'POST',
    headers: { cookie: profileCookie({ name: 'Lee' }) },
    redirect: 'manual',
  })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
  const cookie = response.headers.get('set-cookie')
  assert.ok(cookie)
  assert.match(cookie, /^user=; Path=\/; Expires=/)
  const home = await fetch(origin, { headers: { cookie: cookie.split(';')[0] } })
  assert.match(await home.text(), /href="\/connect"/)
})

it('serves the stylesheet, artwork and icons directly', async () => {
  for (const [file, type] of [
    ['style.css', 'text/css'],
    ['playlist-cover.jpg', 'image/jpeg'],
    ['logo-light.svg', 'image/svg+xml'],
    ['logo-dark.svg', 'image/svg+xml'],
    ['github.svg', 'image/svg+xml'],
  ]) {
    const response = await fetch(`${origin}/${file}`, { method: 'HEAD' })
    assert.equal(response.status, 200, file)
    assert.equal(response.headers.get('content-type')?.split(';')[0], type, file)
  }
})

it('only cancels a search for the authenticated account', async () => {
  const response = await fetch(`${origin}/callback`, { redirect: 'manual' })
  const cookie = response.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ')
  const controller = new AbortController()
  activeJobs.set('listener', { phase: 'searching', controller })
  const cancel = (accountCookie: string) =>
    fetch(`${origin}/cancel`, {
      method: 'POST',
      headers: { cookie: accountCookie },
      redirect: 'manual',
    })
  try {
    await cancel('playlistAccount=listener')
    assert.equal(controller.signal.aborted, false)
    const page = await fetch(origin, { headers: { cookie } })
    assert.match(await page.text(), /action="\/cancel"/)
    await cancel(cookie)
    assert.equal(controller.signal.aborted, true)
    const publication = new AbortController()
    activeJobs.set('listener', { phase: 'updating', controller: publication })
    await cancel(cookie)
    assert.equal(publication.signal.aborted, false)
    const status = await fetch(`${origin}/playlist-status`, { headers: { cookie } })
    assert.deepEqual(await status.json(), { phase: 'updating' })
  } finally {
    activeJobs.delete('listener')
  }
})

it('shows an empty search result only to the signed-in listener', async () => {
  const response = await fetch(`${origin}/callback`, { redirect: 'manual' })
  const cookie = response.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ')
  reportEmptySearch('listener')
  try {
    const page = await fetch(origin, { headers: { cookie } })
    const html = await page.text()
    assert.match(html, /role="status">No new tracks found\. Your playlist is unchanged\./)
    assert.match(html, /action="\/createNow"/)
    const status = await fetch(`${origin}/playlist-status`, { headers: { cookie } })
    assert.deepEqual(await status.json(), { phase: 'noNewTracks' })
    const unsigned = await fetch(`${origin}/playlist-status`, {
      headers: { cookie: 'playlistAccount=listener' },
    })
    assert.deepEqual(await unsigned.json(), { phase: 'idle' })
  } finally {
    clearSearchResult('listener')
  }
})
