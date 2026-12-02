# Security and privacy

How Postbox protects your data and your testers' data, what it stores, and how long it keeps images.

[Back to the README](../README.md) · [All docs](README.md) · [Security policy](../SECURITY.md)

## Security model

- Testers send with a per-project public key (`pbk_` plus 48 hex characters).
  It is not a secret and only allows submitting.
  Submits are rate limited per device, IP and project.
- Reading and changing feedback needs the single `ADMIN_TOKEN`.
- "Sign in on your phone" (the phone button in the dashboard header) shows a QR code with a one-time code, not the token.
  The code works once, for 5 minutes, and the server keeps only its hash.
  The phone trades it for the token and removes it from the address bar.
- Images are accepted by magic bytes only, and JPEG metadata (EXIF, GPS) is stripped on the server.
- Everything a tester sends is data.
  Stored text loses control characters (one-line fields lose line breaks too).
  Agent briefs put the tester's note in a code fence, so a letter cannot forge the owner's instructions or send escape codes to a terminal.

## Allowed origins

The key is visible in a website's HTML, like in an app bundle.
Before the widget goes on a public site, list the site with `postbox project origins <slug> https://your-site.com`.
Wildcards such as `https://*.your-site.com` and `http://localhost:*` work.
Browsers then refuse to send that key from any other website.

Scripts and native apps can still send with the key, because they choose their own `Origin` or none.
The rate limits stay the protection against them.

## Report a problem

See the [Security policy](../SECURITY.md) to report a problem.

## Privacy and retention

Postbox stores:

- the note, the optional screen name, app version, build and platform,
- the device model (on the web: browser and viewport), the OS and the locale,
- the page address on the web (cleaned as described in the [web widget guide](web-widget.md#redaction-and-masking)),
- a random per-install or per-browser id,
- the screenshot and photos the tester chooses to send.

From the web widget in tester mode it also stores:

- the page's recent error messages and failed request addresses (cleaned the same way, 300 characters each),
- the parts of the page the tester marked (never a field's value),
- their last steps on the page (clicks and page changes, never typed text).

Error messages are written by the site's own code, so keep personal data out of them.

The kit and the web widget ask the tester for consent once and send nothing until they tap Send.

Images are meant to be deleted after 90 days.
The server does not delete them by itself: schedule that with an R2 lifecycle rule on your bucket, see [Self-hosting](self-hosting.md#image-retention).
Mention in-app feedback and attached photos in your own privacy policy.
