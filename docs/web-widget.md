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

A page can leave `data-key` out and start the widget with `Postbox.init`, see [Host API](#host-api).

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
The script queues calls made before the widget has loaded, see [Host API](#host-api).

The screen name is the path with ids folded (`/orders/123` becomes `/orders/:id`, a `#/` route is appended), so letters group by page in the dashboard.
A single-page app can name its screens with `Postbox.setScreen("Checkout")`.

## Host API

`window.Postbox` is the API of the host page.
The script defines it as soon as it runs, and a call made before the panel has loaded waits in a queue.
A call made before the script runs needs the stub below.
The widget runs the queued calls in order when it starts.

| Call | What it does |
|---|---|
| `Postbox.init({ key, endpoint })` | Starts the widget when the script tag has no `data-key`. `endpoint` is the origin of your Postbox, for a script that does not come from it. The other options replace the `data-` attributes: `button`, `position`, `lang`, `build`, `version` and `theme` |
| `Postbox.identify({ id, name, email, phone, organization, role })` | Gives the signed-in user. It replaces the earlier identity. `id` becomes the field `userId`. Numbers and texts only; an empty value is left out |
| `Postbox.setContext({ environment, appVersion, screen, ...custom })` | Gives values of the page or the app, and the custom fields of the form. It merges with the earlier context, and an empty value removes the key. A key that names a person (`name`, `email`, `userId`) is ignored: use `identify` |
| `Postbox.reset()` | Forgets the identity, the context, the values that the tester typed and the unsent note. Call it when the user signs out |
| `Postbox.open(kind)` | Opens the panel; `kind` is `bug`, `idea` or `other` |
| `Postbox.setScreen(name)` | The same as `setContext({ screen: name })` |

An `async` script runs later than the code after it, so `Postbox` does not exist yet when your code calls it.
Put this one-line stub before your first call.
It keeps the calls, and the widget runs them in order when it starts.

```html
<script>window.Postbox=window.Postbox||{q:[]};["init","identify","setContext","reset","open","setScreen"].forEach(function(m){Postbox[m]=Postbox[m]||function(){Postbox.q.push([m,[].slice.call(arguments)])}})</script>
<script src="https://<your-postbox>/widget.js" async></script>
<script>
  Postbox.init({ key: "pbk_...", button: "always" });
  Postbox.identify({ id: "42", name: "Test User", email: "tester@example.com" });
  Postbox.setContext({ environment: "staging", plan: "pro" });
</script>
```

The widget keeps these values in memory only.
It never writes them to `localStorage`, a cookie or any other store, so a reload starts without them.
Call `identify` again after each page load.
The values come from your page and nobody verifies them.
Treat the identity in a letter as a claim, not as a login.

`Postbox.init` with no `key` writes a warning to the console and does nothing else.
If no script tag has `data-key` and no `init` call comes in 3 seconds, the widget warns about it in the console.

## Reporter fields

The mailbox settings choose which fields the panel shows, see [Settings](settings.md#form).
The widget reads them from `GET /api/config` when it starts.
The panel shows the fields in the order of the settings, between the image buttons and the "Sent along" line.
A `hidden` field does not show, and the widget does not send it.

- An `auto` value comes from `identify` or `setContext`.
  The panel shows it as read-only text, and the tester cannot change it.
  The field `screen` is never shown as a row, because "Sent along" already shows it.
- An `ask` field is an input, a select or a text area, with the label of the field.
  A value from `identify` or `setContext` fills it first, and the tester may change it.
- An `auto-or-ask` field is `auto` when the page gave a valid value, and `ask` when it did not.
- A `required` field has a `*` and the word "required" for a screen reader.
  A required `auto` field with no value from the page stops the send with a message that names the field.

The widget checks each value as the server does:

- An `email` has the form `a@b.c`, at most 254 characters.
- A `phone` has digits, spaces and `+-()`, with at least one digit, at most 40 characters.
- A `select` value is one of its `choices`.
- A `text` value has at most 200 characters, and a `textarea` value at most 2000.

A problem shows under the field, and the focus goes to the first one.
The widget sends only the keys that the form has.
A value from the page that fails its check counts as no value.

A mailbox can refuse anonymous letters (`access.allowAnonymous` is `false`).
Then the widget stops the send until `identify` gave an `id`, an `email` or a `name`.
The panel then says "Sign in to this site first, then send your feedback."
The settings need at least one of `userId`, `email` and `name` to be visible for this, see [Settings](settings.md#access).

The widget reads `GET /api/config` once.
The button waits for the answer up to 2.5 seconds, and the panel waits up to 2.5 seconds too.
If the call fails, the panel has no reporter fields, its own texts and its own button.
The widget asks again the next time the tester opens the panel or sends.
Until the answer comes, the widget takes no screenshot and sends no element text, see [Redaction and masking](#redaction-and-masking).

## The launcher and the texts

The `widget` section of the mailbox settings changes the button and the texts without a new script.

| Setting | Effect |
|---|---|
| `launcher.position` | `bottom-right`, `bottom-left`, `top-right` or `top-left`: the corner where the button starts. It wins over `data-position`. A tester who dragged the button keeps the place they chose |
| `launcher.label` | A text on the button. The button becomes a pill with the label next to its icon, and the label is its accessible name |
| `launcher.background`, `launcher.text` | The colors of the button, `#rgb` or `#rrggbb` |
| `launcher.hidden` | `true` hides the button. Your own `data-postbox-open` links and `Postbox.open()` still open the panel |
| `strings` | Replaces a text of the panel. The key is the name of the text; a dotted key names a text in a group |

A `null` setting keeps the behaviour that the widget had before.
The widget ignores a key in `strings` that names no text.
A text of `strings` replaces the text in every language, so a mailbox that serves several languages keeps its own copy for each.
Keep the placeholders `{n}`, `{id}` and `{name}` of a text that has them.

The keys of the texts:

| Group | Keys |
|---|---|
| Button and panel | `button`, `move`, `title`, `close`, `consent`, `consentOk` |
| Note | `kindLabel`, `kinds.bug`, `kinds.idea`, `kinds.other`, `textLabel`, `placeholder` |
| Screenshot and images | `include`, `capturing`, `shotFailed`, `addImage`, `paste`, `remove`, `screenshot`, `image`, `drop`, `full` |
| Sent along | `context`, `logs` (`{n}`), `steps` (`{n}`) |
| Mark and hide | `mark`, `markMore`, `markHelp`, `markHelpTouch`, `markFull` (`{n}`), `undo`, `markDone`, `area`, `removeMark` (`{n}`), `markMode`, `hideMode`, `hideHelp`, `hideHelpTouch`, `hideFull` (`{n}`), `unhide`, `hidden` (`{n}`) |
| Send | `send`, `sending`, `sent`, `sentRef` (`{id}`) |
| Fields | `required`, `choose`, `fields.name`, `fields.email`, `fields.phone`, `fields.organization`, `fields.role`, `fields.userId`, `fields.environment`, `fields.appVersion`, `fields.screen` |
| Errors | `errors.empty`, `errors.offline`, `errors.rate`, `errors.setup`, `errors.tooLarge`, `errors.textLong`, `errors.badImage`, `errors.server`, `errors.identify`, `errors.hostMissing` (`{name}`), `errors.required`, `errors.email`, `errors.phone`, `errors.choice`, `errors.invalid` |

The label of a built-in field is the text `fields.<key>`, or the `label` of the field in the settings when it has one.
A custom field uses its `label`.

## What is sent

The widget sends:

- the note and the kind,
- the screenshot (unless the tester unticks it) and images (at most `MAX_ATTACHMENTS` together; the screenshot counts as one),
- a small thumbnail of the first image for the list (left out when it is over `MAX_THUMB_BYTES`; the dashboard then shows the image itself),
- the page address, the screen,
- the browser and viewport (`device`), the OS, the language,
- the build and a random per-browser id.
- the reporter fields that the mailbox form asks for, as `fields` (see [Reporter fields](#reporter-fields)).

## How the images are sent

The widget reads `upload` from `GET /api/limits`.
With `multipart`, it sends the images in the same request as the letter.
This is the case for R2 storage, for a server from before direct upload, and for a server with `DIRECT_UPLOAD=off`.

With `direct` (an S3-compatible bucket), the images do not pass through the Postbox function:

1. The widget asks `POST /api/uploads` for one presigned URL for each image.
2. It sends each image with `PUT` straight to the bucket.
3. It sends the letter to `POST /api/submit` as JSON, with the ids of the images.

The body limit of the host (about 4.5 MB on Vercel) then does not limit the images.
A letter with no image makes no call to `/api/uploads`.
The server reads each image from the bucket and checks it again, so a tester cannot send what a multipart submit would refuse.
Each request has the same timeout as a send: 20 seconds plus 10 seconds for each MB of the image, at most 90 seconds.
If a step fails, the widget shows the usual send error, and the tester can tap Send again.

Direct upload needs two things outside Postbox:

- The bucket has a CORS rule that allows `PUT` with the header `content-type` from your site, see [Postbox on Vercel](hosting-vercel.md#direct-upload-from-the-browser).
- If your site sets a Content Security Policy, its `connect-src` allows the address of the bucket.

Without them, the browser blocks the image, and the widget shows "Could not reach the server".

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
The panel shows each reporter field before the tester sends it, so the consent text does not list them.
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
