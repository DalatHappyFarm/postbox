# Self-hosting

How to run your own Postbox: set it up, configure it, deploy it from CI, develop on it and keep it up to date.

[Back to the README](../README.md) · [All docs](README.md)

## What you need

- Node 22.18 or newer and pnpm.
- A Cloudflare account (Pages Functions and R2).
- A database: Cloudflare D1, or Postgres (a free Neon project works). See [Choose a database](#choose-a-database).

Postbox runs on Cloudflare Pages Functions, a D1 or Postgres database and Cloudflare R2, and fits in the free tiers for a small team.

## Choose a database

Postbox works the same on both databases.
The API, the dashboard, the CLI and the tests do not change.

| | Cloudflare D1 | Postgres (Neon or any other) |
|---|---|---|
| Accounts | Only Cloudflare | Cloudflare and a Postgres provider |
| Connection | A binding in `wrangler.toml`, no secret | The secret `DATABASE_URL` |
| Schema | `db/d1/`, applied by `wrangler d1 migrations apply` | `db/migrations/`, applied by `pnpm db:migrate` |
| Good for | The simplest setup | Teams that already run Postgres, or want its tools |

Postbox uses D1 when the binding `DB` exists, and Postgres otherwise.
To change the database of a running Postbox, you must move the data yourself: there is no migration tool between the two.

## Setup

The defaults in `wrangler.toml` are the Pages project `postbox`, the R2 bucket `postbox-shots` and the staging bucket `postbox-shots-staging`.
To use other names, edit `name` and both `bucket_name` lines in `wrangler.toml` before you deploy, and use the same names in the commands below.

```sh
git clone https://github.com/DalatHappyFarm/postbox.git
cd postbox
pnpm install

# 1. Pages project and R2 buckets (the second bucket is for staging and preview deployments)
npx wrangler pages project create postbox --production-branch main
npx wrangler r2 bucket create postbox-shots
npx wrangler r2 bucket create postbox-shots-staging

# 2. Admin token (generate it with: openssl rand -hex 32)
npx wrangler pages secret put ADMIN_TOKEN --project-name postbox

# 2b. Optional key for the secrets in mailbox settings (generate it with: openssl rand -base64 32)
npx wrangler pages secret put SETTINGS_KEY --project-name postbox

# 3. Optional safety net: R2 deletes every object after 90 days. Postbox already deletes images after 90 days (see "Image retention").
# Run it for the staging bucket too.
npx wrangler r2 bucket lifecycle add postbox-shots expire-images --expire-days 90
```

Then set up one database: D1 or Postgres.

**D1.** Create the database. The command prints its `database_id`.

```sh
npx wrangler d1 create postbox
```

Add the binding to `wrangler.toml`, then apply the schema and deploy:

```toml
[[d1_databases]]
binding = "DB"
database_name = "postbox"
database_id = "<database_id>"
migrations_dir = "db/d1"
```

```sh
npx wrangler d1 migrations apply postbox --remote
scripts/deploy.sh main
```

Preview and staging deployments use the top-level binding too, so they write to the same database.
To keep them apart, create a second database (`postbox-staging`) and add it under `[[env.preview.d1_databases]]` with the same keys.

**Postgres.** Set the connection string as a secret, apply the schema and deploy:

```sh
npx wrangler pages secret put DATABASE_URL --project-name postbox
DATABASE_URL='postgres://...' pnpm db:migrate   # in the environment, never committed
scripts/deploy.sh main
```

Open the printed `*.pages.dev` address and sign in with the admin token.

Then connect the CLI and create a mailbox (a project):

```sh
npm install -g @dalathappyfarm/postbox-cli
postbox login https://<your-project>.pages.dev <ADMIN_TOKEN>
postbox project add my-app "My App"   # prints the public key (pbk_...) for the app
postbox project snippet my-app        # prints the <script> tag for a website
```

Give the public key to your app, see the [React Native kit](../packages/react-native/README.md).
Or put the tag on your site, see the [web widget](web-widget.md).
Before the widget goes on a public site, list the site with `postbox project origins`, see [Security and privacy](security-and-privacy.md).

`scripts/deploy.sh <branch>` deploys one environment and checks that it answers and reaches its database.
`main` is production, `staging` is the staging deployment, and any other branch name is a preview.
Preview and staging deployments use the staging bucket and their own secrets.
Run that environment's migrations first.

## Configuration

| Name | Where | Meaning |
|---|---|---|
| `DB` | D1 binding in `wrangler.toml` | The D1 database. When it exists, Postbox uses it and ignores `DATABASE_URL` |
| `DATABASE_URL` | Pages secret | Postgres connection string, when you use Postgres |
| `ADMIN_TOKEN` | Pages secret | Bearer token for the dashboard and the CLI |
| `AGENT_TOKEN` | Pages secret, optional | Bearer token for a coding agent. It can only read, claim and report on letters, see [Agent token](#agent-token). It must differ from `ADMIN_TOKEN` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Pages secrets, optional | The default Telegram bot: it messages you when testers send letters to a mailbox that has no channels, see [Telegram](telegram.md) and [Notifications](notifications.md) |
| `SETTINGS_KEY` | Pages secret, optional | Seals the secrets in the mailbox settings (channel tokens, webhook URLs), see [Settings](settings.md#secrets). Make it with `openssl rand -base64 32`. Without it, a mailbox cannot store a new secret. Keep a copy: after a new key, the old secrets do not open |
| `SHOTS` | R2 binding in `wrangler.toml` | Bucket for screenshots and photos |
| `MAX_ATTACHMENTS` and the other limits | `[vars]` in `wrangler.toml` | See Limits below |

Without `DB` and without `DATABASE_URL`, every API route except `GET /api/limits` answers `500 {"error":"misconfigured"}`.

## Agent token

A coding agent that works the queue needs a token.
Do not give it the `ADMIN_TOKEN`.
With that token, the agent can set letters Ready, delete them and change allowed origins.
Make a second token for the agent, and set it as a Pages secret:

```sh
openssl rand -hex 32    # prints the token
npx wrangler pages secret put AGENT_TOKEN --project-name postbox
scripts/deploy.sh main  # a new deployment reads the new secret
```

The agent runs `postbox login https://<your-project>.pages.dev <AGENT_TOKEN>`.
The agent token can list and read letters and images, and claim a Ready letter.
On a letter that is In progress, it can set the agent's note and the status.
It cannot do anything else, see [Agent guide](agent-guide.md#the-agent-token).

If `AGENT_TOKEN` has the same value as `ADMIN_TOKEN`, every route except `GET /api/limits` and `POST /api/submit` answers `500 misconfigured`.
This stops an agent token that has all the rights of the admin token.
To rotate the token, put a new value and deploy again.

## Limits

Every limit is a plain Pages variable in the `[vars]` block of `wrangler.toml` (and again under `[env.preview.vars]`).
Values must be positive integers.
A missing or invalid value falls back to the default.
To change one, edit `wrangler.toml` and redeploy.
Clients follow a change through `GET /api/limits`.
The server enforces every limit itself.
`GET /api/limits` shows the size limits only, not the rate limits and not `MAX_NEW_LETTERS`.

| Variable | Default | Meaning |
|---|---|---|
| `MAX_ATTACHMENTS` | 4 | Images per feedback, screenshot included |
| `MAX_IMAGE_BYTES` | 5242880 | One image after client compression |
| `MAX_TOTAL_BYTES` | 15728640 | All images of one submit together |
| `MAX_THUMB_BYTES` | 65536 | The list thumbnail. The web widget drops a thumb above it. The React Native kit does not check it yet, so keep the default while apps use the kit |
| `MAX_TEXT` | 4000 | Note and text length (at most 10000, the database ceiling) |
| `RATE_PER_DEVICE_HOUR` | 20 | Submits per device and IP per hour |
| `RATE_PER_IP_HOUR` | 100 | Submits per IP per hour, whatever device id is sent |
| `RATE_PER_PROJECT_HOUR` | 200 | Submits per project per hour |
| `MAX_NEW_LETTERS` | 1000 | Unread letters (status new) per project. A submit over it answers 429 `mailbox full` |

## Deploy from CI

The Deploy workflow (`.github/workflows/deploy.yml`) deploys on every push to `main` that changes the dashboard, the API, the widget or the migrations.
It runs the checks, migrates and deploys staging, checks that staging answers, and then does the same for production.
Without the variable `CLOUDFLARE_ACCOUNT_ID` (a fork, say) the job is skipped.

Create the environment `production` in the repository settings (Settings > Environments), and allow only the branch `main` to deploy to it.
Put the secrets in that environment, not in the repository secrets.
A workflow run from another branch then gets no secrets, so a person with write access cannot deploy a branch to production.
Set the variables in the repository settings.

| Name | Kind | Meaning |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | variable | Your Cloudflare account id |
| `CLOUDFLARE_API_TOKEN` | environment secret | A token with Account > Cloudflare Pages > Edit |
| `DATABASE_URL_STAGING` | environment secret | Connection string of the staging database |
| `DATABASE_URL_PRODUCTION` | environment secret | Connection string of the production database |
| `D1_DATABASE` | variable, D1 only | Name of the production D1 database. Use it instead of `DATABASE_URL_PRODUCTION` |
| `D1_DATABASE_STAGING` | variable, D1 only | Name of the staging D1 database (under `env.preview`). Use it instead of `DATABASE_URL_STAGING` |
| `PAGES_PROJECT` | variable, optional | Replaces `name` in `wrangler.toml` for the deploy |
| `R2_BUCKET` | variable, optional | Replaces the production `bucket_name` in `wrangler.toml` for the deploy |
| `R2_BUCKET_STAGING` | variable, optional | Replaces the staging `bucket_name` in `wrangler.toml` for the deploy |

The three optional variables let a fork keep the original `wrangler.toml` and still deploy to its own names.
`scripts/deploy.sh` reads them from the environment, so you can also set them in your shell for a manual deploy.
The script puts the names in `wrangler.toml` for that one deploy and restores the file when it ends.

## Local development

```sh
pnpm install
pnpm test
pnpm typecheck
```

The tests run twice, once on in-process PGlite (Postgres) and once on Node's built-in SQLite (D1), with a `Map` for R2.
They need no database.

For a local server, create `.dev.vars` (git-ignored) with:

```
DATABASE_URL=postgres://...      # a development database or Neon branch
ADMIN_TOKEN=any-long-random-string
```

Then run `pnpm db:migrate` with `DATABASE_URL` in the environment, and `pnpm dev` (`wrangler pages dev`).

With D1, leave `DATABASE_URL` out, apply the schema to the local database with `npx wrangler d1 migrations apply postbox --local`, and run `pnpm dev`.
The R2 binding `SHOTS` is simulated locally by wrangler.

To run the CLI from a clone instead of the npm package:

```sh
pnpm build:cli
node packages/cli/dist/bin.js login https://<your-project>.pages.dev <ADMIN_TOKEN>
# optional: put `postbox` on the PATH
cd packages/cli && pnpm link --global
```

## Image retention

Postbox keeps the promise to testers that it deletes images after 90 days.
Every submit runs a clean-up, after the checks and before it stores the letter:

- It deletes the images of letters that came in more than 90 days ago from R2, whatever the status of the letter.
  The letter stays, and a brief lists the image as `gone`.
  Postbox records the delete in the column `images_purged_at`, so it does the work once.
- It deletes closed letters (Done, Won't fix or Duplicate), with their images, 180 days after the last change.
- It works on at most 200 letters of each kind per submit, so a submit never does a large job.
  A mailbox with old data and no new letters keeps that data until the next submit.
- The R2 delete runs after the response.
  If it fails, Postbox tries again on the next submit.

The clean-up needs the migration `0015_images_purged.sql` (Postgres) or `0003_images_purged.sql` (D1).
It cleans up old letters over the next submits, 200 at a time.

As an extra safety net, you can add a lifecycle rule to the bucket.
It also deletes images that Postbox lost track of, for example after a failed delete of a closed letter.
See the optional command in [Setup](#setup).
Mention this retention in your privacy policy, see [Security and privacy](security-and-privacy.md).

## Updating

1. Pull the new code: `git pull`, then `pnpm install`.
2. Run the migrations of each environment.
   - Postgres: `pnpm db:migrate` with that environment's `DATABASE_URL`. The files are in `db/migrations/`.
   - D1: `npx wrangler d1 migrations apply <database> --remote` (add `--env preview` for staging). The files are in `db/d1/`.

   Each file is applied once, in order.
3. Deploy: `scripts/deploy.sh main` (or push to `main` if the Deploy workflow is set up).
4. Update the CLI: `npm install -g @dalathappyfarm/postbox-cli@latest`.

The web widget and the dashboard come from your own Postbox, so a deploy updates them on every site.
The React Native kit is an npm package: update it in your app.
