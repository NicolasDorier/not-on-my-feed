# Venice Bubble

A Chrome / Brave extension that hides negative AI posts and smug posts or posts
centred on AI opponents. Inspired by
[Lovely Bubbly](https://github.com/deepbreathin/lovely-bubbly), independently
implemented using [Venice AI](https://docs.venice.ai/api-reference/api-spec).
Uses Venice's **decision models only**, including Jev, through the beta
[Decisions API](https://docs.venice.ai/guides/features/decisions).
Bring your own Venice inference key. No backend or runtime dependencies.

## Install

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**.
2. Choose **Load unpacked**, then select this repository's `extension/` directory.
3. Click **Venice Bubble** in the browser toolbar to open its local configuration tab.
4. Open **Settings** and paste a dedicated [Venice inference key](https://venice.ai/settings/api).
5. Click **Refresh models**, select a model, and **Save settings**.
6. Open or reload Reddit. Start with **Tag only** to check the model's judgment.

Already-open Reddit tabs need one reload after installation or an extension update.
Settings changes then apply automatically to open tabs. To distribute a clean
unpacked build, run `npm run build` and use `dist/chromium/`.

The configuration page uses the same card layout, green accents, bundled Open Sans
and automatic light/dark theme as Quiet Hours. It opens in a full browser tab,
not a toolbar popup; right-click the extension and choose **Options** to open it
as well. Reopening configuration focuses the existing tab. No local server is needed.

**Review** opens by default, with compact counters, reason filters and expandable
post rows. **Settings** contains feed filters and the Venice connection; advanced
diagnostics and privacy details stay collapsed until needed. A sticky save bar
appears only for unsaved changes. Switching tabs preserves edits; **Discard changes**
restores saved settings. Review history clearing is under **More actions**.
Settings use the [BTCPay toggle component](https://design.btcpayserver.org/components/toggle/)
with locally bundled styling; changes still require **Save settings**.

## What gets filtered

- **Negative:** pessimism, doom, complaining and negative framing about AI or progress.
- **Smug / about opponents:** gloating, dunking and posts mainly about AI critics,
  even neutral reports about them.
- **Score rule:** posts showing **0 votes or fewer, across all of Reddit**, without
  calling Venice. Unknown or hidden vote counts are not treated as zero.

AI filtering defaults to `r/accelerate`; subreddits and both AI categories are
configurable. The instructions remain about AI and progress, even on other
subreddits. Neutral news, research, sincere questions and practical problems
framed as things to solve should stay visible.

The strongest enabled yes/no probability must reach the filtering threshold
(default 70%). These are native decision-model probabilities, not chat-model
confidence estimates, but they do not guarantee a correct judgment.
Different models will make different mistakes. This extension does not claim the
original project's accuracy or one-cent-per-thousand-posts pricing.

Choose **Remove**, **Collapse** (with a Show button), or **Tag only**. Revealing a
post keeps it visible until the page is reloaded. Posts you deliberately open are
never filtered; comments, images, videos and linked articles are not classified.
Modern and old Reddit markup are supported, but future markup changes may require
updating `read()` in `extension/content.js`.

## Flag statistics

The configuration page shows today's and all-time flag counts, with a breakdown
by negative, smug/opponent-focused and zero-score posts. Counts update live and
start with this version; past flags cannot be reconstructed.

Each post counts once per **local day**, across tabs and reloads, including
cached decisions and tag-only mode. The first reason that flags it that day
gets the count. All-time flags sum daily counts, so the same post can count
again on another day. Revealing a post or clearing the classification cache
does not subtract flags. Counters survive browser restarts.

Counters and today's post IDs (for deduplication) stay in browser-local storage;
they are not sent to an analytics service.

## Review flagged posts

**Recently flagged** in the configuration page keeps the latest 100 entries,
newest first, with titles, visible body previews, the reason, both decision
probabilities, model, threshold and display mode at the time of the flag. Vote-rule
entries show the vote score instead of claiming an AI judgment. Click a title to
open the original Reddit post; deliberately opened posts are not filtered.

Entries update live without replacing unsaved settings. Each post is recorded
once per local day, including tag-only and cached decisions. History starts with
this update; earlier counter-only flags gain details only if encountered again.
Changing settings does not re-score historical entries.

Titles and up to 500 characters of preview text are saved **unencrypted locally**
for this review list; nothing is uploaded just to populate it. **Clear review
history** deletes the list without changing counters, API usage or classification
cache. Posts can enter the cleared list again when encountered after reloading
Reddit. Older entries are automatically dropped when the list reaches 100.

## Cost and failures

One `/decisions` request asks two `noul` (yes/no probability) questions for each uncached post.
Requests are serialized across tabs; scores are cached locally for up to 3,000
post/model combinations. Changes to the model, title, body preview, subreddit or
prompt version produce a new classification. Changing the threshold or display
mode reuses scores.

Decision models are discovered from Venice's `/models?type=decision` endpoint,
not hardcoded. The picker shows advertised USD input/output prices per million
tokens and the model's privacy label, ordered by input price. Refresh uses the
entered key, or the saved key if the field is blank, to check account availability.
Jev is listed as `jev-latest` with **anonymized** privacy; the upstream provider
can see the post text. No chat models or chat-completion fallback are used.
The Decisions API is beta; availability and behavior may change.

If upgrading from the initial chat-based version, reload the extension and
Reddit tabs, refresh models, choose a decision model and save. Old cached
chat judgments are not reused.

There is no extension-side request or spending cap. Actual charges depend on
model pricing, tokens and Venice billing; use Venice-side key limits to control
spending. Daily request/token statistics remain available, including failed
request attempts. Clearing the cache does not reset usage.

Missing credentials, malformed responses and API errors never hide a post on
AI grounds. Failures pause new API requests for at least a minute (longer if
Venice asks); cached decisions and the score rule still work. The configuration page shows
the latest API error and today's request/token totals.

## Privacy

Only the title (up to 300 characters), subreddit name and up to 500 characters of
**visible body preview** are sent directly to Venice. No Reddit cookies, account
details, votes, post IDs, URLs, comments or history are sent. No analytics or
developer server is involved. Venice and the selected model's privacy policies apply.

The API key is stored **unencrypted in browser-local extension storage**, not
synced, packaged, or exposed to Reddit content scripts. Browser extensions are
not secret vaults: use a dedicated inference key in a trusted browser profile,
set provider-side limits, and revoke it if the profile is compromised. The
configuration page never reads back the saved key; a blank field retains it, and **Forget key**
removes it. Cached scores use hashed post content. Separately, the latest 100
flagged titles and previews are persisted locally for review, as described above.

## Development

Node.js 20+:

```sh
npm ci
PLAYWRIGHT_HEADLESS=true npm test
npm run build
```

Tests use mocked Venice responses and synthetic modern/old Reddit DOM fixtures;
they do not need an API key or spend credit. No live model-quality evaluation is
included. Loading the unpacked extension and trying a few posts with your own key
is still necessary to verify your selected model and the live Reddit layout.

With Chromium installed, `PLAYWRIGHT_HEADLESS=true npm run test:browser` also
loads the actual extension headlessly and checks the configuration tab, saved
settings, responsive themes, bundled fonts, filtering, cache, live updates and
key isolation. Set `CHROMIUM_PATH` if Chromium is not at
`/usr/bin/chromium`. This test also uses mocked inference and no credit.

- `extension/core.js`: filtering criteria, decision request and probability validation.
- `extension/controller.js`: cache, usage statistics and shared queue.
- `extension/venice.js`: Venice HTTP adapter.
- `extension/background.js`: Manifest V3 service worker and message permissions.
- `extension/content.js`: Reddit extraction and presentation.
- `extension/options.*`: full-page settings, model discovery and diagnostics.
- `extension/vendor/`: Quiet Hours' bundled design tokens and fonts, with licenses.

To change the filtering policy, edit `FILTER_RULES` and increment `PROMPT_VERSION`
in `extension/core.js` so old cached judgments are not reused. Reload the extension
and Reddit tabs afterward.

MIT licensed.
