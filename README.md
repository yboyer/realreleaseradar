<p align="center">
  <img
    height="350"
    src="https://raw.githubusercontent.com/yboyer/realreleaseradar/master/.github/large.jpg"
  />
  <p align="center"><i>Real Release Radar</i> Spotify's playlist</p>
</p>

> Creates and updates, every friday, a Release Radar playlist on Spotify with **all** your new weekly tracks.

An album credited to an artist you follow contributes all its tracks. With **Include featurings** enabled, a credit on even one track qualifies the whole album or compilation. Tracks already published are skipped.

- [https://spotify.yboyer.dev](https://spotify.yboyer.dev)

## Usage

### Setup

1. Create a Web API app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard). In Development Mode the app owner needs an active Spotify Premium subscription.
2. In **Settings → Users Management**, add each listener by name and Spotify email address. New Development Mode apps support up to five authorized users. Spotify can return `403` after sign-in if the listener is missing from this list. [Spotify quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
3. Register the exact value of `REDIRECT_URI` in the app settings. Use `http://127.0.0.1:3000/callback` locally. For a deployed instance, use its public HTTPS address ending in `/callback`. [Spotify redirect URI requirements](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
4. Set `CLIENT_ID` and `CLIENT_SECRET` from the same app.

```shell
docker run --name releaseradar \
  -e CLIENT_ID=$CLIENT_ID \
  -e CLIENT_SECRET=$CLIENT_SECRET \
  -e REDIRECT_URI=$REDIRECT_URI \
  -v $PWD/releaseradar_data/:/app/apps/backend/users/dbs \
  -p 3000:3000 \
  ghcr.io/yboyer/realreleaseradar
```

### Spotify authorization

After upgrading, each existing listener should open Real Release Radar and choose **Spotify Connect** to grant `playlist-read-private`. This lets the app find the listener's existing playlist. It creates a public playlist when needed. [Spotify playlist migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)

Spotify refresh tokens expire six months after authorization. If Spotify returns `invalid_grant`, scheduled updates pause for that listener. Choose **Spotify Connect** again to resume. The subscription, preferences, playlist ID, published tracks and any pending update are preserved. [Spotify refresh token expiration](https://developer.spotify.com/blog/2026-06-18-refresh-token-expiration)

Development Mode apps owned by the same developer share request quotas. When Spotify returns `429` with `QUOTA_EXCEEDED`, the current update stops. A later run can resume it. For ordinary rate limits the app waits for the interval in `Retry-After` before retrying. [Spotify quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)

### Upgrading from NeDB

Stop the old backend and back up the entire data volume. Start the new version with the same volume mounted at `/app/apps/backend/users/dbs`. On first startup it creates `release-radar.sqlite` and imports accounts, Spotify tokens, preferences, followed artists, publication history and pending playlists in one transaction. If the import fails, startup stops. Correct the reported source file or restore the backup, then restart.

The original NeDB files stay in place. After a successful import, the backend uses SQLite on subsequent starts. Back up the volume with the backend stopped. To roll back, restore the pre-upgrade backup before starting the old version. That backup represents the state at the time of the upgrade.

<p align="center">
  <img
    width="800"
    src="https://raw.githubusercontent.com/yboyer/realreleaseradar/master/.github/screen.png"
  />
</p>

## Development

- `src/`: Express server, Spotify crawler, configuration and local data.
- `src/views/`: EJS templates rendered by Express.
- `src/public/`: styles and icons served directly by Express.
- Root: package manifest, scripts, lockfile and Docker build.

Install the Node.js version from `.node-version` and pnpm from the `packageManager`
field in `package.json`. Install the dependencies from the repository root.

```shell
pnpm install --frozen-lockfile
```

If you are upgrading a local installation from the `apps/backend/` layout,
stop the application first. Move your existing `apps/backend/.env` to `.env`
and any `apps/backend/users/dbs/` directory to `src/users/dbs/` before restarting.
Docker installations can keep using the volume mount in the setup example above.

For a new local installation, copy the environment template.

```shell
cp .env.example .env
```

Fill in `CLIENT_ID` and `CLIENT_SECRET` in `.env` using your Spotify app credentials.

If an existing local setup uses `localhost`, update both `REDIRECT_URI` and the Spotify dashboard to `http://127.0.0.1:3000/callback`. Environment variables
and defaults are defined in `src/config.ts`. Keep `.env` and the persistent user data
in `src/users/dbs/` out of commits.

Start the application from the repository root.

```shell
pnpm start
```

Open `http://127.0.0.1:3000` so the sign-in cookie reaches the callback. Express renders the pages on request. Reload the
page after editing a template or stylesheet. Automatic Friday updates run only
when `NODE_ENV=production`. `pnpm start` uses development mode.

Node.js runs the TypeScript source directly. Run `pnpm typecheck` to check the application and test types.

Run `pnpm lint` to apply Biome formatting and safe fixes. Run `pnpm test` to
check the pages with sample profiles and test playlist updates with simulated Spotify responses and SQLite. Migration tests use temporary directories. These tests run without Spotify credentials.

## License

MIT © [Yoann Boyer](http://yoannboyer.com)
