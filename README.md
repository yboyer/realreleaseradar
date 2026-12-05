<p align="center">
  <img
    height="350"
    src="https://raw.githubusercontent.com/yboyer/realreleaseradar/master/.github/large.jpg"
  />
  <p align="center"><i>Real Release Radar</i> Spotify's playlist</p>
</p>

> Creates and updates, every friday, a Release Radar playlist on Spotify with **all** your new weekly tracks.

- [https://spotify.yboyer.dev](https://spotify.yboyer.dev)

## Usage

<p align="center">
  <img
    width="800"
    src=".github/playlist-settings-dark.png"
    alt="Playlist settings in dark mode with featured appearances enabled"
  />
</p>

### Setup

1. Go to [https://developer.spotify.com/my-applications/](https://developer.spotify.com/my-applications/)
2. Create an app
3. Get the client id and the client secret
4. Set your redirect url _([https://your.base.url/callback](https://your.base.url/callback) -> the `/callback` is important)_

```shell
docker run --name releaseradar \
  -e CLIENT_ID=$CLIENT_ID \
  -e CLIENT_SECRET=$CLIENT_SECRET \
  -e REDIRECT_URI=$REDIRECT_URI \
  -v $PWD/releaseradar_data/:/app/apps/backend/users/dbs \
  -p 3000:3000 \
  ghcr.io/yboyer/realreleaseradar
```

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
cp .env.template .env
```

Fill in `CLIENT_ID` and `CLIENT_SECRET` in `.env` using your Spotify app credentials.

Register the same redirect URI in your Spotify app settings. Environment variables
and defaults are defined in `src/config.js`. Keep `.env` and the persistent user data
in `src/users/dbs/` out of commits.

Start the application from the repository root.

```shell
pnpm start
```

Open `http://localhost:3000`. Express renders the pages on request. Reload the
page after editing a template or stylesheet. Automatic Friday updates run only
when `NODE_ENV=production`. `pnpm start` uses development mode.

Run `pnpm lint` to apply Biome formatting and safe fixes. Run `pnpm test` to
check the pages with sample profiles. These tests run without Spotify credentials.

## License

MIT © [Yoann Boyer](http://yoannboyer.com)
