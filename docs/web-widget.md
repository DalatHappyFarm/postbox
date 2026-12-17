# Web widget

How to put the Postbox feedback button on a website with one script tag, what testers see and what the widget sends.

[Back to the README](../README.md) · [All docs](README.md) · [Design spec](design/web-widget-spec.md)

One script tag puts a feedback button on any website.
The tester writes a note, and the widget takes a screenshot of what they see.
The tester can add images by paste, drop or picker, and the page's context goes along.

## Install

```html
<script src="https://<your-postbox>/widget.js" data-key="pbk_..." referrerpolicy="no-referrer" async></script>
```

`postbox project snippet <slug>` prints this tag for a mailbox, and an empty mailbox in the dashboard offers "Copy website snippet".
Keep `referrerpolicy="no-referrer"` on the tag.
A page with a loose referrer policy (`unsafe-url`, for example) would otherwise send its full address, query string included, in the `Referer` header of the request that loads the script.
The widget sets the same policy on its own requests.
The widget is served by your own Postbox, so a redeploy updates it on every site.
It needs no build step, npm package or framework on the site.

| Attribute | Default | Meaning |
|---|---|---|
| `data-key` | required | The mailbox's public key |
| `data-button` | `auto` | `auto` shows the floating button only on development, preview and staging hosts: `localhost`, private IPs, `*.test`, `*.local`, `*.pages.dev`, `*.vercel.app`, `*.netlify.app`, `*.workers.dev`, and hosts that start with `staging`, `stage`, `dev`, `preview`, `test` or `qa` followed by `.` or `-`; `always`; `never` |
| `data-position` | `right` | The side the button starts on; `left` also opens the panel on the left |
| `data-lang` | the page's `<html lang>`, then the browser | `vi` or `en` |
| `data-build`, `data-version` | not sent | Sent as `build` and `app_version`, for example the deploy's commit |
| `data-theme` | from the page background | `light` or `dark` |

Before the widget goes on a public site, list the site with `postbox project origins <slug> https://your-site.com`, see [Security and privacy](security-and-privacy.md).

## When the button shows

On a production host the button stays hidden.
A tester opens any page with `?feedback` once, and that browser keeps tester mode.
`?feedback=off` hides the button in that browser, on staging hosts too.
`data-button="never"` still allows your own links and code to open the panel (see below).

## The button

The round button sits on the right edge at about 62% of the window height.
This keeps it clear of chat bubbles, "back to top" buttons and bars pinned to the bottom.
A tester can drag it to any height on either side.
It docks to the nearest edge, the panel opens on that side, and the browser keeps the place for that site.
On a phone it steps aside while the tester types into the page.

## Open the panel from your own page

A site can open the panel itself.
Any element with `data-postbox-open` (value `bug`, `idea` or `other`) opens it without inline script:

```html
<a href="#" data-postbox-open="idea">Send an idea</a>
```

`Postbox.open(kind)` works from code.
Calls made before the widget has loaded are queued.

The screen name is the path with ids folded (`/orders/123` becomes `/orders/:id`, a `#/` route is appended), so letters group by page in the dashboard.
A single-page app can name its screens with `Postbox.setScreen("Checkout")`.

## What is sent

The widget sends:

- the note and the kind,
- the screenshot (unless the tester unticks it) and images (at most `MAX_ATTACHMENTS` together; the screenshot counts as one),
- a small thumbnail of the first image for the list (left out when it is over `MAX_THUMB_BYTES`; the dashboard then shows the image itself),
- the page address, the screen,
- the browser and viewport (`device`), the OS, the language,
- the build and a random per-browser id.

Where the button shows (tester mode, staging hosts) the letter also carries the page's most recent errors and failed requests.
By default it keeps 20 of each group.
The `console` group is uncaught errors, rejections and `console.error`.
The `network` group is resources that did not load, and `fetch` and XHR answers of 400 or more or with no answer.
A failed request has the method, the address, the status, how long it took and the request id.
The request id is the response header `x-request-id`, `cf-ray` or `x-vercel-id`, when the page can read it.
The widget never sends a body, a header value other than the request id, or a cookie.
So the agent sees what the tester's console saw.
Ordinary visitors of a live site run none of this.

The widget starts to record when the page loads.
It then reads `GET /api/config` and applies the diagnostics settings of the mailbox, see [Settings](settings.md#diagnostics).
A mailbox can turn a group off, and it sets how many entries the widget keeps.
The server applies the same limits.

The letter also carries the tester's last 10 steps on the page.
These are the page opened, page changes, elements clicked with their short name and text, and fields changed with their name.
So the agent sees how they got there.
Typed text, chosen values and key presses are never recorded.
The widget leaves out text inside `data-postbox-mask`, in a form field and in an editable element (`contenteditable`).
It also leaves out text inside an element that matches a mask selector of the mailbox.

## Mark the problem

"Mark the problem" lets the tester click the parts of the page they mean.
The tester can also drag a box around an area (up to 9 marks, numbered).
Each mark is drawn as a numbered red frame on the screenshot.
The letter gets its CSS selector, opening tag, text and box, so the note can say "1 is cut off, 2 should be blue".
The opening tag keeps only `id`, `class`, `name`, `type`, `role`, `href` and `data-testid`.
It never has `aria-label`, `title`, `alt`, `placeholder` or `value`, because these can hold a name or an address.
It drops a `data-testid` value of more than 40 characters.

## Hide private data

The "Hide" switch covers parts of the screenshot with grey boxes before it is sent.
Use it for private data on a staging site.
A mark on a hidden part sends no text.

## Redaction and masking

The page address loses its user name and password, its fragment (kept only for `#/` routes) and the `feedback` switch.
The widget sends no address for a link that is not `http` or `https`, such as `mailto:`.
These rules apply to the page address, to the addresses in errors and failed requests, and to `href` values.
They also apply to the path and the query of a `#/` route.

Query values become `redacted` in these cases:

- The name has a secret word.
  These words count: `token`, `code`, `key`, `secret`, `session`, `sid`, `auth`, `password`, `pass`, `otp`, `signature`, `sig`.
  These count too: `email`, `jwt`, `ticket`, `reset`, `invite`, `magic`, `link`, `credential`, `hash`, `nonce`, `state`.
  A name with separators (`access_token`), in camel case (`accessToken`) or without separators (`sessionid`) counts.
  A name such as `linkedin` or `keyword` does not.
- The value looks like an email address, a JWT or a long random token, whatever the name.

A path segment becomes `:id` when it looks like a secret.
This means a JWT, an email address, or a token of 20 or more letters and digits.
Slugs such as `reset-password`, numbers and UUIDs stay.

In the screenshot, password fields, `autocomplete="cc-*"` fields and anything marked `data-postbox-mask` are covered.
A mailbox can add CSS selectors, for example `.price` or `#iban`, see [Settings](settings.md#mask-selectors).
The widget reads them before it takes the screenshot.
Nothing in the settings turns the fixed masks off.
The widget itself never appears in the screenshot.

## The panel

The panel asks for consent once per browser, keeps an unsent note as a draft, and keeps it when a send fails.
The consent text names everything in [What is sent](#what-is-sent), so a tester agrees to the whole letter.
It names the days that the mailbox keeps images, and it shows the `notice` of the mailbox when there is one.
The form shows the `notice` under the "Sent along" line.
After a send it shows the letter number (`Letter #254`), so a tester can mention it to you.

## Content Security Policy

The widget runs in a shadow root and adds no inline script or style, so it works under a strict Content Security Policy.
The policy must allow:

- the Postbox origin in `script-src` and `connect-src`,
- `blob:` and `data:` in `img-src`.

The screenshot is drawn through an image.
Without `data:` the panel says it could not capture the page and offers paste instead.

The screenshot is rebuilt from the page's DOM.
Images and fonts from other origins appear only when they are served with CORS and allowed by `connect-src`.
Cross-origin iframes stay blank.
The preview shows this before anything is sent, and the tester can untick the screenshot and paste a real one instead.
