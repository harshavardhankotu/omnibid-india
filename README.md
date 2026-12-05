# OmniBid India

TypeScript monorepo for a bidding marketplace. Workspace commands are defined in the root [package.json](./package.json); automated checks run in [production.yml](./.github/workflows/production.yml).

Use Node.js 22, matching CI. After installing dependencies:

```sh
npm run dev
npm run typecheck
npm test
npm run build
```

`npm run dev` starts the local client and API. `npm test` runs Vitest. `npm run build` produces client and server bundles.

Copy `.env.example` to `.env` and set only the credentials needed for the services you run. Never use production credentials for local tests. Do not run database seed or schema mutation scripts against production.

The source of truth for API contracts is `shared/core/openapi.yaml` and the generated schemas under `shared/`. Database schema and analytics view definitions live under `drizzle/`; application routes and behavior live under `server/src/` and `client/src/`.
