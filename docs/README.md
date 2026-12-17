# Documentation

The index of all Postbox docs.

[Back to the README](../README.md)

## Guides

| Doc | What it covers |
|---|---|
| [Self-hosting](self-hosting.md) | Choose a host (Cloudflare, Vercel, Node or Docker), database and image storage, setup, configuration, limits, CI deploy, local development, image retention, updating |
| [Postbox on Vercel](hosting-vercel.md) | Vercel, Neon and AWS S3 step by step, with an IAM role for Vercel OIDC |
| [Web widget](web-widget.md) | The script tag, attributes, tester mode, what is sent, marks, redaction, CSP |
| [React Native kit](../packages/react-native/README.md) | Install, props, the floating button, what is sent |
| [CLI](cli.md) | Install, config and every `postbox` command |
| [Agent guide](agent-guide.md) | The loop and the rules for a coding agent, the brief format and the `--json` shapes |
| [Notifications](notifications.md) | Telegram, Slack and webhook channels for each mailbox, the quiet spell, the signed webhook event |
| [Telegram](telegram.md) | Notifications, deciding letters from the chat, setup |
| [Mailbox settings](settings.md) | Every setting of a mailbox, its default and limit, the three layers and the secrets |

## Reference

| Doc | What it covers |
|---|---|
| [API](api.md) | Every public and admin route |
| [Security and privacy](security-and-privacy.md) | The security model, allowed origins, what Postbox stores, retention |
| [Glossary](glossary.md) | Dashboard words and their API names, brand palette and type |

## Design specs

These explain why Postbox works as it does.
Read them before you change the area they cover.

| Doc | What it covers |
|---|---|
| [Web widget](design/web-widget-spec.md) | Install, button, panel, screenshot, marks, steps and errors |
| [Triage at scale](design/triage-spec.md) | Statuses, priority, labels, duplicates, the dashboard and the agent experience |
| [Attachments](design/attachments-spec.md) | Limits, the submit contract, storage and the clients |

## Roadmap

- Webhooks on Ready, so an agent can start without being asked (new letters have a webhook channel now, see [Notifications](notifications.md)).
- Triage help: duplicates, severity, screen hints.
- Postbox on its own domain and a one-command deploy.

To help with one of these, see [Contributing](../CONTRIBUTING.md).
