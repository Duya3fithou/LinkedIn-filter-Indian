# LinkedIn Feed Filter — extension source

This folder is the unpacked Chrome extension. Load it via
`chrome://extensions` → **Developer mode** → **Load unpacked** → select this
folder.

Files:

- `manifest.json` — MV3 manifest (runs only on `linkedin.com`).
- `defaults.js` — single source of truth for default settings & lists
  (`nameList`, `spamPatterns`, `recommendedHeaders`).
- `content.js` — DOM scanner and hide logic (`MutationObserver`).
- `content.css` — `display: none` for hidden posts.
- `popup.html` / `popup.css` / `popup.js` — configuration UI.
- `icons/` — 16/48/128px icons.

See the [project README](../README.md) for full documentation, features, and
configuration details.
