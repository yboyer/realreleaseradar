import type { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios'
import axios from 'axios'

import type { CatalogTrack } from './track-selection.ts'

export interface Page<T> {
  items: T[]
  next: string | null
}

export interface FollowedArtists {
  artists: Page<{ id: string; name: string }> & { total: number }
}

interface Album {
  artists?: { id: string }[]
  id: string
  release_date?: string
}

type SpotifyError = AxiosError<{ error?: { message?: string; reason?: string } }>
type RetryConfig = InternalAxiosRequestConfig & { retries?: number }

import { setTimeout } from 'node:timers/promises'

const MAX_RETRIES = 20
const DEFAULT_TIMEOUT = 3e3

export class ApiError extends Error {
  name = 'ApiError'
  readonly status?: number
  readonly code?: string
  readonly method?: string
  readonly url?: string

  constructor(error: SpotifyError) {
    super(error.response?.data?.error?.message || error.message)
    this.status = error.response?.status
    this.code = error.response?.data?.error?.reason ?? error.code
    this.method = error.config?.method
    this.url = error.config?.url
  }
}

export default class API {
  private readonly request: AxiosInstance

  constructor(token: string | null, signal?: AbortSignal) {
    this.request = axios.create({
      baseURL: 'https://api.spotify.com/v1/',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
    if (signal) {
      this.request.interceptors.request.use(config => {
        signal.throwIfAborted()
        return config
      })
    }
    this.request.interceptors.response.use(undefined, async (err: SpotifyError) => {
      const error = new ApiError(err)
      const config = err.config as RetryConfig | undefined
      const retries = config?.retries ?? 0
      // A server error after a POST can mean the playlist or batch was already created.
      const temporary =
        error.status === 429 ||
        (error.method !== 'post' &&
          error.status !== undefined &&
          [500, 502, 503, 504].includes(error.status))
      if (!temporary || error.code === 'QUOTA_EXCEEDED' || retries >= MAX_RETRIES) throw error

      const seconds = Number(err.response?.headers?.['retry-after'])
      const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_TIMEOUT
      console.log(
        `Spotify returned ${error.status}. Retrying in ${delay / 1000}s (${retries + 1}/${MAX_RETRIES}).`
      )
      await setTimeout(delay, undefined, { signal })
      const retryConfig = { ...config, retries: retries + 1 }
      return this.request.request(retryConfig)
    })
  }

  get get() {
    return this.request.get
  }

  private async getCatalogItems<T>(
    path: string,
    params: Record<string, string>,
    shouldStop?: (item: T) => boolean
  ) {
    const items: T[] = []
    let query = new URLSearchParams({ ...params, market: 'FR', offset: '0' })
    try {
      while (true) {
        const { data } = await this.get<Page<T>>(`${path}?${query}`)
        for (const item of data.items) {
          if (shouldStop?.(item)) return items
          items.push(item)
        }
        if (!data.next) return items
        query = new URL(data.next, this.request.defaults.baseURL).searchParams
      }
    } catch (error) {
      if ((error as ApiError).status === 404) return []
      throw error
    }
  }

  getArtistAlbums(artistId: string, includeFeaturing: boolean, fromDate: number) {
    return this.getCatalogItems<Album>(
      `artists/${artistId}/albums`,
      {
        include_groups: includeFeaturing
          ? 'single,album,compilation,appears_on'
          : 'single,album,compilation',
        limit: '10',
      },
      // Artist albums are ordered from newest to oldest across pages.
      album => Date.parse(album.release_date ?? '') < fromDate
    )
  }

  getAlbumTracks(albumId: string) {
    return this.getCatalogItems<CatalogTrack | null>(`albums/${albumId}/tracks`, { limit: '50' })
  }

  get post() {
    return this.request.post
  }
  get put() {
    return this.request.put
  }
  get delete() {
    return this.request.delete
  }
}
