# Self-hosting

How to run your own Postbox: choose a host, set it up, configure it, deploy it from CI, develop on it and update it.

[Back to the README](../README.md) · [All docs](README.md)

## What you need

- Node 22.18 or newer and pnpm.
- A host: Cloudflare Pages, Vercel, or a machine that runs Node or Docker. See [Choose a host](#choose-a-host).
- A database: Cloudflare D1, a SQLite file, or Postgres (a free Neon project works). See [Choose a database](#choose-a-database).
- A place for images: a Cloudflare R2 bucket, any S3-compatible bucket, or a Cloudinary account. See [Choose image storage](#choose-image-storage).

The default setup uses Cloudflare Pages Functions, a D1 or Postgres database and Cloudflare R2.
It fits in the free tiers for a small team.
The rest of this page uses that setup, unless a section says otherwise.

## Choose a host

Postbox runs on three hosts.
The API code is the same on all of them.
Only the entry file, the database and the image storage change.

| | Cloudflare Pages | Vercel | Node or Docker |
|---|---|---|---|
| Entry | `functions/api/[[path]].ts` | `api/index.ts` and `vercel.json` | `server/node.ts` |
| Database | D1 or Postgres | Postgres (Neon) | A SQLite file, or Postgres (Neon) |
| Image storage | R2 binding, or S3-compatible | S3-compatible (AWS S3) | S3-compatible (MinIO, AWS S3, R2 and others) |
| Client address | Header `cf-connecting-ip` | Header `x-real-ip` | The socket address |
| Good for | The simplest setup, free tiers | Teams that already use Vercel | A VPS, a home server or a container host |

**Cloudflare Pages** is the setup in [Setup](#setup) below.

**Vercel** serves the dashboard from `public/` and the API from one function.
Follow [Postbox on Vercel](hosting-vercel.md).

**Node or Docker** runs the API and the dashboard in one process.
There is no build step.

```sh
git clone https://github.com/DalatHappyFarm/postbox.git
cd postbox
npm install --omit=dev                 # the one runtime dependency
export ADMIN_TOKEN=$(openssl rand -hex 32)
export SQLITE_PATH=./data/postbox.db   # or DATABASE_URL for a Neon database
node server/node.ts
```

Node 22.18 or newer runs the `.ts` files as they are.
Node 22 prints an experimental warning for `node:sqlite`.
Add `--disable-warning=ExperimentalWarning` to hide it.
The server prints the address it listens on.
At start, it applies the migrations of `db/d1/` to the SQLite file, once each.

| Name | Default | Meaning |
|---|---|---|
| `PORT` | 8787 | The port to listen on |
| `HOST` | `0.0.0.0` | The address to listen on |
| `PUBLIC_URL` | The `Host` header | The address of your Postbox, for example `https://postbox.example.com`. Set it behind a proxy, so links do not depend on a header from the caller |
| `SQLITE_PATH` | none | The SQLite file. Postbox creates the folder and the file. It wins over `DATABASE_URL` |
| `DATABASE_URL` | none | A Neon connection string. Postbox reaches Postgres through the Neon serverless driver |

The server serves `public/` with the headers of `public/_headers`.
It answers `/api/*` with the same code as the other hosts.
It rejects a request body larger than the limits allow.
It stops cleanly on `SIGTERM`, so `docker stop` is safe.

The `Dockerfile` in the repository builds a small image of this server.
The image keeps no data inside, so mount a volume for the SQLite file.

```sh
docker build -t postbox .
docker run -p 8787:8787 -v postbox-data:/data \
  -e SQLITE_PATH=/data/postbox.db -e ADMIN_TOKEN=<ADMIN_TOKEN> \
  -e PUBLIC_URL=https://postbox.example.com \
  -e STORAGE=s3 -e S3_ENDPOINT=https://s3.example.com -e S3_BUCKET=postbox-shots \
  -e S3_ACCESS_KEY_ID=<key> -e S3_SECRET_ACCESS_KEY=<secret> \
  postbox
```

The compose file below runs Postbox and a MinIO server for images.
It is an example: change every password before you use it.

```yaml
services:
  postbox:
    build: .
    ports: ["8787:8787"]
    volumes: ["postbox-data:/data"]
    environment:
      ADMIN_TOKEN: change-me-to-a-long-random-string
      SQLITE_PATH: /data/postbox.db
      PUBLIC_URL: http://localhost:8787
      STORAGE: s3
      S3_ENDPOINT: http://minio:9000
      S3_BUCKET: postbox-shots
      S3_ACCESS_KEY_ID: postbox
      S3_SECRET_ACCESS_KEY: change-me-too-use-a-long-secret
    depends_on:
      bucket:
        condition: service_completed_successfully
  minio:
    image: minio/minio
    command: server /export
    environment:
      MINIO_ROOT_USER: postbox
      MINIO_ROOT_PASSWORD: change-me-too-use-a-long-secret
    volumes: ["minio-data:/export"]
  bucket:
    image: minio/mc
    depends_on: [minio]
    entrypoint: >
      /bin/sh -c "until mc alias set local http://minio:9000 postbox change-me-too-use-a-long-secret; do sleep 1; done;
      mc mb --ignore-existing local/postbox-shots"
volumes:
  postbox-data:
  minio-data:
```

Postbox signs requests to `http://minio:9000` in path style, because `S3_ENDPOINT` is set.
The tests of this repository do not run this file with Docker, so check it on your machine first.

### Client address

Postbox counts submits per client address for the rate limits.
Each host has a default place for that address, see the table above.
Set `CLIENT_IP_HEADER` to read another header, for example behind your own reverse proxy on Node.

- Name only a header that your proxy writes, and that a caller cannot send.
  A caller can send any other header and so choose their own address.
- For `x-forwarded-for`, Postbox uses the right-most address, which the nearest proxy added.
- If the address is missing or invalid, Postbox counts the caller as `unknown`.
  All such callers share one limit.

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

On Node or Docker, a SQLite file (`SQLITE_PATH`) takes the place of D1.
It uses the same schema as D1 (`db/d1/`), and the server applies it at start.
Vercel has no disk that lasts, so use Postgres (Neon) there.

## Choose image storage

Postbox stores the screenshots and photos of a letter as files.
It writes, reads and deletes them through one small interface, so the storage is a setting.

| | Cloudflare R2 binding | S3-compatible | Cloudinary |
|---|---|---|---|
| Hosts | Cloudflare Pages only | Every host | Every host |
| Setting | `STORAGE=r2` and the binding `SHOTS` | `STORAGE=s3` and the `S3_*` names below | `STORAGE=cloudinary` and the `CLOUDINARY_*` names, see [Cloudinary](#cloudinary) |
| Credentials | None, the binding is the access | Access keys, or an IAM role through web identity | API key and API secret |
| Services | R2 | AWS S3, R2 (S3 API), MinIO, Backblaze B2 and other S3 services | Cloudinary |
| Images from the web widget | Through the function, in the submit | Straight to the bucket, see [Direct upload](#direct-upload-from-the-browser) | Through the function, in the submit |

`STORAGE` takes the value `r2`, `s3` or `cloudinary`.
If it is not set, Postbox uses R2 when the binding `SHOTS` exists, and S3 otherwise.
Any other value turns the storage off.
A submit that has images, and every route that reads an image, then answers `500 {"error":"misconfigured"}`.

| Name | Meaning |
|---|---|
| `S3_BUCKET` | The bucket name. Required for `s3` |
| `S3_REGION` | The region of the bucket. Default `us-east-1`. Set it for AWS S3 |
| `S3_ENDPOINT` | The address of an S3-compatible service, for example `https://<account-id>.r2.cloudflarestorage.com` or `http://minio:9000`. Leave it out for AWS S3 |
| `S3_PATH_STYLE` | `true` or `false`. See below |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Static access keys, for a service with no web identity |
| `S3_SESSION_TOKEN` | Optional. The session token that goes with temporary keys |
| `AWS_ROLE_ARN` | The IAM role that Postbox assumes with web identity. See [Postbox on Vercel](hosting-vercel.md) |

The bucket address has two forms.
Virtual-hosted style puts the bucket in the host name: `https://<bucket>.s3.<region>.amazonaws.com/<key>`.
Path style puts it in the path: `https://<endpoint>/<bucket>/<key>`.
With no `S3_ENDPOINT`, Postbox uses virtual-hosted style.
With an `S3_ENDPOINT`, it uses path style, which MinIO and most other services expect.
Set `S3_PATH_STYLE` to override this.
A bucket name with dots needs path style on AWS S3, because the host name would not match its certificate.

If `AWS_ROLE_ARN` is set, Postbox uses only web identity and ignores static keys.
It trades the OIDC token of the host for short-lived keys at AWS STS, and keeps them until 5 minutes before they expire.
Only Vercel gives Postbox an OIDC token, so `AWS_ROLE_ARN` works only there.
On another host, a call that needs the token fails with an error.
Without `AWS_ROLE_ARN`, you must set `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.

Keep the bucket private.
Postbox serves every image through the API, after it checks the token of the caller.
On AWS S3, switch Block Public Access on for the bucket.
Postbox needs three rights on the objects of the bucket only: `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject`.
The lifecycle rule in [Setup](#setup) is optional with any storage: use the lifecycle tool of your service for the same safety net, set to the largest `imageRetentionDays` of your mailboxes.

### Cloudinary

Set `STORAGE=cloudinary` and either `CLOUDINARY_URL` or the three names.
Postbox does not use Cloudinary unless `STORAGE` says so.
Find the values in the Cloudinary console, under Settings, API Keys.

| Name | Meaning |
|---|---|
| `CLOUDINARY_URL` | `cloudinary://<api_key>:<api_secret>@<cloud_name>` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | The same three values. Each one overrides that part of `CLOUDINARY_URL` |

Postbox uploads each image with the delivery type `authenticated`.
Cloudinary then serves it only to a signed URL, which stays on the server.
You see the assets in the Media Library, with the key of the letter as the public ID.
Use an API key that may upload, deliver and delete assets.

The web widget sends its images through the server, so the body limit of the host applies.
Deletes use the Cloudinary Admin API, which has an hourly rate limit.
Postbox asks Cloudinary to clear the CDN copy on each delete.

### Direct upload from the browser

With S3-compatible storage, `GET /api/limits` says `"upload": "direct"`, and the web widget sends its images straight to the bucket with a presigned `PUT` URL.
The images then do not count against the body limit of the host.
Postbox writes them first under the key prefix `uploads/`, and a submit moves them to the final key.
The bucket needs two settings, on any S3 service:

- A CORS rule that allows the method `PUT` and the header `content-type`, from the origin of each site that has the widget.
- A lifecycle rule that expires the prefix `uploads/` after 1 day. Postbox cannot see an object that nobody submits.

The settings are in [Postbox on Vercel](hosting-vercel.md#direct-upload-from-the-browser).
The React Native kit and the dashboard still send images through the function.

If you use S3 but cannot set the CORS rule on the bucket, set the instance variable `DIRECT_UPLOAD` to `off`.
Then `GET /api/limits` says `"upload": "multipart"`, `POST /api/uploads` answers 501, and the widget sends its images through the function as before.
On Vercel, the body limit of the function then applies to the widget too, see [Limits on Vercel](hosting-vercel.md#limits-on-vercel).

## Setup

This section sets up Cloudflare Pages with R2.
For Vercel, see [Postbox on Vercel](hosting-vercel.md).
For Node or Docker, see [Choose a host](#choose-a-host).
To store images in an S3 service from Cloudflare, see [Choose image storage](#choose-image-storage) and leave out the R2 steps.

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

# 3. Optional safety net: R2 deletes every object after 90 days. Postbox already deletes images after the days of each mailbox (see "Image retention").
# Use the largest imageRetentionDays of your mailboxes in place of 90 (at most 365), or skip this step.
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
| `DATABASE_URL` | Pages or Vercel secret | Postgres connection string, when you use Postgres |
| `ADMIN_TOKEN` | Pages secret | Bearer token for the dashboard and the CLI |
| `AGENT_TOKEN` | Pages secret, optional | Bearer token for a coding agent. It can only read, claim and report on letters, see [Agent token](#agent-token). It must differ from `ADMIN_TOKEN` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Pages secrets, optional | The default Telegram bot: it messages you when testers send letters to a mailbox that has no channels, see [Telegram](telegram.md) and [Notifications](notifications.md) |
| `SETTINGS_KEY` | Pages secret, optional | Seals the secrets in the mailbox settings (channel tokens, webhook URLs), see [Settings](settings.md#secrets). Make it with `openssl rand -base64 32`. Without it, a mailbox cannot store a new secret. Keep a copy: after a new key, the old secrets do not open |
| `SHOTS` | R2 binding in `wrangler.toml` | Bucket for screenshots and photos |
| `STORAGE`, `S3_*`, `AWS_ROLE_ARN` | Secrets or variables, optional | Image storage in an S3-compatible service, see [Choose image storage](#choose-image-storage) |
| `STORAGE`, `CLOUDINARY_URL` or `CLOUDINARY_*` | Secrets, optional | Image storage in Cloudinary, see [Cloudinary](#cloudinary) |
| `DIRECT_UPLOAD` | Variable, optional | `off` stops direct upload from the browser, see [Direct upload](#direct-upload-from-the-browser). Any other value, or none, leaves it on when the storage is S3 |
| `CLIENT_IP_HEADER` | Variable, optional | The header that holds the client address, see [Client address](#client-address) |
| `SQLITE_PATH`, `PORT`, `HOST`, `PUBLIC_URL` | Environment, Node only | See [Choose a host](#choose-a-host) |
| `MAX_ATTACHMENTS` and the other limits | `[vars]` in `wrangler.toml` | See Limits below |

Without `DB` and without `DATABASE_URL`, every API route except `GET /api/limits` answers `500 {"error":"misconfigured"}`.
Without image storage, a submit that has images and every route that reads an image answer the same error.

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

The tests run twice, once on in-process PGlite (Postgres) and once on Node's built-in SQLite (D1), with an in-memory image store.
They need no database.

For a local server, create `.dev.vars` (git-ignored) with:

```
DATABASE_URL=postgres://...      # a development database or Neon branch
ADMIN_TOKEN=any-long-random-string
```

Then run `pnpm db:migrate` with `DATABASE_URL` in the environment, and `pnpm dev` (`wrangler pages dev`).

With D1, leave `DATABASE_URL` out, apply the schema to the local database with `npx wrangler d1 migrations apply postbox --local`, and run `pnpm dev`.
The R2 binding `SHOTS` is simulated locally by wrangler.

To run the Node server for development, use `node server/node.ts` with `SQLITE_PATH` set, see [Choose a host](#choose-a-host).
Without `STORAGE` and `S3_*`, images do not work on that server.
Point it at a local MinIO, or at a bucket in a test account.

To run the CLI from a clone instead of the npm package:

```sh
pnpm build:cli
node packages/cli/dist/bin.js login https://<your-project>.pages.dev <ADMIN_TOKEN>
# optional: put `postbox` on the PATH
cd packages/cli && pnpm link --global
```

## Image retention

Postbox keeps the promise to testers that it deletes images after the days that the mailbox sets.
Each mailbox sets `privacy.imageRetentionDays` (default 90, from 1 to 365) and `privacy.closedLetterRetentionDays` (default 180, from 30 to 730), see [Settings](settings.md#privacy).
A mailbox with no valid value uses the defaults.
Every submit, to any mailbox, runs a clean-up, after the checks and before it stores the letter:

- It deletes the images of letters that came in more than `imageRetentionDays` ago from the image storage, whatever the status of the letter.
  The letter stays, and a brief lists the image as `gone`.
  Postbox records the delete in the column `images_purged_at`, so it does the work once.
- It deletes closed letters (Done, Won't fix or Duplicate), with their images, `closedLetterRetentionDays` after the last change.
- It reads the days of each letter's mailbox in the same SQL statement, so the clean-up costs no extra query.
- It works on at most 200 letters of each kind per submit, so a submit never does a large job.
  A mailbox with old data and no new letters keeps that data until the next submit.
- The image delete runs after the response (on a host that cannot run work after the response, before it).
  If it fails, Postbox tries again on the next submit.

The clean-up needs the migration `0015_images_purged.sql` (Postgres) or `0003_images_purged.sql` (D1).
It cleans up old letters over the next submits, 200 at a time.

As an extra safety net, you can add a lifecycle rule to the bucket, on R2 or on your S3 service.
It also deletes images that Postbox lost track of, for example after a failed delete of a closed letter.
Set its days to the largest `imageRetentionDays` of your mailboxes.
A shorter rule deletes the images of a mailbox that keeps them longer.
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
