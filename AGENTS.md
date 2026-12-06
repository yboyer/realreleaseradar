# Real Release Radar

Node.js/Express application that updates Spotify playlists and renders the web
interface. Read [README.md](README.md) for setup and local development.

## Repository layout

- `src/index.ts`: Spotify crawler and production Friday schedule.
- `src/auth.ts`, `src/api.ts`, `src/tools.ts`: Express routes, Spotify authentication and API helpers.
- `src/config.ts`: environment variables and defaults.
- `src/storage.ts` manages SQLite. The data volume in `src/users/dbs/` contains user data and tokens. See the README before upgrading a NeDB volume.
- `src/pages.ts`, `src/views/`, `src/public/`: page routes, EJS templates and public assets.
- `Dockerfile`, `.github/workflows/`: container build and automation.

## Project commands

The root `package.json` contains the application and development dependencies.
`pnpm-workspace.yaml` defines the installation policies.
Use the pnpm version in `package.json` and the Node.js version in `.node-version`.
Run `pnpm install --frozen-lockfile` at the root.

From the repository root:

- `pnpm start`: start the development backend using the root `.env`.
- `pnpm lint`: apply Biome formatting and safe fixes, then check rules.
- `pnpm test`: check the page routes, Spotify playlist updates and SQLite migration with test data.

Validate changes with `pnpm lint`, `pnpm typecheck` and `pnpm test`.
Do not start the backend to validate tooling: it can access Spotify and user data.

Keep `.env` and `src/users/dbs/` out of commits. They contain secrets and user data.
