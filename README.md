<p align="center">
  <img src=".github/readme-cover.svg" width="280" alt="Real Release Radar playlist cover" />
</p>

<h1 align="center">Real Release Radar</h1>

<p align="center">
  Every Friday, get new singles and full albums from the artists you follow in one Spotify playlist.
</p>

<p align="center">
  <a href="https://spotify.yboyer.dev">Create your playlist</a> ·
  <a href="#self-hosting">Host it yourself</a> ·
  <a href="#development">Develop locally</a>
</p>

## Get your first playlist

1. Open [Real Release Radar](https://spotify.yboyer.dev), read and accept the **Terms of use**, then select **Connect with Spotify**.
2. Select **Create now** to check for releases right away.
3. Select **Enable weekly updates** to refresh the same playlist every Friday.

Real Release Radar creates a **public playlist** in your Spotify account. Each update replaces the previous selection. If **Create now** finds no new tracks, your playlist stays as it is.

### Featured appearances

By default, a guest appearance on one track can bring an entire album or compilation into your playlist. To limit releases to those that credit a followed artist at the album level, enable weekly updates and turn off **Include featured appearances**. The change applies to the next check.

## Self-hosting

### Set up your Spotify app

1. Create a Web API app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard). In Development Mode the app owner needs an active Spotify Premium subscription.
2. In **Settings → Users Management**, add each listener by name and Spotify email address. New Development Mode apps support up to five authorized users. Spotify can return `403` after sign-in if the listener is missing from this list. [Spotify quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
3. Register the exact value of `REDIRECT_URI` in the app settings. Use `http://127.0.0.1:3000/callback` locally. For a deployed instance, use its public HTTPS address ending in `/callback`. [Spotify redirect URI requirements](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
4. Set `CLIENT_ID` and `CLIENT_SECRET` from the same app.

### Token encryption and upgrades

**Before first start**, run `openssl rand -hex 32` once. Set `TOKEN_ENCRYPTION_KEY` to the result. Store it in a secret manager separate from the data volume. Never reuse `ADMIN_KEY`. Every restart and restore requires the same key. Losing it makes stored Spotify tokens unrecoverable.

**Before upgrading**, stop all instances and other processes that write to the database. Securely back up the entire data directory, including `.sqlite-initialized` if present. Test the restore and allow extra disk space for SQLite to rebuild the database.

Run only one instance during and after the upgrade. The app automatically imports NeDB into a new database or upgrades SQLite v1 in place. It encrypts only Spotify tokens. Old NeDB files, including `~` files, backups and snapshots may still contain plaintext tokens. Review them before deletion.

**If cleanup fails**, keep SQLite in place, fix the error and restart with the same key. If the database is missing, restore a verified backup with its matching key. Never delete `.sqlite-initialized` to repeat the import. To roll back, restore the pre-upgrade backup first.

### Run with Docker

Export `CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URI` and `TOKEN_ENCRYPTION_KEY` in your shell. For local use, run the container from the directory containing `releaseradar_data`. Keep your existing mount when upgrading.

For a new installation, create `releaseradar_data` first. Its owner must match the container's `node` user (UID 1000 with standard Docker settings). Set directory permissions to `0700`. The image cannot enforce permissions on a host bind mount.

```shell
docker run --name releaseradar \
  -e TOKEN_ENCRYPTION_KEY \
  -e CLIENT_ID \
  -e CLIENT_SECRET \
  -e REDIRECT_URI \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -v "$PWD/releaseradar_data:/app/apps/backend/users/dbs" \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/yboyer/realreleaseradar
```

For a local instance, open [127.0.0.1:3000](http://127.0.0.1:3000) and follow the [playlist setup steps](#get-your-first-playlist) there. Keep the container running for Friday updates.

### Admin requests

Set a strong, private `ADMIN_KEY` on the server to enable admin requests. For Docker, pass `-e ADMIN_KEY` to the container after exporting the key. Without a key, admin requests are rejected.

Use an HTTP client with bearer authentication over HTTPS. Replace the example host and listener ID. Keep the key out of URLs and bookmarks.

```http
POST /admin/crawl/listener-id?nbDays=7 HTTP/1.1
Host: music.example.org
Authorization: Bearer <ADMIN_KEY>
```

Use `crawl` for a playlist update. Use `reset` only to clear the listener's saved artist list, publication history and pending update before starting a new search. Both actions accept an optional `nbDays` from 1 to 365 (default 14). A 302 redirect acknowledges the request before the update finishes. Old GET bookmarks no longer work.

### Spotify authorization and rate limits

After upgrading, each existing listener should open Real Release Radar and choose **Connect with Spotify** to grant `playlist-read-private`. This lets the app find the listener's existing playlist. It creates a public playlist when needed. [Spotify playlist migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide)

In production the app checks Spotify access daily at 03:00 server time for all accounts with a refresh token, including listeners without weekly updates. A playlist check also refreshes access. When Spotify explicitly reports a revoked refresh token, the app deletes the account and its related SQLite records. The Spotify playlist stays in place. Temporary errors and rate limits may delay detection.

Spotify also returns `invalid_grant` for expired tokens. If the response does not explicitly identify revocation, the app discards the tokens and keeps the account for reconnection. Choose **Connect with Spotify** again to resume. [Spotify refresh token expiration](https://developer.spotify.com/blog/2026-06-18-refresh-token-expiration)

Development Mode apps owned by the same developer share request quotas. When Spotify returns `429` with `QUOTA_EXCEEDED`, the current update stops. A later run can resume it. For ordinary rate limits the app waits for the interval in `Retry-After` before retrying. [Spotify quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)

## Development

### Project layout

- `src/`: Express server, Spotify crawler, configuration and local data.
- `src/views/`: EJS templates rendered by Express.
- `src/public/`: styles and icons served directly by Express.
- Root: package manifest, scripts, lockfile and Docker build.

### Run locally

Follow the [Spotify app setup](#set-up-your-spotify-app) with the local callback URL.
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

Fill in `CLIENT_ID` and `CLIENT_SECRET` in `.env` using your Spotify app credentials. Add `TOKEN_ENCRYPTION_KEY` as described in [Token encryption and upgrades](#token-encryption-and-upgrades).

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

### Run checks

Node.js runs the TypeScript source directly. Run these checks from the repository root.

| Command          | What it does                                                    |
| ---------------- | --------------------------------------------------------------- |
| `pnpm lint`      | Applies Biome formatting and safe fixes, then checks the rules. |
| `pnpm typecheck` | Checks types in the application and tests.                      |
| `pnpm test`      | Tests page rendering, playlist updates and SQLite migration.    |

Tests use sample profiles, simulated Spotify responses and temporary databases. They run without Spotify credentials.
