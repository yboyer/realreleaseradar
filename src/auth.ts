import crypto from 'node:crypto'
import EventEmitter from 'node:events'

import type { ErrorRequestHandler, Request, Response } from 'express'
import cookieParser from 'cookie-parser'
import express from 'express'
import morgan from 'morgan'

import type { FollowedArtists } from './api.ts'
import API from './api.ts'
import config from './config.ts'
import { actionKey, mountPages, requireSameOrigin, setProfileCookie, stateKey } from './pages.ts'
import { requestTokens } from './tools.ts'
import { includesGuestAppearances } from './track-selection.ts'
import usersDb from './users/db.ts'

const randomString = () => crypto.randomBytes(4).toString('hex')

const salt = randomString()
const encrypt = ({ key, value }: { key?: string | null; value: string | number }) =>
  crypto
    .createHmac('sha512', key + salt)
    .update(`${value}`)
    .digest('hex')
    .slice(0, 7)

const codes = {
  [encrypt({
    value: 1,
  })]: `Done. Now just wait a few minutes for the playlist to fill. (~5min). Each friday the content of the playlist "${config.PLAYLIST_NAME}" will be updated with the new releases.`,
  [encrypt({
    value: 2,
  })]: `Done. Each friday the content of the playlist "${config.PLAYLIST_NAME}" will be updated with the new releases.`,
  [encrypt({ value: 3 })]: 'Error. Please retry.',
  [encrypt({ value: 4 })]: 'User not logged. Please signin.',
  [encrypt({ value: 5 })]: 'User deleted.',
  [encrypt({
    value: 6,
  })]: `Include artists appearing on other albums: enabled. Retrieving tracks. Please wait.`,
  [encrypt({
    value: 7,
  })]: `Include artists appearing on other albums: disabled. Retrieving tracks. Please wait.`,
}

type CrawlEvents = {
  createNow: [userId: string]
  crawl: [userId: string, days?: number]
  reset: [userId: string, days?: number]
  delete: [userId: string]
}

const app = Object.assign(express(), { emitter: new EventEmitter<CrawlEvents>() })
app.use(cookieParser(crypto.randomBytes(32).toString('hex')))
app.use(
  morgan<Request, Response>(
    (tokens, req, res) => {
      // Only use the declared route. The mount path can contain the admin key.
      const route = req.route?.path
      return [
        tokens.date(req, res, 'iso'),
        req.method,
        Array.isArray(route) ? route.join('|') : (route ?? '-'),
        tokens.status(req, res) ?? '-',
        tokens['response-time'](req, res) ?? '-',
        'ms',
      ].join(' ')
    },
    { stream: { write: line => console.log(line.trimEnd()) } }
  )
)
app.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

async function setCookieAndSend(res: Response, userId: string) {
  const dbUser = usersDb.getUser(userId)
  setProfileCookie(res, dbUser, config.isProduction)
  if (dbUser) {
    res.cookie('playlistAccount', userId, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProduction,
    })
  } else {
    res.clearCookie('playlistAccount')
  }
  res.redirect('/')
}

interface SpotifyProfile {
  display_name: string | null
  id: string
  images?: { url: string }[]
}

// A browser can log out while a validated callback is still awaiting Spotify.
const callbacks = new Map<string, AbortController>()

interface ActionContext {
  access_token: string
  refresh_token: string
  res: Response
  signal: AbortSignal
  user: SpotifyProfile
}

const actions = {
  async connect({ user, access_token, refresh_token, res, signal }: ActionContext) {
    const api = new API(access_token)
    const { data } = await api.get<FollowedArtists>('me/following?type=artist&limit=1')

    if (signal.aborted) return res.redirect('/')
    const previous = usersDb.getUser(user.id)
    usersDb.connect(
      user.id,
      user.display_name,
      user.images?.[0]?.url,
      data.artists.total,
      access_token,
      refresh_token
    )
    if (previous?.subscribed && (!previous.refresh_token || previous.pendingPublication)) {
      app.emitter.emit('crawl', user.id)
    }
    return setCookieAndSend(res, user.id)
  },

  async createNow({ user, access_token, refresh_token, res }: ActionContext) {
    const account = usersDb.getUser(user.id)
    if (!account) return setCookieAndSend(res, user.id)

    usersDb.updateTokens(user.id, account.refresh_token, access_token, refresh_token)
    app.emitter.emit('createNow', user.id)
    return setCookieAndSend(res, user.id)
  },

  async subscribe({ user, access_token, refresh_token, res }: ActionContext) {
    usersDb.subscribe(user.id, access_token, refresh_token)

    return setCookieAndSend(res, user.id)
  },

  async unsubscribe({ user, res }: ActionContext) {
    const removed = usersDb.removeUser(user.id)
    if (removed) {
      app.emitter.emit('delete', user.id)
    }

    return setCookieAndSend(res, user.id)
  },

  async toggleFeaturing({ user, access_token, refresh_token, res }: ActionContext) {
    const dbUser = usersDb.getUser(user.id)

    if (!dbUser) {
      return setCookieAndSend(res, user.id)
    }

    const enabled = !includesGuestAppearances(dbUser)

    usersDb.setFeaturing(user.id, enabled, access_token, refresh_token)

    return setCookieAndSend(res, user.id)
  },
}

const actionNames = Object.keys(actions) as (keyof typeof actions)[]

const sameOrigin = requireSameOrigin(config.REDIRECT_URI)
app.get(['/connect', '/unsubscribe'], (_req, res) => res.redirect('/'))
app.post('/connect', sameOrigin, express.urlencoded({ extended: false }), (req, res) => {
  if (req.body?.terms !== 'accepted') return res.status(400).send('Please accept the terms of use.')
  return startAuthorization(req, res)
})

app.post(
  ['/createNow', '/unsubscribe', '/subscribe', '/toggleFeaturing'],
  sameOrigin,
  startAuthorization
)

function startAuthorization(req: Request, res: Response) {
  callbacks.get(req.signedCookies[stateKey])?.abort()
  const state = crypto.randomBytes(32).toString('hex')
  const action = req.path.replace('/', '')
  const account = req.signedCookies.playlistAccount
  if (action !== 'connect' && (typeof account !== 'string' || !usersDb.getUser(account))) {
    return res.sendStatus(401)
  }

  const cookieOptions = {
    signed: true,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
  } as const
  res.cookie(stateKey, state, cookieOptions)
  res.cookie(actionKey, authorizationAction(state, action, account), cookieOptions)

  const scope = [
    'user-follow-read',
    'playlist-read-private',
    'playlist-modify-public',
    'ugc-image-upload',
  ].join(' ')
  const params = new URLSearchParams([
    ['response_type', 'code'],
    ['client_id', config.CLIENT_ID],
    ['scope', scope],
    ['redirect_uri', config.REDIRECT_URI],
    ['state', state],
  ])
  res.redirect(`https://accounts.spotify.com/authorize?${params.toString()}`)
}

function authorizationAction(state: string, action: string, account: unknown) {
  return JSON.stringify([state, action, action === 'connect' ? null : account])
}

app.get('/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code || null : null
  const state = typeof req.query.state === 'string' ? req.query.state || null : null
  const storedState = req.signedCookies[stateKey]
  const account = req.signedCookies.playlistAccount
  const action =
    state &&
    actionNames.find(
      name => authorizationAction(state, name, account) === req.signedCookies[actionKey]
    )

  if (code === null || state === null || state !== storedState || !action) {
    return res.redirect(`/done/${encrypt({ value: 3 })}`)
  }

  if (callbacks.has(state)) return res.sendStatus(409)
  const controller = new AbortController()
  const { signal } = controller
  callbacks.set(state, controller)
  try {
    console.log('OAuth action:', action)
    res.clearCookie(stateKey)
    res.clearCookie(actionKey)

    const { refresh_token, access_token } = await requestTokens({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.REDIRECT_URI,
    })

    if (signal.aborted) return res.redirect('/')
    const api = new API(access_token)
    const { data: user } = await api.get<SpotifyProfile>('me')

    if (signal.aborted) return res.redirect('/')
    if (action !== 'connect' && (user.id !== account || !usersDb.getUser(user.id))) {
      return res.sendStatus(403)
    }

    return await actions[action]({
      signal,
      user,
      access_token,
      refresh_token,
      res,
    })
  } finally {
    callbacks.delete(state)
  }
})

const handleSpotifyError: ErrorRequestHandler = (error, _req, res, next) => {
  if (error.status === 403) {
    return res
      .status(403)
      .type('text')
      .send(
        'Spotify denied access. For a Development Mode app, ask the owner to check their Premium subscription and add your Spotify account in Users Management. Then sign in again using Spotify Connect.'
      )
  }
  if (error.code === 'QUOTA_EXCEEDED') {
    return res
      .status(429)
      .type('text')
      .send('The Spotify app has reached its request quota. Try signing in again later.')
  }
  return next(error)
}
app.use(handleSpotifyError)

app.get('/done/:code', (req, res) => {
  res.end(codes[req.params.code])
})

const adminRouter = express.Router()
const adminAuthorization = Buffer.from(`Bearer ${config.ADMIN_KEY}`)
adminRouter.use((req, res, next) => {
  const authorization = Buffer.from(req.get('Authorization') ?? '')
  if (
    !config.ADMIN_KEY ||
    authorization.length !== adminAuthorization.length ||
    !crypto.timingSafeEqual(authorization, adminAuthorization)
  ) {
    return res.set('WWW-Authenticate', 'Bearer').sendStatus(401)
  }
  next()
})
for (const action of ['crawl', 'reset'] as const) {
  adminRouter.post(`/${action}/:userId`, (req, res) => {
    const { nbDays } = req.query
    let days: number | undefined
    if (nbDays !== undefined) {
      if (typeof nbDays !== 'string' || !/^[0-9]+$/.test(nbDays)) return res.sendStatus(400)
      days = Number(nbDays)
      if (days < 1 || days > 365) return res.sendStatus(400)
    }
    app.emitter.emit(action, req.params.userId, days)
    return res.redirect(`/done/${encrypt({ value: 1 })}`)
  })
}
app.use('/admin', adminRouter)

app.get('/ask', (_req, res) => {
  if (!config.DISCUSSION) {
    return res.sendStatus(404)
  }
  res.redirect(config.DISCUSSION)
})

// A missing or expired authorization requires a fresh Spotify sign-in.
app.get('/', (req, res, next) => {
  const id = req.signedCookies.playlistAccount
  if (req.cookies.user && (!id || !usersDb.getUser(id)?.refresh_token)) {
    res.clearCookie('user')
    res.clearCookie('playlistAccount')
    delete req.cookies.user
  }
  next()
})

mountPages(app, config.REDIRECT_URI, state => callbacks.get(state)?.abort())

// Express otherwise logs the original error, which may contain a request URL.
const handleRequestError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(new Error('Request failed after headers were sent'))
  const status = error.status ?? error.statusCode
  res.sendStatus(Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500)
}
app.use(handleRequestError)

export default app
