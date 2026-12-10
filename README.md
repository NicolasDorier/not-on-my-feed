<p align="center">
  <img src="extension/icons/logo.svg" width="128" height="128" alt="Not on my Feed logo">
</p>

# Not on my Feed

A Chrome / Brave extension that filters Reddit and Twitter/X using your own written policies.
Both sites default to flagging AI/Bitcoin doom, exaggerated claims, US politics
and commercial advertisements, plus posts from mainstream media sources. Inspired by
[Lovely Bubbly](https://github.com/deepbreathin/lovely-bubbly), independently
implemented using [Venice AI](https://docs.venice.ai/api-reference/api-spec).
Uses Venice's **decision models only**, including Jev, through the beta
[Decisions API](https://docs.venice.ai/guides/features/decisions).
Bring your own Venice inference key. No backend or runtime dependencies.

## Install

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**.
2. Choose **Load unpacked**, then select this repository's `extension/` directory.
3. Click **Not on my Feed** in the browser toolbar to open its local configuration tab.
4. Open **Settings** and paste a dedicated [Venice inference key](https://venice.ai/settings/api).
5. Click **Refresh models**, select a model, and **Save settings**.
6. Open or reload Reddit or Twitter/X. Inspect decisions in **Review** to check the model's judgment.

Already-open feed tabs need one reload after installation or an extension update.
Settings changes then apply automatically to open tabs. To distribute a clean
unpacked build, run `npm run build` and use `dist/chromium/`.

The configuration page uses the same card layout, green accents, bundled Open Sans
and automatic light/dark theme as Quiet Hours. It opens in a full browser tab,
not a toolbar popup; right-click the extension and choose **Options** to open it
as well. Reopening configuration focuses the existing tab. No local server is needed.

**Review** opens by default, with compact counters and expandable
post rows. **Reddit** and **Twitter** each have their own policy, threshold and state example.
**Settings** contains the enable toggle and Venice connection; advanced
diagnostics stay collapsed until needed. A sticky save bar
appears only for unsaved changes. Switching tabs preserves edits; **Discard changes**
restores saved settings. Review history clearing is under **More actions**.
Settings use the [BTCPay toggle component](https://design.btcpayserver.org/components/toggle/)
with locally bundled styling; changes still require **Save settings**.

## What gets filtered

Edit each site's policy in its tab. Both use the same default: flag AI/Bitcoin
doom, clearly exaggerated claims, US politics, commercial advertisements, and
posts from mainstream media sources. Media-only tweets are skipped, and Reddit
images are not inspected.
The default has no vote-score rule or subreddit restriction.
Unknown or hidden vote scores are sent as `null`, not zero.
Above the policy editor, **State sent to Jev** shows an example JSON state.

Venice answers one question, `flagged`, with a probability. A post is flagged
when that probability **exceeds** your threshold (default 50%, configurable from
0–100%). There are no AI categories or competing reasons. These are native
decision-model probabilities, not chat-model confidence estimates, but they do not guarantee a correct judgment.
Different models will make different mistakes. This extension does not claim the
original project's accuracy or one-cent-per-thousand-posts pricing.

There is only one decision path: Jev evaluates the post and vote score together
against your policy. There is no separate vote rule, toggle or local fallback.
Feed posts from all subreddits are sent to Jev, including subreddits the policy
tells it to keep. There is no local subreddit allowlist; broadening scope in the
policy needs no other setting.

Flagged posts are always removed from the feed, without a placeholder or Show
button. They remain accessible through Review. Posts you deliberately open are
never filtered; comments, images, videos and linked articles are not classified.
Modern and old Reddit markup are supported, but future markup changes may require
updating the adapters in `extension/reddit.js` or `extension/twitter.js`.

### Twitter / X

The **Twitter** tab controls filtering on `x.com` and `twitter.com`.
The global **Enable filtering** toggle controls both sites. Each site's default
threshold is 50%. The Venice key, model, cache and counters are shared.

Each decision receives `state.post` with `text`, `author`, `quotedText` and
`quotedAuthor`. Reposts use the original tweet. Quoted text is separate context,
not necessarily the author's stance. Text is limited to 2,000 characters plus
1,000 quoted characters. Like counts are not sent and do not trigger new requests.
Media-only posts and unfamiliar markup stay visible. Deliberately opened tweets
are exempt; other text posts on the page, including replies, can be filtered.

## Flag statistics

The configuration page shows **Flagged today**, **Scanned today** and **Flag rate**
(flagged ÷ scanned). Counts update live across Reddit and X.

Each post counts once per **local day**, across tabs and reloads, including
cached decisions. Scanned includes kept and flagged posts, not failed requests.
Opening a post, clearing history or clearing the cache does not reset counters.
Counters survive browser restarts; previous lifetime totals remain stored.

Counters and today's post IDs (for deduplication) stay in browser-local storage;
they are not sent to an analytics service.

## Review activity

**Recent activity** keeps the latest 100 reviewed posts, with **Flagged** and
**Kept** labels,
newest first, with titles, visible body previews, the flag probability, policy,
vote score, model and threshold at decision time. Old vote-rule
entries are preserved as **Previous vote rule**, without claiming an AI judgment. Click a title to
open the original post; deliberately opened posts are not filtered.

Entries update live without replacing unsaved settings. Each post is recorded
once per local day, including cached decisions; a changed decision updates its row
and moves it to the top. Previously kept posts appear only when encountered again.
Changing settings does not re-score posts that are no longer in the feed. Entries from the former
category-based filter remain visible and are marked **Previous policy**.
New arrivals animate briefly unless reduced motion is enabled.

Post text and policy snapshots are saved **unencrypted locally**
for this review list; nothing is uploaded just to populate it. **Clear review
history** deletes the list without changing counters, API usage or classification
cache. Posts can enter the cleared list again when encountered after reloading
the feed. Older entries are automatically dropped when the list reaches 100.

## Cost and failures

One `/decisions` request asks one `flagged` question of type `noul` (yes/no
probability) for each uncached post. Requests run concurrently, including within
each feed, with no extension-side concurrency cap. Simultaneous cache misses can
make duplicate requests; completed probabilities are cached locally for up to
3,000 post/model/policy combinations.
Changes to the policy, model, title, body preview, subreddit, vote score or prompt
version produce a new classification. Twitter text, author and quote changes also
produce fresh decisions. Live vote-score changes can therefore cause
additional paid requests. All subreddits can incur inference costs, even when
the policy tells Jev to keep their posts. Changing the threshold reuses probabilities.

Decision models are discovered from Venice's `/models?type=decision` endpoint,
not hardcoded. The picker shows advertised USD input/output prices per million
tokens and the model's privacy label, ordered by input price. Refresh uses the
entered key, or the saved key if the field is blank, to check account availability.
Jev is listed as `jev-latest` with **anonymized** privacy; the upstream provider
can see the post text. No chat models or chat-completion fallback are used.
The Decisions API is beta; availability and behavior may change.

After upgrading, reload the extension and feed tabs. Existing thresholds,
history and totals are preserved; old category, vote-rule, display-mode and
subreddit controls are removed. Unedited default policies migrate to the current
default, which applies across subreddits; custom policies are preserved. If you used a
custom subreddit list, put that scope in your policy. Old judgments are not reused.

There is no extension-side request or spending cap. Actual charges depend on
model pricing, tokens and Venice billing; use Venice-side key limits to control
spending. Daily request/token statistics remain available, including failed
request attempts. Clearing the cache does not reset usage.

Missing credentials, malformed responses and API errors never hide a post on
AI grounds. Failures pause new API requests for at least a minute (longer if
Venice asks); cached decisions still work. Even zero-score posts stay visible without
a successful decision above the threshold. The configuration page shows
the latest API error and today's request/token totals.

## Privacy

Your filtering policy, the title (up to 300 characters), subreddit name, vote score
and up to 500 characters of **visible body preview** are sent directly to Venice. No Reddit cookies, account
details, post IDs, comments or history are sent. URLs can appear in visible text,
but link destinations are not fetched. No analytics or
developer server is involved. Twitter sends visible tweet text, author handles and
quoted text instead of Reddit fields; cookies and credentials are never sent.
Venice and the selected model's privacy policies apply.

The API key is stored **unencrypted in browser-local extension storage**, not
synced, packaged, or exposed to site content scripts. Browser extensions are
not secret vaults: use a dedicated inference key in a trusted browser profile,
set provider-side limits, and revoke it if the profile is compromised. The
configuration page never reads back the saved key; a blank field retains it, and **Forget key**
removes it. Cache keys hash post content and the policy. Separately, the latest 100
reviewed posts are persisted locally, as described above.

## Development

Node.js 20+:

```sh
npm ci
PLAYWRIGHT_HEADLESS=true npm test
npm run build
```

Tests use mocked Venice responses and synthetic Reddit and Twitter DOM fixtures;
they do not need an API key or spend credit. No live model-quality evaluation is
included. Loading the unpacked extension and trying a few posts with your own key
is still necessary to verify your selected model and the live site layouts.

With Chromium installed, `PLAYWRIGHT_HEADLESS=true npm run test:browser` also
loads the actual extension headlessly and checks the configuration tab, saved
settings, responsive themes, bundled fonts, filtering, cache, live updates and
key isolation. Set `CHROMIUM_PATH` if Chromium is not at
`/usr/bin/chromium`. This test also uses mocked inference and no credit.

- `extension/core.js`: filtering criteria, decision request and probability validation.
- `extension/controller.js`: concurrent inference, cache and serialized storage updates.
- `extension/venice.js`: Venice HTTP adapter.
- `extension/background.js`: Manifest V3 service worker and message permissions.
- `extension/content.js`: shared scanning, classification and removal.
- `extension/reddit.js`, `extension/twitter.js`: site-specific DOM extraction.
- `extension/options.*`: full-page settings, model discovery and diagnostics.
- `extension/vendor/`: Quiet Hours' bundled design tokens and fonts, with licenses.

Change the filtering policy in its site tab; saving a new policy automatically uses
fresh cache keys. When changing the request format or decision semantics in code,
increment `PROMPT_VERSION` in `extension/core.js` so old judgments are not reused.

MIT licensed.
