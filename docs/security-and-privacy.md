# Security and privacy

How Postbox protects your data and your testers' data, what it stores, and how long it keeps images.

[Back to the README](../README.md) · [All docs](README.md) · [Security policy](../SECURITY.md)

## Security model

- Testers send with a per-project public key (`pbk_` plus 48 hex characters).
  It is not a secret and only allows submitting.
  Submits are rate limited per device, IP and project.
  An IPv6 caller counts by its /64.
  A mailbox also stops taking letters when it holds `MAX_NEW_LETTERS` unread ones.
- Reading and changing feedback needs a token.
  There are three kinds, and the server checks each one in constant time:
  - `ADMIN_TOKEN` is the owner's token for the dashboard and the CLI.
  - A device token belongs to one phone and has the owner's rights.
    The server keeps only its SHA-256, so a stolen database does not give a working token.
    The owner revokes one phone in the dashboard or with `postbox device revoke`, and a phone that signs out revokes its own.
  - `AGENT_TOKEN` (optional) belongs to the coding agent.
    It can list and read letters, claim a Ready letter, and set the agent's note or the status of a letter that is In progress.
    It cannot move a new letter to Ready, set Won't fix or Duplicate, change the owner's decision, delete letters, change allowed origins or make pair codes.
    An agent that a tester's text misleads can then change less.
    The agent can still read every letter.
- The secrets in the mailbox settings (channel tokens, webhook URLs) are write-only.
  The API says whether a secret is set and never returns it.
  The database holds it sealed with AES-GCM and the instance key `SETTINGS_KEY`, see [Settings](settings.md#secrets).
- A notification channel sends the new letter to a service that you chose: Telegram, Slack or a webhook of your own.
  Every URL must be `https`, Postbox does not follow a redirect, and each request stops after 10 seconds.
  A webhook with a `secret` carries a signature that the receiver can check, see [Notifications](notifications.md#check-the-signature).
  A failure in the log has the channel id and the HTTP status, never a URL or a token.
- "Sign in on your phone" (the phone button in the dashboard header) shows a QR code with a one-time code, not a token.
  The code works once, for 5 minutes, and the server keeps only its hash.
  The phone trades it for a device token of its own and removes the code from the address bar.
  The admin token never reaches the phone.
- Postbox accepts images by magic bytes and by the size in their header (at most 40 million pixels).
  It strips JPEG metadata (EXIF, GPS) on the server and keeps PNG metadata.
- With S3-compatible storage, the web widget uploads images straight to the bucket (direct upload, see [Self-hosting](self-hosting.md#direct-upload-from-the-browser)).
  A presigned `PUT` URL works for 5 minutes, for one key, one content type and one exact length.
  The key is `uploads/` plus 128 random bits, so nobody can guess it.
  A submit claims only keys of that form.
  The server reads the object, checks it as it checks any image, and strips the metadata.
  It then deletes the staging object.
  Objects that nobody claims expire by the lifecycle rule of the bucket (1 day).
- Everything a tester sends is data.
  Stored text loses control characters (one-line fields lose line breaks too).
  It also loses invisible characters: tag characters, zero-width characters, bidirectional controls and filler characters.
  Emoji sequences and Vietnamese text stay whole.
  The CLI and the dashboard remove the same characters again when they write a brief, so older letters are clean too.
  Agent briefs put every tester field in a code fence or a code span.
  A letter cannot forge the owner's instructions or send escape codes to a terminal.
  A line under the title of each brief tells the agent that only "Decision for the agent" comes from the owner.
  That section also says whether the owner confirmed the facts in the letter (phone, address, price, hours, link).
  Only the owner's Ready decision confirms them, and the agent token cannot.
  Unconfirmed facts must not reach a live site: the agent writes `[to confirm]` in their place.

## Allowed origins

The key is visible in a website's HTML, like in an app bundle.
Before the widget goes on a public site, list the site with `postbox project origins <slug> https://your-site.com`.
Wildcards such as `https://*.your-site.com` and `http://localhost:*` work.
Browsers then refuse to send that key from any other website.

Scripts and native apps can still send with the key, because they choose their own `Origin` or none.
The rate limits stay the protection against them.
A mailbox can lower the rate limits in its [settings](settings.md#access), but never raise them above the instance limits.

## Report a problem

See the [Security policy](../SECURITY.md) to report a problem.

## Privacy and retention

Postbox stores:

- the note, the optional screen name, app version, build and platform,
- the device model (on the web: browser and viewport), the OS and the locale,
- the page address on the web (cleaned as described in the [web widget guide](web-widget.md#redaction-and-masking)),
- a random per-install or per-browser id,
- the reporter fields that the mailbox form asks for, such as a name, an email or a phone number, typed by the user or given by the host page,
- the screenshot and photos the tester chooses to send.

From the web widget in tester mode it also stores:

- the page's recent error messages and failed request addresses (cleaned the same way, 300 characters each),
- for a failed request, also the method, the status, how long it took and the request id (never a body, a header or a cookie),
- the parts of the page the tester marked (never a field's value, and no text from an editable element),
- their last steps on the page (clicks and page changes, never typed text).

Error messages are written by the site's own code, so keep personal data out of them.
A mailbox can turn off the errors or the failed requests.
It also sets how many entries a letter keeps (at most 50 of each), see [Settings](settings.md#diagnostics).
A mailbox can also add CSS selectors to the parts that the screenshot covers, see [Settings](settings.md#mask-selectors).
Password fields, card fields and `data-postbox-mask` stay covered whatever the settings say.

The reporter fields are personal data.
The server drops a key that the form does not have, so a client cannot store extra data.
It deletes the fields together with the letter.
The widget keeps what the host page gave (`identify` and `setContext`) in memory only, never in `localStorage`.
The server cannot verify these values, so treat them as a claim.

The kit and the web widget ask the tester for consent once.
When the panel opens, each reads `GET /api/limits`: no note, image, id or page path goes with it, only what every request shows (the IP address, the browser headers, the origin of the page).
The web widget also reads `GET /api/config` with the project key.
It does so when the page loads where the button shows, and when the panel opens.
It sends nothing else with that call.
The letter, the images and the id are sent only when the tester taps Send.

Postbox deletes the images of a letter from its image storage (R2 or an S3 bucket) after the days that the mailbox sets, whatever the status of the letter.
The setting is `imageRetentionDays` (90 by default, at most 365), counted from the day the letter came in.
The letter stays, and a brief shows the image as gone.
Postbox deletes a closed letter (Done, Won't fix or Duplicate), with its images, after `closedLetterRetentionDays`.
The default is 180 days and the most is 730, counted from the last change.
Both run when a tester sends a letter, see [Self-hosting](self-hosting.md#image-retention).
A notification channel sends the text of the letter, the screen, the platform and a link to the letter, never the images.
The first-open text of the web widget names the days of the mailbox, and the mailbox can add its own `notice` to it, see [Settings](settings.md#notice).
Mention in-app feedback and attached photos in your own privacy policy.
