const path = require('node:path')
const express = require('express')

function setProfileCookie(res, user, secure) {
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
    maxAge: 10_000,
    secure,
  })
}

function readProfile(cookie) {
  if (!cookie || typeof cookie !== 'string') return null

  try {
    const profile = JSON.parse(Buffer.from(cookie, 'base64').toString('utf8'))
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null

    const image = typeof profile.image === 'string' ? URL.parse(profile.image) : null
    return {
      name: typeof profile.name === 'string' ? profile.name : '',
      image: image?.protocol === 'https:' || image?.protocol === 'http:' ? image.href : null,
      artists:
        Number.isSafeInteger(profile.artists) && profile.artists >= 0 ? profile.artists : null,
      subscribed: profile.subscribed === true,
      includeFeaturing: profile.includeFeaturing === true,
    }
  } catch {
    return null
  }
}

function mountPages(app) {
  app.set('views', path.join(__dirname, 'views'))
  app.set('view engine', 'ejs')

  app.get('/', (req, res) => {
    res.render('index', { profile: readProfile(req.cookies.user) })
  })

  app.post('/logout', (_req, res) => {
    res.clearCookie('user')
    res.redirect(303, '/')
  })

  app.get('/playlist-cover.jpg', (_req, res) => {
    res.sendFile('large.jpg', { root: path.join(__dirname, '../../.github') })
  })
  app.use(express.static(path.join(__dirname, 'public')))
}

module.exports = { mountPages, setProfileCookie }
