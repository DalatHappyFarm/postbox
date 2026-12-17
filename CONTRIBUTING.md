# Contributing

Thank you for helping.
This page takes you from your first idea to a merged pull request.

```mermaid
flowchart LR
  A[Issue] --> B[Branch] --> C[Pull request] --> D[CI: typecheck + tests] --> E[Review] --> F[Squash merge]
  F --> G[Release to npm / deploy]
```

## 1. Ways to help

- **Report a bug.** Open an issue with the [bug report template](https://github.com/DalatHappyFarm/postbox/issues/new/choose).
  Remove admin tokens, project keys, database URLs and testers' personal data first.
- **Suggest an idea.** Open an issue with the idea template.
  Describe the problem first, then what would help.
  The [roadmap](docs/README.md#roadmap) lists what we plan.
- **Improve the docs.** Fix a typo, a wrong command or a missing step. A small docs pull request needs no issue.
- **Write code.** Pick an issue, or start one (see the next step).

A security problem is not an issue.
Report it privately, see [SECURITY.md](SECURITY.md).

## 2. Before you code

Open an issue first for anything bigger than a small fix.
The issue is where we agree on the change before you spend time on it.
Say in a comment that you take it, so two people do not do the same work.
A small fix (a typo, a one-line bug) can go straight to a pull request.

## 3. Set up

You need Node 22.18 or newer and pnpm.

1. Fork the repository on GitHub, then clone your fork.
2. Run `pnpm install`.
3. Run `pnpm test`. The tests run on both databases, in-process PGlite (Postgres) and Node's built-in SQLite (D1), so they need no database.
4. Run `pnpm typecheck`.

Both commands must pass before you change anything.

To run a local server you also need a `.dev.vars` file, and a local D1 database or a Postgres database (a free Neon branch works).
The steps are in [docs/self-hosting.md](docs/self-hosting.md#local-development).

Never commit secrets: `.env*` and `.dev.vars` are git-ignored.

## 4. Repo map

- `functions/api/[[path]].ts` - the Cloudflare Pages Function entry, one line.
- `api/index.ts` and `vercel.json` - the Vercel entry, and the headers and routes of Vercel.
- `server/node.ts` - the Node entry: `node:http`, the dashboard files, `/api/*`, a SQLite file or Neon. `Dockerfile` runs it.
- `lib/api.ts` - all handlers and validation, and `route(request, env, platform)`. They take a `Store` and a `BlobStore`, so tests run in process with a `Map` for the images.
- `lib/blob.ts`, `lib/sigv4.ts` - the `BlobStore` interface for images: the R2 binding, and any S3-compatible service through a Web Crypto SigV4 signer. `lib/platform.ts` and `lib/ip.ts` - what each host gives `route()`, and the client address.
- `lib/d1-sqlite.ts` - D1 on `node:sqlite`, for the Node entry and the tests.
- `lib/store.ts` - the `Store` interface: every database operation. `lib/store-pg.ts` implements it for Postgres and `lib/store-d1.ts` for Cloudflare D1.
- `lib/limits.ts`, `lib/jpeg.ts` - limit parsing and the JPEG metadata stripper, both pure.
- `lib/uploads.ts` - direct upload: the checks of `POST /api/uploads`, the presigned URLs, and the claim of the staging objects by a submit.
- `db/migrations/` - Postgres migrations, applied in order by `pnpm db:migrate`.
- `db/d1/` - D1 migrations, applied in order by `wrangler d1 migrations apply`.
- `public/` - the dashboard (static, strict CSP).
- `public/widget.js`, `public/widget/` - the web widget: loader, panel (`app.js`), pure helpers (`lib.js`) and the vendored screenshot library (`snap.js`, MIT).
- `packages/cli/` - the `postbox` command line tool.
- `packages/react-native/` - the capture kit for React Native and Expo apps.
- `test/` - the server, dashboard and widget tests.
- `docs/` - the documentation, see [docs/README.md](docs/README.md).

The API and the database keep their technical names (feedback, project, status values) so existing clients do not break.

## 5. Make the change

1. Make a branch from `main`: `feat/short-name`, `fix/short-name` or `docs/short-name`.
2. Keep the pull request small and focused. One change per pull request.
3. Add a test for new behaviour.
4. Update the docs when you change one of these:
   - an API route: [docs/api.md](docs/api.md)
   - a limit: the Limits table in [docs/self-hosting.md](docs/self-hosting.md#limits) and `wrangler.toml`
   - a CLI command: [docs/cli.md](docs/cli.md), [packages/cli/README.md](packages/cli/README.md) and [docs/agent-guide.md](docs/agent-guide.md)
   - a React Native prop: [packages/react-native/README.md](packages/react-native/README.md)
   - a widget attribute or behaviour: [docs/web-widget.md](docs/web-widget.md)
5. Change the database on both backends. Postbox supports Postgres and D1, and a pull request that changes one only does not merge.
   - A new column or table: add a migration to `db/migrations/` and to `db/d1/`. Never edit a migration that is already on `main`.
   - A new query: add a method to `Store` in `lib/store.ts`, and implement it in `lib/store-pg.ts` and `lib/store-d1.ts`.
   - The test suite runs on both backends, so one test covers both.
6. Write commit messages in the Conventional Commits style: `type(scope): what changed`.
   - `feat(widget): mark several parts of the page`
   - `fix(dashboard): decision buttons sized by the decision box`
   - `docs: add the contributing guide`
   - Types in use: `feat`, `fix`, `docs`, `test`, `ci`, `chore`.
   - Scopes in use: `widget`, `dashboard`, `react-native`, `github`. Leave the scope out when the change is not in one area.

## 6. Open the pull request

1. Push your branch to your fork and open a pull request against `main`.
2. Fill in the checklist of the pull request template.
3. Wait for CI to pass. The CI workflow (`.github/workflows/ci.yml`) runs `pnpm typecheck` and `pnpm test` on every pull request, and a pull request does not merge with a failing check.
4. A maintainer reviews your pull request and may ask for changes.
5. A maintainer squash merges it, so the pull request title becomes the commit message. Write it in the Conventional Commits style too.

By contributing you agree that your work is released under the MIT license.

## 7. Releases and deploys (maintainers)

A maintainer does this step. You do not need to bump a version or deploy in your pull request unless the maintainer asks.

**npm packages.**
Bump `version` in `packages/cli/package.json` or `packages/react-native/package.json` and merge to `main`.
The Release workflow (`.github/workflows/release.yml`) runs the checks and publishes every package whose version is not on npm yet.
npm trusts that workflow through trusted publishing, so nobody logs in to npm and there is no token to renew.
The publish job runs in the environment `npm`, which accepts only `main`, and npm trusts only that environment.

**The web app.**
Merge to `main`.
When the dashboard, API, widget or migrations changed, the Deploy workflow (`.github/workflows/deploy.yml`) runs the checks.
It then migrates and deploys staging, checks that it answers, and does the same for production.
By hand, `scripts/deploy.sh <branch>` deploys and checks one environment: `main` is production, `staging` is staging, and any other name is a preview.
Run that environment's migrations first.
Details: [docs/self-hosting.md](docs/self-hosting.md#deploy-from-ci).

## 8. Be kind

Be kind and patient with everyone in issues and pull requests.
To report a security problem, see [SECURITY.md](SECURITY.md).
