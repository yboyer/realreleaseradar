const assert = require('node:assert/strict')
const { once } = require('node:events')
const { after, before, test } = require('node:test')
const cookieParser = require('cookie-parser')
const express = require('express')
const { mountPages, setProfileCookie } = require('./pages')

let server
let origin

before(async () => {
  const app = express()
  app.use(cookieParser())
  app.get('/callback', (_req, res) => {
    setProfileCookie(res, { name: 'Chloé', subscribed: true, appears_on: true }, true)
    res.redirect('/')
  })
  mountPages(app)
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(() => new Promise(resolve => server.close(resolve)))

function profileCookie(profile) {
  const encoded = Buffer.from(JSON.stringify(profile)).toString('base64')
  return `user=${encodeURIComponent(encoded)}`
}

test('shows Spotify Connect without a valid profile', async () => {
  for (const cookie of ['', 'user=invalid', profileCookie(null), profileCookie([])]) {
    const response = await fetch(origin, { headers: { cookie } })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /href="\/connect"/)
    assert.doesNotMatch(html, /\/logout|<script/)
  }
})

test('sets a profile cookie that can accompany the redirect back from Spotify', async () => {
  const response = await fetch(`${origin}/callback`, { redirect: 'manual' })
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /SameSite=Lax/)
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /Secure/)
  const home = await fetch(origin, { headers: { cookie: cookie.split(';')[0] } })
  const html = await home.text()
  assert.match(html, /Chloé/)
  assert.match(html, /role="switch" aria-checked="true"/)
})

test('renders settings from an existing Spotify profile cookie', async () => {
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
  assert.match(html, /action="\/unsubscribe"/)
  assert.match(html, /method="post" action="\/logout"/)
})

test('keeps the switch disabled before subscribing and handles missing profile fields', async () => {
  const cookie = profileCookie({ artists: 0 })
  const html = await (await fetch(origin, { headers: { cookie } })).text()
  assert.match(html, /0 followed artists</)
  assert.doesNotMatch(html, /class="avatar"/)
  assert.match(html, /role="switch" aria-checked="false"[^>]*\bdisabled\b/)
  assert.match(html, /action="\/subscribe"/)
})

test('logs out by clearing the display cookie and returning to the connect screen', async () => {
  const response = await fetch(`${origin}/logout`, {
    method: 'POST',
    headers: { cookie: profileCookie({ name: 'Lee' }) },
    redirect: 'manual',
  })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /^user=; Path=\/; Expires=/)
  const home = await fetch(origin, { headers: { cookie: cookie.split(';')[0] } })
  assert.match(await home.text(), /href="\/connect"/)
})

test('serves the stylesheet, artwork and icons directly', async () => {
  for (const [file, type] of [
    ['style.css', 'text/css'],
    ['playlist-cover.jpg', 'image/jpeg'],
    ['logo-light.svg', 'image/svg+xml'],
    ['logo-dark.svg', 'image/svg+xml'],
    ['github.svg', 'image/svg+xml'],
  ]) {
    const response = await fetch(`${origin}/${file}`, { method: 'HEAD' })
    assert.equal(response.status, 200, file)
    assert.equal(response.headers.get('content-type').split(';')[0], type, file)
  }
})
