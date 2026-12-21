import type { Server } from 'node:http'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test as it, mock } from 'node:test'
import { format } from 'node:util'

import type { InternalAxiosRequestConfig, RawAxiosResponseHeaders } from 'axios'
import axios from 'axios'

import openStore from '../storage.ts'

// Use the development configuration and a fake Spotify transport in this test process.
process.env.NODE_ENV = 'development'
process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32)
process.env.ADMIN_KEY = 'test-admin'
process.env.CLIENT_ID = 'test'
process.env.CLIENT_SECRET = 'test'
delete process.env.REDIRECT_URI
const redirectUri = 'http://127.0.0.1:3000/callback'
const store = openStore(':memory:', 'ab'.repeat(32))
after(() => store.close())
let respond: (config: InternalAxiosRequestConfig) => Promise<{ data: unknown }>
mock.module('../users/db.ts', { exports: { default: store } })
mock.module(import.meta.resolve('axios'), {
  exports: {
    default: axios.create({
      adapter: async config => ({
        status: 200,
        statusText: '',
        headers: {},
        config,
        ...(await respond(config)),
      }),
    }),
  },
})
const { checkAuthorizations, refresh } = await import('../tools.ts')
const { default: auth } = await import('../auth.ts')
const { default: API } = await import('../api.ts')

function spotifyError(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
  headers: RawAxiosResponseHeaders = {}
) {
  return new axios.AxiosError(`Spotify returned ${status}`, undefined, config, undefined, {
    config,
    statusText: '',
    status,
    data,
    headers,
  })
}

let origin: string
let server: Server
before(async () => {
  server = auth.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP server address')
  origin = `http://127.0.0.1:${address.port}`
})
after(() => server[Symbol.asyncDispose]())

const adminRequest = {
  method: 'POST',
  headers: { authorization: 'Bearer test-admin' },
  redirect: 'manual',
} as const

it('logs route templates and statuses without request or account secrets', async ({
  mock: testMock,
}) => {
  const logs: string[] = []
  const capture = (...args: unknown[]) => logs.push(format(...args))
  testMock.method(console, 'log', capture)
  testMock.method(console, 'error', capture)
  await fetch(`${origin}/admin/crawl/private-id?nbDays=7`, adminRequest)
  for (const path of [
    '/admin/test-admin/crawl/private-id?nbDays=7',
    '/admin/wrong-key/reset/private-id',
    '/callback?code=private-code&state=private-state',
    '/done/private-result',
    '/unknown/private-path?token=private-token',
    '/admin/test-admin/reset/%FFprivate-id',
  ]) {
    await fetch(origin + path, { redirect: 'manual' })
  }
  respond = async config => respondToSignIn(config, 'private-account')
  assert.equal((await signIn('connect')).status, 302)
  store.removeUser('private-account')
  respond = async config => {
    throw spotifyError(config, 502, { error_description: 'private-error' })
  }
  assert.equal((await signIn('connect')).status, 502)
  const output = logs.join('\n')
  assert.match(output, /POST \/crawl\/:userId 302/)
  assert.match(output, /GET \/callback 502/)
  assert.match(output, /GET - 404/)
  assert.doesNotMatch(
    output,
    /private-|test-admin|wrong-key|test-code|new-access|new-refresh|127\.0\.0\.1|\?/
  )
})

for (const action of ['crawl', 'reset']) {
  it(`admin ${action} requires a POST with the configured bearer key`, async ({
    mock: testMock,
  }) => {
    const emit = testMock.method(auth.emitter, 'emit')
    const url = `${origin}/admin/${action}/listener`
    for (const authorization of ['', 'test-admin', 'Basic test-admin', 'Bearer fake-admin']) {
      const response = await fetch(url, {
        ...adminRequest,
        headers: authorization ? { authorization } : {},
      })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('www-authenticate'), 'Bearer')
    }
    const legacy = `${origin}/admin/test-admin/${action}/listener`
    assert.equal((await fetch(legacy)).status, 401)
    assert.equal((await fetch(legacy, adminRequest)).status, 404)
    assert.equal((await fetch(url, { ...adminRequest, method: 'GET' })).status, 404)
    assert.equal(emit.mock.callCount(), 0)
  })

  it(`admin ${action} preserves the default or forwards valid days`, async ({ mock: testMock }) => {
    const emit = testMock.method(auth.emitter, 'emit')
    for (const [query, days] of [
      ['', undefined],
      ['?nbDays=1', 1],
      ['?nbDays=365', 365],
      ['?nbDays=007', 7],
    ] as const) {
      const response = await fetch(`${origin}/admin/${action}/listener${query}`, adminRequest)
      assert.equal(response.status, 302)
      assert.deepEqual(
        emit.mock.calls.map(call => call.arguments),
        [[action, 'listener', days]]
      )
      emit.mock.resetCalls()
    }
  })

  it(`admin ${action} rejects invalid days without emitting events`, async ({ mock: testMock }) => {
    const emit = testMock.method(auth.emitter, 'emit')
    for (const value of [
      '',
      '0',
      '366',
      '-1',
      '%2B1',
      '1.5',
      '1e2',
      '0x10',
      'NaN',
      'Infinity',
      '%201',
      '1&nbDays=2',
    ]) {
      const response = await fetch(
        `${origin}/admin/${action}/listener?nbDays=${value}`,
        adminRequest
      )
      assert.equal(response.status, 400, value)
      assert.equal(emit.mock.callCount(), 0, value)
    }
  })
}

it('requires explicit acceptance before starting Spotify authorization', async () => {
  const connect = `${origin}/connect`
  const direct = await fetch(connect, { redirect: 'manual' })
  assert.equal(direct.headers.get('location'), '/')
  for (const body of ['', 'terms=false', 'terms=accepted&terms=false']) {
    const response = await fetch(connect, {
      method: 'POST',
      headers: { origin: new URL(redirectUri).origin },
      body: new URLSearchParams(body),
      redirect: 'manual',
    })
    assert.equal(response.status, 400)
    assert.equal(response.headers.has('set-cookie'), false)
  }
  const crossOrigin = await fetch(connect, {
    method: 'POST',
    headers: { origin: 'https://other.example' },
    body: new URLSearchParams({ terms: 'accepted' }),
    redirect: 'manual',
  })
  assert.equal(crossOrigin.status, 403)
  for (const action of ['subscribe', 'toggleFeaturing', 'createNow']) {
    const response = await fetch(`${origin}/${action}`, {
      method: 'POST',
      headers: { origin: new URL(redirectUri).origin },
      redirect: 'manual',
    })
    assert.equal(response.status, 401)
  }
})

it('rejects user actions without a trusted POST', async () => {
  for (const action of [
    'connect',
    'createNow',
    'subscribe',
    'unsubscribe',
    'toggleFeaturing',
    'cancel',
    'logout',
  ]) {
    const url = `${origin}/${action}`
    const direct = await fetch(url, { redirect: 'manual' })
    assert.ok([302, 404].includes(direct.status))
    assert.ok([null, '/'].includes(direct.headers.get('location')))
    assert.equal(direct.headers.has('set-cookie'), false)
    for (const source of [undefined, 'null', 'https://other.example']) {
      const response = await fetch(url, {
        method: 'POST',
        headers: source ? { origin: source } : {},
        redirect: 'manual',
      })
      assert.equal(response.status, 403, action)
      assert.equal(response.headers.has('set-cookie'), false)
    }
  }
})

it('protects both OAuth cookies and rejects unsigned state', async () => {
  const start = await fetch(`${origin}/connect`, {
    method: 'POST',
    headers: { origin: new URL(redirectUri).origin },
    body: new URLSearchParams({ terms: 'accepted' }),
    redirect: 'manual',
  })
  const cookies = start.headers.getSetCookie()
  assert.equal(cookies.length, 2)
  for (const cookie of cookies) {
    assert.match(cookie, /^(spotify_auth_state|rrr_action)=s%3A/)
    assert.match(cookie, /; HttpOnly/)
    assert.match(cookie, /; SameSite=Lax/)
  }
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
  assert.ok(state)
  const action = cookies.find(cookie => cookie.startsWith('rrr_action='))
  assert.ok(action)
  const callback = await fetch(`${origin}/callback?code=test-code&state=${state}`, {
    headers: { cookie: `spotify_auth_state=${state}; ${action.split(';')[0]}` },
    redirect: 'manual',
  })
  assert.match(callback.headers.get('location') ?? '', /^\/done\//)
  assert.equal(callback.headers.has('set-cookie'), false)
})

it('clears both OAuth cookies so a pending connect cannot finish after logout', async () => {
  const trusted = new URL(redirectUri).origin
  const start = await fetch(`${origin}/connect`, {
    method: 'POST',
    headers: { origin: trusted },
    body: new URLSearchParams({ terms: 'accepted' }),
    redirect: 'manual',
  })
  const pending = start.headers.getSetCookie().map(value => value.split(';')[0])
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
  assert.ok(state)
  const logout = await fetch(`${origin}/logout`, {
    method: 'POST',
    headers: { origin: trusted, cookie: pending.join('; ') },
    redirect: 'manual',
  })
  const cleared = logout.headers
    .getSetCookie()
    .filter(value => value.includes('=; Path=/; Expires='))
    .map(value => value.split('=')[0])
  assert.deepEqual(
    new Set(cleared),
    new Set(['user', 'playlistAccount', 'spotify_auth_state', 'rrr_action'])
  )
  const remaining = pending.filter(value => !cleared.includes(value.split('=')[0]))
  const late = await fetch(`${origin}/callback?code=fake&state=${state}`, {
    headers: { cookie: remaining.join('; ') },
    redirect: 'manual',
  })
  assert.match(late.headers.get('location') ?? '', /^\/done\//)
  assert.equal(late.headers.has('set-cookie'), false)
})

async function signIn(action: string, session = '') {
  const start = await fetch(`${origin}/${action}`, {
    method: 'POST',
    headers: { origin: new URL(redirectUri).origin, cookie: session },
    body: action === 'connect' ? new URLSearchParams({ terms: 'accepted' }) : undefined,
    redirect: 'manual',
  })
  assert.equal(start.status, 302)
  const url = new URL(start.headers.get('location') ?? '')
  assert.equal(url.origin + url.pathname, 'https://accounts.spotify.com/authorize')
  assert.equal(url.searchParams.get('redirect_uri'), redirectUri)
  assert.deepEqual(
    new Set((url.searchParams.get('scope') ?? '').split(' ')),
    new Set([
      'user-follow-read',
      'playlist-read-private',
      'playlist-modify-public',
      'ugc-image-upload',
    ])
  )
  const cookie = start.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ')
  const query = new URLSearchParams({
    code: 'test-code',
    state: url.searchParams.get('state') ?? '',
  })
  return fetch(`${origin}/callback?${query}`, {
    headers: { cookie: [session, cookie].filter(Boolean).join('; ') },
    redirect: 'manual',
  })
}

async function connectAccount() {
  const response = await signIn('connect')
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('playlistAccount='))
  assert.ok(cookie)
  return cookie.split(';')[0]
}

function respondToSignIn(config: InternalAxiosRequestConfig, id: string) {
  switch (config.url) {
    case 'https://accounts.spotify.com/api/token':
      return { data: { access_token: 'new-access', refresh_token: 'new-refresh' } }
    case 'me':
      return { data: { id, display_name: 'Listener' } }
    case 'me/following?type=artist&limit=1':
      return { data: { artists: { total: 3 } } }
    default:
      throw new Error(`Unexpected Spotify request: ${config.url}`)
  }
}

it('unsubscribe requires a same-origin POST and the same account throughout OAuth', async () => {
  const id = 'subscribed-listener'
  const other = 'other-listener'
  async function subscribe(account: string) {
    respond = async config => respondToSignIn(config, account)
    const cookie = await connectAccount()
    assert.equal((await signIn('subscribe', cookie)).status, 302)
    return cookie
  }
  const cookie = await subscribe(id)
  const otherCookie = await subscribe(other)
  const url = `${origin}/unsubscribe`
  const trustedOrigin = new URL(redirectUri).origin
  const post = (headers: Record<string, string>) =>
    fetch(url, { method: 'POST', headers, redirect: 'manual' })

  const get = await fetch(url, { headers: { cookie }, redirect: 'manual' })
  assert.equal(get.headers.get('location'), '/')
  assert.equal((await post({ cookie })).status, 403)
  assert.equal((await post({ cookie, origin: 'https://other.example' })).status, 403)
  assert.equal((await post({ origin: trustedOrigin })).status, 401)
  assert.equal(
    (await post({ origin: trustedOrigin, cookie: 'playlistAccount=forged' })).status,
    401
  )

  async function unsubscribe(session: string, spotifyId: string) {
    const start = await post({ cookie, origin: trustedOrigin })
    assert.equal(start.status, 302)
    const target = new URL(start.headers.get('location') ?? '')
    assert.equal(target.origin, 'https://accounts.spotify.com')
    assert.equal(target.searchParams.has('show_dialog'), false)
    const cookies = start.headers.getSetCookie().map(value => value.split(';')[0])
    const query = new URLSearchParams({
      code: 'test-code',
      state: target.searchParams.get('state') ?? '',
    })
    respond = async config => respondToSignIn(config, spotifyId)
    return fetch(`${origin}/callback?${query}`, {
      headers: { cookie: [session, ...cookies].join('; ') },
      redirect: 'manual',
    })
  }

  assert.equal((await unsubscribe(cookie, other)).status, 403)
  const switched = await unsubscribe(otherCookie, other)
  assert.match(switched.headers.get('location') ?? '', /^\/done\//)
  assert.ok(store.getUser(id))
  assert.ok(store.getUser(other))

  const result = await unsubscribe(cookie, id)
  assert.equal(result.headers.get('location'), '/')
  assert.equal(store.getUser(id), null)
  assert.ok(store.getUser(other))
})

it('refresh stores a rotated token and keeps it across renewals and temporary errors', async () => {
  const id = 'rotation'
  store.subscribe(id, 'access', 'first')
  const tokensUsed: (string | null)[] = []
  respond = async config => {
    const form = new URLSearchParams(config.data)
    assert.equal(form.get('grant_type'), 'refresh_token')
    tokensUsed.push(form.get('refresh_token'))
    if (tokensUsed.length === 1)
      return { data: { access_token: 'access-2', refresh_token: 'second' } }
    if (tokensUsed.length === 2) return { data: { access_token: 'access-3' } }
    throw spotifyError(config, 503, { error: 'temporarily_unavailable' })
  }
  assert.equal(await refresh(id), 'access-2')
  assert.equal(await refresh(id), 'access-3')
  await assert.rejects(refresh(id), { status: 503 })
  assert.deepEqual(tokensUsed, ['first', 'second', 'second'])
  assert.equal(store.getUser(id)?.access_token, 'access-3')
  assert.equal(store.getUser(id)?.refresh_token, 'second')
  assert.ok(store.subscribedIds().includes(id))
})

it('daily checks remove revoked one-time listeners and keep accounts after temporary failures', async () => {
  const id = 'one-time'
  respond = async config => respondToSignIn(config, id)
  const login = await signIn('connect')
  const cookie = login.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ')
  store.subscribe('temporary', 'access', 'temporary-refresh')
  store.connect(id, 'Listener', null, 2, 'access', 'revoked-refresh')
  respond = async config => {
    const token = new URLSearchParams(config.data).get('refresh_token')
    if (token === 'temporary-refresh') throw spotifyError(config, 503, {})
    if (token === 'revoked-refresh') {
      throw spotifyError(config, 400, {
        error: 'invalid_grant',
        error_description: 'Refresh token revoked',
      })
    }
    return { data: { access_token: 'valid' } }
  }
  await checkAuthorizations()
  assert.equal(store.getUser(id), null)
  assert.equal(store.getUser('temporary')?.refresh_token, 'temporary-refresh')
  const home = await fetch(origin, { headers: { cookie } })
  assert.match(await home.text(), /Connect with Spotify/)
  assert.match(home.headers.get('set-cookie') ?? '', /user=; Path=\//)
})

it('shows sign-in for an expired subscription even with a cached active profile', async () => {
  const id = 'cached-subscriber'
  store.subscribe(id, 'first', 'old')
  respond = async config => respondToSignIn(config, id)
  const login = await signIn('connect')
  const cookie = login.headers
    .getSetCookie()
    .map(value => value.split(';')[0])
    .join('; ')
  const home = () => fetch(origin, { headers: { cookie } })
  assert.match(await (await home()).text(), /Subscription active/)
  assert.ok(store.updateTokens(id, 'new-refresh', null, null))
  const expired = await home()
  const html = await expired.text()
  assert.match(html, /Connect with Spotify/)
  assert.doesNotMatch(html, /Subscription active/)
  assert.ok(store.getUser(id)?.subscribed)
  store.removeUser(id)
})

it('does not read old tokens before completing verified sign-in', async ({ mock: testMock }) => {
  const id = 'repair-account'
  store.subscribe(id, 'old', 'old-refresh')
  respond = async config => respondToSignIn(config, id)
  const get = store.getUser.bind(store)
  const connect = testMock.method(store, 'connect')
  testMock.method(store, 'getUser', (account: string) => {
    if (!connect.mock.callCount()) throw new Error('Damaged token')
    return get(account)
  })
  assert.equal((await signIn('connect')).status, 302)
  assert.equal(get(id)?.refresh_token, 'new-refresh')
  store.removeUser(id)
})

it('an expired authorization pauses only that listener and signing in resumes their pending playlist', async () => {
  const id = 'expired'
  const published = { albumIds: ['previous-album'], trackUris: ['previous-track'] }
  const pending = { albumIds: ['new-album'], trackUris: ['new-track'] }
  store.subscribe(id, 'expired-access', 'expired-refresh')
  store.setFeaturing(id, false, 'expired-access', 'expired-refresh')
  store.setPlaylistId(id, 'original-playlist')
  store.savePublication(id, published)
  store.finishPublication(id, published)
  store.savePublication(id, pending)
  const previous = store.getUser(id)

  const expired = mock.fn(async (config: InternalAxiosRequestConfig) => {
    throw spotifyError(config, 400, {
      error: 'invalid_grant',
      error_description: 'Refresh token expired',
    })
  })
  respond = expired
  await assert.rejects(refresh(id), { code: 'invalid_grant', message: /Spotify Connect/ })
  await assert.rejects(refresh(id), { code: 'invalid_grant' })
  assert.equal(expired.mock.callCount(), 1)
  assert.deepEqual(store.getUser(id), { ...previous, refresh_token: null, access_token: null })
  assert.ok(!store.subscribedIds().includes(id))

  const crawls: string[] = []
  auth.emitter.once('crawl', userId => crawls.push(userId))
  const requests: InternalAxiosRequestConfig[] = []
  respond = async config => {
    requests.push(config)
    return respondToSignIn(config, id)
  }
  const callback = await signIn('connect')
  assert.equal(callback.status, 302)
  assert.equal(callback.headers.get('location'), '/')
  const [exchange, profile] = requests
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.data)), {
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code: 'test-code',
  })
  assert.equal(profile.headers.get('Authorization'), 'Bearer new-access')
  assert.deepEqual(crawls, [id])
  assert.ok(store.subscribedIds().includes(id))
  assert.deepEqual(store.getUser(id), {
    ...previous,
    access_token: 'new-access',
    refresh_token: 'new-refresh',
    name: 'Listener',
    artists: 3,
  })
  assert.deepEqual(store.publishedAlbums(id), new Set(published.albumIds))
  assert.deepEqual(store.publishedTracks(id), new Set(published.trackUris))
})

it('a late refresh response cannot overwrite a new authorization', async () => {
  const id = 'reconnected'
  for (const outcome of ['revoked', 'invalid', 'success']) {
    store.subscribe(id, 'old-access', 'old-refresh')
    respond = async config => {
      store.subscribe(id, 'fresh-access', 'fresh-refresh')
      if (outcome !== 'success') {
        throw spotifyError(config, 400, {
          error: 'invalid_grant',
          error_description: outcome === 'revoked' ? 'Refresh token revoked' : undefined,
        })
      }
      return { data: { access_token: 'late-access', refresh_token: 'late-refresh' } }
    }
    assert.equal(await refresh(id), 'fresh-access')
    assert.equal(store.getUser(id)?.refresh_token, 'fresh-refresh')
  }
})

it('subscribing and changing guest appearances save settings without playlist work', async ({
  mock: testMock,
}) => {
  const id = 'guest-settings'
  respond = async config => respondToSignIn(config, id)
  const emit = testMock.method(auth.emitter, 'emit')

  const cookie = await connectAccount()
  assert.equal((await signIn('subscribe', cookie)).status, 302)
  assert.ok(store.subscribedIds().includes(id))

  for (const enabled of [false, true]) {
    assert.equal((await signIn('toggleFeaturing', cookie)).status, 302)
    const account = store.getUser(id)
    assert.ok(account)
    assert.equal(account.appears_on, enabled)
    assert.equal(account.access_token, 'new-access')
    assert.equal(account.refresh_token, 'new-refresh')
  }
  assert.equal(emit.mock.callCount(), 0)
})

it('sign-in explains Development Mode access when Spotify refuses the profile', async () => {
  let attempts = 0
  respond = async config => {
    if (config.url !== 'me') return respondToSignIn(config, 'not-allowed')
    attempts++
    throw spotifyError(config, 403, { error: { message: 'Forbidden' } })
  }
  const callback = await signIn('connect')
  assert.equal(callback.status, 403)
  assert.match(await callback.text(), /Users Management/)
  assert.equal(attempts, 1)
  assert.equal(store.getUser('not-allowed'), null)
})

it('Spotify rate limits retry the original request and an exhausted app quota stops it', async () => {
  const api = new API('access')
  const payload = { items: [{ uri: 'spotify:track:1' }] }
  let attempts = 0
  respond = async config => {
    attempts++
    assert.equal(config.method, 'delete')
    assert.deepEqual(JSON.parse(config.data), payload)
    if (attempts === 1)
      throw spotifyError(
        config,
        429,
        { error: { message: 'Too many requests' } },
        { 'retry-after': '0' }
      )
    return { data: { snapshot_id: 'snapshot' } }
  }
  const { data } = await api.delete('playlists/radar/items', { data: payload })
  assert.equal(data.snapshot_id, 'snapshot')
  assert.equal(attempts, 2)

  attempts = 0
  respond = async config => {
    attempts++
    throw spotifyError(
      config,
      429,
      { error: { reason: 'QUOTA_EXCEEDED', message: 'Too many requests' } },
      { 'retry-after': '0' }
    )
  }
  await assert.rejects(api.get('me/playlists'), { status: 429, code: 'QUOTA_EXCEEDED' })
  assert.equal(attempts, 1)
})

it('Spotify receives an accepted batch only once when its response fails', async () => {
  const tracks: string[] = []
  respond = async config => {
    tracks.push(...JSON.parse(config.data).uris)
    throw spotifyError(
      config,
      503,
      { error: { message: 'Service unavailable' } },
      { 'retry-after': '0' }
    )
  }
  const uris = ['spotify:track:1']
  const api = new API('access')
  await assert.rejects(api.post('playlists/radar/items', { uris }), { status: 503 })
  assert.deepEqual(tracks, uris)
})

for (const endpoint of [
  'https://accounts.spotify.com/api/token',
  'me',
  'me/following?type=artist&limit=1',
]) {
  it(`logout cancels a callback waiting on ${endpoint}`, { timeout: 5000 }, async () => {
    const headers = { origin: new URL(redirectUri).origin }
    const start = await fetch(`${origin}/connect`, {
      method: 'POST',
      headers,
      body: new URLSearchParams({ terms: 'accepted' }),
      redirect: 'manual',
    })
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state')
    assert.ok(state)
    const cookie = start.headers
      .getSetCookie()
      .map(value => value.split(';')[0])
      .join('; ')
    const reached = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const id = 'cancelled-account'
    respond = async config => {
      if (config.url === endpoint) {
        reached.resolve()
        await resume.promise
      }
      return respondToSignIn(config, id)
    }
    const callback = fetch(`${origin}/callback?code=fake&state=${state}`, {
      headers: { cookie },
      redirect: 'manual',
    })
    try {
      await Promise.race([
        reached.promise,
        callback.then(() => assert.fail('Callback finished before logout')),
      ])
      const logout = await fetch(`${origin}/logout`, {
        headers: { ...headers, cookie },
        method: 'POST',
        redirect: 'manual',
      })
      assert.equal(logout.status, 303)
    } finally {
      resume.resolve()
    }
    const result = await callback
    assert.equal(result.status, 302)
    assert.doesNotMatch(result.headers.get('set-cookie') ?? '', /user=|playlistAccount=/)
    assert.equal(store.getUser(id), null)
  })
}
