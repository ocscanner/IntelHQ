# pages-moved

What GitHub Pages will serve at ocscanner.github.io/IntelHQ once IntelHQ is retired there (P05 step 5). IntelHQ lives at https://hq.ocscanner.media.

- `index.html`, `hq.html`, `404.html`: the same "IntelHQ has moved" page (keep the three identical).
  - Nothing saved on the device: forwards to the same page and tab at hq after 4 seconds (`/IntelHQ/hq.html#radar` → `hq.ocscanner.media/hq.html#radar`).
  - Newsroom, Income, analytics, deals or logged calls saved on the device: it stops, says what is there and offers it as files that HQ's own Restore buttons accept. It never deletes or sends anything.
  - Opened from the old Home Screen icon: it stops and says how to add the new one.
- `sw.js`: removes the old offline copy. Saved work is not touched.
- No IntelHQ code or data is served from here.

Turn on: Settings → Pages → Source: branch `pages-moved`, folder `/ (root)`. Turn off later: Settings → Pages → Unpublish. Undo: point Pages back at `main`.
