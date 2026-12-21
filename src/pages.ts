import path from 'node:path'

import type { Express, RequestHandler, Response } from 'express'
import express from 'express'

import type { User } from './storage.ts'
import { activeJobs, playlistPhase } from './playlist-job.ts'

export const stateKey = 'spotify_auth_state'
export const actionKey = 'rrr_action'

function setProfileCookie(
  res: Response,
  user:
    | (Pick<User, 'subscribed' | 'appears_on'> & Partial<Pick<User, 'name' | 'image' | 'artists'>>)
    | null,
  secure: boolean
) {
  const profile = user && {
    name: user.name,
    image: user.image,
    subscribed: user.subscribed,
    artists: user.artists,
    includeFeaturing: user.appears_on,
  }
  const value = profile ? Buffer.from(JSON.stringify(profile)).toString('base64') : ''
  res.cookie('user', value, {
    httpOnly: true,
    // Send the profile on the first page request after Spotify's redirect.
    sameSite: 'lax',
    secure,
  })
}

function readProfile(cookie: unknown) {
  if (!cookie || typeof cookie !== 'string') return null

  try {
    const profile = JSON.parse(Buffer.from(cookie, 'base64').toString('utf8')) as Record<
      string,
      unknown
    > | null
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null

    const image = typeof profile.image === 'string' ? URL.parse(profile.image) : null
    return {
      name: typeof profile.name === 'string' ? profile.name : '',
      image: image?.protocol === 'https:' || image?.protocol === 'http:' ? image.href : null,
      artists:
        typeof profile.artists === 'number' &&
        Number.isSafeInteger(profile.artists) &&
        profile.artists >= 0
          ? profile.artists
          : null,
      subscribed: profile.subscribed === true,
      includeFeaturing: profile.includeFeaturing === true,
    }
  } catch {
    return null
  }
}

function requireSameOrigin(redirectUri: string): RequestHandler {
  const origin = new URL(redirectUri).origin
  return (req, res, next) => {
    if (req.get('Origin') !== origin) return res.sendStatus(403)
    next()
  }
}

function mountPages(
  app: Express,
  redirectUri: string,
  cancelAuthorization?: (state: string) => void
) {
  const sameOrigin = requireSameOrigin(redirectUri)
  const homeUrl = new URL('/', redirectUri).href
  app.set('views', path.join(import.meta.dirname, 'views'))
  app.set('view engine', 'ejs')

  app.get('/privacy', (_req, res) => {
    res.render('legal', { page: 'privacy', title: 'Privacy policy', homeUrl })
  })

  app.get('/terms', (_req, res) => {
    res.render('legal', { page: 'terms', title: 'Terms of use', homeUrl })
  })

  app.get('/', (req, res) => {
    res.render('index', {
      homeUrl,
      profile: readProfile(req.cookies.user),
      phase: playlistPhase(req.signedCookies?.playlistAccount),
    })
  })

  app.get('/playlist-status', (req, res) => {
    res.json({ phase: playlistPhase(req.signedCookies?.playlistAccount) })
  })

  app.post('/cancel', sameOrigin, (req, res) => {
    const job = activeJobs.get(req.signedCookies?.playlistAccount)
    if (job?.phase === 'searching') {
      job.phase = 'cancelling'
      job.controller.abort()
    }
    res.redirect(303, '/')
  })

  app.post('/logout', sameOrigin, (req, res) => {
    const state = req.signedCookies[stateKey]
    if (typeof state === 'string') cancelAuthorization?.(state)
    res.clearCookie('user')
    res.clearCookie('playlistAccount')
    res.clearCookie(stateKey)
    res.clearCookie(actionKey)
    res.redirect(303, '/')
  })

  app.get('/playlist-cover.jpg', (_req, res) => {
    res.sendFile('large.jpg', { root: path.join(import.meta.dirname, '../.github'), maxAge: '7d' })
  })
  app.use(
    express.static(path.join(import.meta.dirname, 'public'), {
      setHeaders(res, file) {
        if (['.svg', '.png', '.jpg', '.woff2'].includes(path.extname(file))) {
          res.setHeader('Cache-Control', 'public, max-age=604800')
        }
      },
    })
  )
}

export { mountPages, requireSameOrigin, setProfileCookie }
