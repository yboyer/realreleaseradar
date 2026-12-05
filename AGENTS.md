# Real Release Radar

Node.js/Express application that updates Spotify playlists and renders the web
interface. Read [README.md](README.md) for setup and local development.

## Repository layout

- `apps/backend/index.js`: Spotify crawler and production Friday schedule.
- `apps/backend/auth.js`, `apps/backend/api.js`, `apps/backend/tools.js`: Express routes, Spotify authentication and API helpers.
- `apps/backend/config.js`: environment variables and defaults.
- `apps/backend/users/`: NeDB access; `apps/backend/users/dbs/` contains persistent user data and tokens.
- `apps/backend/pages.js`, `apps/backend/views/`, `apps/backend/public/`: page routes, EJS templates and public assets.
- `Dockerfile`, `.github/workflows/`: container build and automation.

## Project commands

The backend is a pnpm workspace declared in `pnpm-workspace.yaml`.
Use the pnpm version in `package.json` and the Node.js version in `.node-version`.
Run `pnpm install --frozen-lockfile` at the root.

From the repository root:

- `pnpm start`: start the development backend using `apps/backend/.env`.
- `pnpm lint`: apply Biome formatting and safe fixes, then check rules.
- `pnpm test`: check the page routes with sample profiles.

Validate changes with `pnpm lint` and `pnpm test`.
Do not start the backend to validate tooling: it can access Spotify and user data.

Keep `apps/backend/.env` and `apps/backend/users/dbs/` out of commits; they contain secrets and user data.
