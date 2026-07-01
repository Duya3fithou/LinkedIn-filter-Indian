# LinkedIn Feed Filter

A Chrome extension (Manifest V3) that cleans up your LinkedIn feed by hiding
posts you don't want to see — auto-injected "Recommended for you" posts,
engagement-bait listicles, and posts from authors on a configurable name/block
list.

> ⚠️ **Note on the name filter:** one of the filters matches author names against
> a list of surnames common in India. Guessing origin from a name is a **heuristic
> with real false positives and false negatives** — it is off-by-default-safe only
> in the sense that you can disable it. Use it thoughtfully, or rely on the manual
> block list and spam filter instead.

## Features

Each post is hidden if it matches **any** enabled filter:

| Filter | What it hides |
| --- | --- |
| **Recommended / Suggested / Promoted** | Posts LinkedIn auto-injects into your feed (not from your network). |
| **Spam / engagement-bait** | Listicles and bait like *"Here are 10 websites that pay in USD"*, *"follow me for more"*, *"repost to help"*, *"that's a huge mistake"*, etc. (regex-based). |
| **Name list** | Posts whose author name matches `nameList` (~1467 surnames common in India, Bangladesh & Pakistan, matched on word boundaries). |
| **Manual block list** | Posts from author names you add yourself. |
| **Content keywords** | Posts whose text contains keywords you configure. |

Matching posts are **hidden completely** (`display: none`). All filters can be
toggled independently from the popup, and changes re-scan the feed instantly
without a page reload.

## How it works

LinkedIn's feed is built with a **Server-Driven UI (SDUI / React Server
Components)** architecture. The API payload is deeply nested protobuf/RSC data
whose structure changes constantly, so parsing the API to filter is brittle.

Instead, this extension **scans the rendered DOM** with a `MutationObserver`:
whenever the feed appends new posts, it locates each post container (by anchoring
on the author profile link and walking up), reads the header, author name, and
body text, and hides the post if it matches any enabled filter. This works across
both the classic (`.feed-shared-update-v2`) and the new SDUI layout.

## Installation (Load unpacked)

1. Clone or download this repo.
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the [`extension/`](extension/) folder.
5. Open `https://www.linkedin.com/feed/` and scroll — matching posts disappear.

## Configuration

Click the extension icon in the toolbar to open the popup:

- **Master switch** (top-right of the header): enable/disable everything.
- **Filter conditions**: toggle each filter type independently.
- **Manual block list**: one name per line — hides a post if the author name
  *contains* that string.
- **Name list**: one name per line — hides a post if the author name *contains
  that word* (word-boundary match, so "Kumaran" does **not** match "kumar" unless
  "kumaran" is itself listed).
- **Content keywords**: one keyword per line — hides a post if its text
  *contains* that string.

Settings are stored via `chrome.storage.sync` (synced across your Chrome
profile).

> **Tip:** if you saved settings before an update, `chrome.storage.sync` keeps
> your old lists and they override the shipped defaults. To load new default
> names/patterns, open the popup and click **Reset to defaults**.

## Project structure

```
extension/
├── manifest.json     # MV3 manifest (runs only on linkedin.com)
├── defaults.js       # Single source of truth for default settings & lists
├── content.js        # DOM scanner + hide logic (MutationObserver)
├── content.css       # display:none for hidden posts
├── popup.html/.css/.js  # Configuration UI
└── icons/            # 16/48/128px icons
```

## Customizing the filters

Edit [`extension/defaults.js`](extension/defaults.js) — it is the single source
of truth used by both the content script and the popup:

- `nameList` — surnames to match against author names.
- `spamPatterns` — regex strings; a post whose text matches any is treated as spam.
- `recommendedHeaders` — header strings that mark an auto-injected post.

If LinkedIn changes its UI and posts stop being caught, adjust the selectors in
[`extension/content.js`](extension/content.js):

- `getPostContainer()` — how the outer post block is identified.
- `getAuthorName()` — selectors for the author name.
- `getPostHeaderText()` — selectors for the header ("Recommended for you"...).
- `getPostText()` — selectors for the post body (for keyword/spam matching).

Open DevTools → Console to see `[LI-Filter] hidden → <reason>` logs when a post
is hidden.

## Disclaimer

This is an unofficial, client-side tool that only hides elements in your own
browser. It does not modify LinkedIn's servers or your account, and it is not
affiliated with or endorsed by LinkedIn. Use at your own discretion.

## License

MIT
