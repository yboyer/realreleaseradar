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
  mountPages(app, 'https://music.example.org/callback')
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
    assert.match(html, /method="post" action="\/connect"/)
    assert.match(html, /<input type="checkbox" id="terms" name="terms" value="accepted" required>/)
    assert.match(html, /<label for="terms">I agree to the <a href="\/terms">Terms of use<\/a>/)
    assert.match(
      html,
      /href="https:\/\/open\.spotify\.com\/playlist\/2wZEvRyE35ldaeh8dpDTnV"[^>]*>\s*<img class="cover"/
    )
    assert.match(html, /<summary>Why Spotify permissions\?<\/summary>/)
    assert.match(html, /public playlist/)
    assert.doesNotMatch(html, /\/logout|<script(?! type="application\/ld\+json")/)
  }
})

it('links to both legal pages before and after sign-in', async () => {
  for (const cookie of ['', profileCookie({ name: 'Listener' })]) {
    const html = await (await fetch(origin, { headers: { cookie } })).text()
    assert.match(html, /href="\/privacy">Privacy policy/)
    assert.match(html, /href="\/terms">Terms of use/)
  }
})

it('serves the legal pages without Spotify authentication or profile data', async () => {
  for (const [page, title] of [
    ['privacy', 'Privacy policy'],
    ['terms', 'Terms of use'],
  ]) {
    const response = await fetch(`${origin}/${page}`, { redirect: 'manual' })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.ok(html.includes(`<h1>${title}</h1>`))
    assert.ok(html.includes(`rel="canonical" href="https://music.example.org/${page}"`))
    assert.match(html, /href="mailto:yboyer\.dev@gmail\.com"/)
    assert.match(html, /href="\/"/)
    assert.doesNotMatch(html, /\/connect|\/logout/)
  }
})

it('explains which accounts receive daily Spotify checks', async () => {
  const html = await (await fetch(`${origin}/privacy`)).text()
  assert.match(html, /checks Spotify access daily only for accounts with a refresh token/)
  assert.match(html, /includes accounts without weekly updates/)
})

it('uses the configured public origin for search and sharing', async () => {
  const html = await (await fetch(`${origin}/?ref=github`)).text()
  assert.match(html, /<title>Real Release Radar – Spotify Release Radar Alternative<\/title>/)
  assert.match(html, /name="description" content="Get new singles and full albums/)
  assert.match(html, /rel="canonical" href="https:\/\/music\.example\.org\/"/)
  assert.match(html, /property="og:url" content="https:\/\/music\.example\.org\/"/)
  assert.match(html, /name="twitter:card" content="summary_large_image"/)
  for (const tag of ['og:image', 'twitter:image']) {
    assert.ok(html.includes(`"${tag}" content="https://music.example.org/share.png"`))
  }
  const data = html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)
  assert.ok(data)
  assert.deepEqual(JSON.parse(data[1]), {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'Real Release Radar',
    url: 'https://music.example.org/',
  })
})

it('serves crawl rules and the sharing image and returns 404 for missing pages', async () => {
  const robots = await fetch(`${origin}/robots.txt`)
  assert.match(robots.headers.get('content-type') ?? '', /^text\/plain/)
  assert.equal((await robots.text()).trim(), 'User-agent: *\nAllow: /')
  const image = await fetch(`${origin}/share.png`)
  assert.equal(image.headers.get('content-type'), 'image/png')
  const png = Buffer.from(await image.arrayBuffer())
  assert.equal(png.readUInt32BE(16), 1200)
  assert.equal(png.readUInt32BE(20), 630)
  for (const path of ['/missing', '/sitemap.xml']) {
    const response = await fetch(origin + path, { redirect: 'manual' })
    assert.equal(response.status, 404)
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
  assert.match(html, /<title>Playlist settings · Real Release Radar<\/title>/)
  assert.doesNotMatch(html, /og:title|twitter:card|application\/ld\+json|rel="canonical"/)
  assert.match(html, /src="https:\/\/i\.scdn\.co\/image\/example"/)
  assert.match(html, /1 followed artist</)
  assert.match(html, /method="post" action="\/toggleFeaturing"/)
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
  assert.match(html, /method="post" action="\/subscribe"/)
  assert.match(html, /action="\/createNow"[^>]*>\s*<button type="submit" class="button primary"/)
  assert.match(html, /action="\/subscribe">\s*<button type="submit" class="button secondary"/)
  assert.doesNotMatch(html, /<details|open\.spotify\.com\/playlist/)
})

it('logs out by clearing the display cookie and returning to the connect screen', async () => {
  const response = await fetch(`${origin}/logout`, {
    method: 'POST',
    headers: { origin: 'https://music.example.org', cookie: profileCookie({ name: 'Lee' }) },
    redirect: 'manual',
  })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
  const cookie = response.headers.get('set-cookie')
  assert.ok(cookie)
  assert.match(cookie, /^user=; Path=\/; Expires=/)
  const home = await fetch(origin, { headers: { cookie: cookie.split(';')[0] } })
  assert.match(await home.text(), /action="\/connect"/)
})

it('keeps revalidation for scripts, stylesheets and text files', async () => {
  for (const [file, type] of [
    ['style.css', 'text/css'],
    ['playlist-status.js', 'text/javascript'],
    ['robots.txt', 'text/plain'],
    ['fonts/inter-license.txt', 'text/plain'],
  ]) {
    const response = await fetch(`${origin}/${file}`, { method: 'HEAD' })
    assert.equal(response.status, 200, file)
    assert.equal(response.headers.get('content-type')?.split(';')[0], type, file)
    assert.equal(response.headers.get('cache-control'), 'public, max-age=0', file)
  }
})

it('serves images and the font with a seven-day cache', async () => {
  for (const [file, type] of [
    ['share.png', 'image/png'],
    ['fonts/inter.woff2', 'font/woff2'],
    ['playlist-cover.jpg', 'image/jpeg'],
    ['logo-light.svg', 'image/svg+xml'],
    ['logo-dark.svg', 'image/svg+xml'],
    ['github.svg', 'image/svg+xml'],
  ]) {
    const response = await fetch(`${origin}/${file}`, { method: 'HEAD' })
    assert.equal(response.status, 200, file)
    assert.equal(response.headers.get('content-type')?.split(';')[0], type, file)
    assert.equal(response.headers.get('cache-control'), 'public, max-age=604800', file)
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
      headers: { origin: 'https://music.example.org', cookie: accountCookie },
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
