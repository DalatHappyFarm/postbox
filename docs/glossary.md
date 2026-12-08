# Glossary

The words the Postbox dashboard uses, the technical names the API uses for them, and the brand palette and type.

[Back to the README](../README.md) · [All docs](README.md)

## Vocabulary

The API and the database keep their technical names, so existing clients do not break.
The dashboard and the docs use the UI words.

| UI word | What it is | API and database name |
|---|---|---|
| Letter | One piece of feedback: a bug, an idea or something else | feedback |
| Mailbox | The place letters arrive for one app or website | project (identified by its `slug`) |
| Unread | A letter nobody has decided yet | status `new` |
| Ready (the button says "Ready for agent") | The owner decided: a coding agent can work on it | status `ready` |
| Ready - facts are right | The owner decided, and says the phone numbers, addresses, prices, hours and links in the letter are right | status `ready` with `facts_confirmed` |
| In progress | An agent claimed the letter | status `doing` |
| Done | The work is finished and the agent left a note | status `done` |
| Won't fix | The owner decided not to do it | status `wont_fix` |
| Duplicate | Another report of a problem that has its own letter | status `duplicate`, with `duplicate_of` |
| Decision for the agent | What the owner wants done and how to tell it is done | `note` |
| Agent's note | What the agent did and how it checked | `agent_note` |
| Photos | The screenshot and the images attached to a letter | attachments |
| Brief | A letter as Markdown for an agent, from the CLI | `postbox brief`, `claim`, `show` |

## Brand

The tagline is "Every voice finds its way to you."
The brand is charcoal, paper, signal blue, tan wood and field green.
It has a Da Lat touch: pine hills, mist, and a wooden farm mailbox whose blue flag rises when a letter arrives.

Colors:

| Name | Hex |
|---|---|
| Charcoal | `#1F1F21` |
| Paper | `#F8F8F8` |
| Blue | `#1868DB` |
| Tan | `#C8894A` |
| Green | `#5B7F24` |
| Pine | `#2E5E4E` |
| Line | `#E5E5E3` |

Type:

- DM Sans for display text and Roboto Mono for labels and keys.
  Both are OFL and self-hosted in `public/fonts/` (latin only).
- UI and letter text stay in the system font.
  DM Sans has no Vietnamese, and letters, mailbox and screen names may be in any language.

Files:

- The mark (`public/brand/mark.png`) and the hero (`public/brand/hero.jpg`) are the brand sheet's own raster art.
- `public/favicon.ico` and `public/apple-touch-icon.png` (the mark on charcoal) are made from the mark.
- The wordmark is vector glyphs, inlined as the `#wordmark` symbol in `public/index.html`, so it takes the theme's text color.

The React Native kit keeps neutral colors on purpose: it lives inside someone else's app.
