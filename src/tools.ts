import type { AxiosError, AxiosResponse } from 'axios'
import axios from 'axios'

import { SPOTIFY_REQUEST_TIMEOUT_MS } from './api.ts'
import config from './config.ts'
import { activeJobs, clearSearchResult } from './playlist-job.ts'
import usersDb from './users/db.ts'

type TokenRequest =
  | { grant_type: 'authorization_code'; code: string; redirect_uri: string }
  | { grant_type: 'refresh_token'; refresh_token: string }

interface Tokens {
  access_token: string
  refresh_token?: string
}

async function requestTokens(
  parameters: Extract<TokenRequest, { grant_type: 'authorization_code' }>
): Promise<Required<Tokens>>
async function requestTokens(
  parameters: Extract<TokenRequest, { grant_type: 'refresh_token' }>,
  signal?: AbortSignal
): Promise<Tokens>
async function requestTokens(parameters: TokenRequest, signal?: AbortSignal): Promise<Tokens> {
  let response: AxiosResponse<Tokens>
  try {
    response = await axios.post<Tokens>('https://accounts.spotify.com/api/token', parameters, {
      signal,
      timeout: SPOTIFY_REQUEST_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${config.CLIENT_ID}:${config.CLIENT_SECRET}`).toString('base64')}`,
      },
    })
  } catch (cause) {
    const error = cause as AxiosError<{ error_description?: string; error?: string }>
    const data = error.response?.data
    throw Object.assign(new Error(data?.error_description || data?.error || error.message), {
      code: data?.error ?? error.code,
      status: error.response?.status,
    })
  }
  const { data } = response
  if (
    !data?.access_token ||
    (parameters.grant_type === 'authorization_code' && !data.refresh_token)
  ) {
    throw new Error('Spotify returned an incomplete token response.')
  }
  return data
}

// A playlist job starting during a background check must reuse its token exchange.
const checks = new Map<string, Promise<string | null>>()

async function checkAuthorizations() {
  for (const id of usersDb.authorizedIds()) {
    if (activeJobs.has(id) || checks.has(id)) continue
    try {
      const check = refresh(id)
      checks.set(id, check)
      await check
    } catch (cause) {
      const error = cause as { code?: string; status?: number }
      if (error.status === 429) break
      if (error.code !== 'invalid_grant')
        console.error('Spotify authorization check failed', error.status)
    } finally {
      checks.delete(id)
    }
  }
}

async function refresh(id: string, signal?: AbortSignal) {
  const check = checks.get(id)
  if (check) return check
  const refreshToken = usersDb.getUser(id)?.refresh_token
  if (refreshToken) {
    try {
      const tokens = await requestTokens(
        {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        },
        signal
      )
      if (
        usersDb.updateTokens(
          id,
          refreshToken,
          tokens.access_token,
          tokens.refresh_token ?? refreshToken
        )
      ) {
        return tokens.access_token
      }
    } catch (cause) {
      const error = cause as { status?: number; code?: string; message?: string }
      if (error.status !== 400 || error.code !== 'invalid_grant') throw error
      if (/^refresh token (?:has been |was |is )?revoked\.?$/i.test(error.message ?? '')) {
        if (usersDb.removeIfTokenMatches(id, refreshToken)) clearSearchResult(id)
      } else {
        usersDb.updateTokens(id, refreshToken, null, null)
      }
    }
    // A user can reconnect while Spotify is processing the refresh.
    const current = usersDb.getUser(id)
    if (current?.refresh_token) return current.access_token
  }
  throw Object.assign(
    new Error('Spotify authorization expired or was revoked. Sign in again using Spotify Connect.'),
    {
      code: 'invalid_grant',
    }
  )
}

export { checkAuthorizations, refresh, requestTokens }
