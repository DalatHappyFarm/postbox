# CLI

How to install and configure the `postbox` command line tool, and every command it has.

[Back to the README](../README.md) · [All docs](README.md) · [Agent guide](agent-guide.md)

`@dalathappyfarm/postbox-cli` is the command line client for a self-hosted Postbox.
You work the queue of decided letters, read a brief with its photos, add a letter, and set a status.
You can also keep the settings of a mailbox as code.

<!-- diagram source: diagrams/cli.json -->
![postbox CLI: you mark letters Ready in the dashboard; the CLI claims and closes them on your Postbox server. postbox claim moves a letter from Ready to In progress, postbox done moves it to Done.](diagrams/cli.svg)

## Install

```sh
npm install -g @dalathappyfarm/postbox-cli
postbox login https://<your-project>.pages.dev <ADMIN_TOKEN>
```

You work as the owner with the `ADMIN_TOKEN`.
A coding agent logs in with the `AGENT_TOKEN` instead, see [Agent guide](agent-guide.md#the-agent-token).

From a clone of the repository instead:

```sh
pnpm build:cli
node packages/cli/dist/bin.js login https://<your-project>.pages.dev <ADMIN_TOKEN>
# optional: put `postbox` on the PATH
cd packages/cli && pnpm link --global
```

## Configuration

Config comes from `POSTBOX_URL` and `POSTBOX_TOKEN`, or from `~/.config/postbox/config.json` (written by `postbox login` with mode 600).
Set `POSTBOX_URL` and `POSTBOX_TOKEN` together.
The token saved by `postbox login` goes only to the URL saved with it, so `POSTBOX_URL` alone fails with exit code 1 and sends nothing.
`POSTBOX_TOKEN` alone is sent to the URL saved by `postbox login`.
A config from the old `~/.config/fh/config.json` is copied once and the old file is kept.

## Commands

```sh
postbox --help                        # the usage; also -h, exit code 0
postbox project add my-app "My App"   # prints the public key (pbk_...) for the app
postbox project snippet my-site       # the <script> tag that puts the web widget on a site
postbox project origins my-site https://shop.com "https://*.shop.com" "http://localhost:*"   # only these websites may send with the key; no origins prints the list, --any clears it
postbox settings get my-site [--json]   # the settings of a mailbox as path = value lines (--json: the document); a secret shows (set) or (not set), never its value (admin token only)
postbox settings set my-site privacy.imageRetentionDays 30   # change one setting; the value is JSON when it parses, else text (admin token only)
postbox settings export my-site [settings.json]   # the settings document as JSON, on stdout or in a file (admin token only)
postbox settings import my-site settings.json     # replace all settings with the file (admin token only)
postbox telegram connect              # decide letters from Telegram: replies and buttons reach this Postbox
postbox queue [--project slug] [--json]     # letters in Ready, highest priority then oldest
postbox claim 42 [--json]             # Ready -> In progress in one step on the server, then prints the brief; refused (exit 3) if the letter is not Ready (or another agent took it)
postbox brief 42 43 [--json]          # markdown brief per letter: decision (with the line on whether the owner confirmed the facts in the letter), agent's note, duplicates folded in, every photo downloaded to the temp dir (an image deleted after the mailbox's image retention is listed as gone)
postbox show 42 [--json]              # one brief; --json is the raw letter
postbox list [--project slug] [--status new,ready] [--kind k] [--priority 0-3|none] [--label l] [--screen s] [--source app|web] [--q text] [--sort new|old|priority] [--json]
postbox add --project my-app --text "..." [--kind bug] [--screen Home] [--photo a.png --photo b.jpg]   # add a letter from the terminal
postbox device list [--json]         # the phones signed in by QR code (admin token only)
postbox device revoke 3               # sign phone 3 out; its token stops working (admin token only)
postbox status 42 doing               # new | ready | doing | done | wont_fix
postbox note 42 "reproduced on iOS 19"           # the agent's note; the owner's decision is kept
postbox done 42 --note "fixed in build 78"       # Done, and the note says what changed and how it was checked
```

`--json` shapes are documented in the [Agent guide](agent-guide.md#json-shapes-stable).
A command ends with exit code 0, or: 1 for a failure, 2 for a usage error, 3 for a claim that is refused (the letter is not Ready, or another agent was first), so an agent skips that letter instead of treating it as an error.
The error is one line on stderr; with `--json` it is also `{"error": "...", "code": N}` on stdout, and without `--json` stdout stays empty.
With the agent token, a command that the agent may not run prints `403 forbidden for the agent token: this command needs the admin token`.
`postbox add` checks on the client that every photo is a JPEG or PNG within the server limits before it uploads.

## Settings commands

The four `settings` commands read and write the [mailbox settings](settings.md) through `GET` and `PUT /api/projects/:slug/settings`.
They need the admin token.
With the agent token each one prints `403 forbidden for the agent token: this command needs the admin token` and ends with exit code 1.

- `settings get <slug>` prints one `path = value` line for each setting, for example `privacy.imageRetentionDays = 90`.
  A secret prints `(set)` or `(not set)`. A secret value never leaves the server.
  With `--json` it prints the document.
- `settings set <slug> <path> <value>` changes one setting and prints the new value from the server.
  The CLI reads the document, changes the one value and sends the whole document back, so the secrets stay.
- `settings export <slug> [file]` prints the document as JSON, or writes it to the file.
  The export holds no secret value: a secret shows as `{ "set": true }`.
- `settings import <slug> <file>` replaces the settings with the file.
  A secret field in the file may be a plain text: Postbox seals it and stores it. `{ "set": true }` keeps the value that the mailbox has now, and `null` clears it.

A path reads like the keys of the JSON: `form.fields[0].mode`, `access.rateLimits.perDeviceHour`, `notify.channels[0].enabled`.
A key with a dot goes in brackets and quotes: `widget.strings["panel.title"]`.
A path can end with the next free index of a list: `notify.channels[1]` adds a second channel when the list has one.
The value is JSON when it parses (`30`, `true`, `null`, `["a","b"]`, `{"id":"ops",...}`), else text.
To set a text that looks like JSON, quote it: `'"123"'`.

A server error shows as `400 path: reason`, for example `400 privacy.imageRetentionDays: must be a whole number from 1 to 365`, and nothing is stored.
A value on the command line stays in the shell history.
Set a secret from a file with `settings import`, or in the dashboard.

