# Venice Bubble

A Chrome / Brave extension that filters Reddit using your own written policy.
The default policy applies across subreddits, flagging posts at 0 votes or fewer,
negative AI posts and smug posts or posts centred on AI opponents. Inspired by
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
6. Open or reload Reddit. Inspect removed posts in **Review** to check the model's judgment.

Already-open Reddit tabs need one reload after installation or an extension update.
Settings changes then apply automatically to open tabs. To distribute a clean
unpacked build, run `npm run build` and use `dist/chromium/`.

The configuration page uses the same card layout, green accents, bundled Open Sans
and automatic light/dark theme as Quiet Hours. It opens in a full browser tab,
not a toolbar popup; right-click the extension and choose **Options** to open it
as well. Reopening configuration focuses the existing tab. No local server is needed.

**Review** opens by default, with compact counters and expandable
post rows. **Reddit** contains the state reference, filtering policy and threshold.
**Settings** contains the enable toggle and Venice connection; advanced
diagnostics and privacy details stay collapsed until needed. A sticky save bar
appears only for unsaved changes. Switching tabs preserves edits; **Discard changes**
restores saved settings. Review history clearing is under **More actions**.
Settings use the [BTCPay toggle component](https://design.btcpayserver.org/components/toggle/)
with locally bundled styling; changes still require **Save settings**.

## What gets filtered

Write what to flag, what to keep and which subreddits to target in
**Reddit → Filtering policy**. The default applies across subreddits and tells
Jev to flag a known vote score of 0 or less, regardless of content.
For other posts, it flags negativity, smugness and posts mainly about AI opponents,
while keeping neutral news, research, sincere questions and practical problems.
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
updating `read()` in `extension/content.js`.

## Flag statistics

The configuration page shows today's and all-time flag counts. Counts update
live; totals from earlier versions are preserved.

Each post counts once per **local day**, across tabs and reloads, including
cached decisions. All-time flags sum daily counts, so the same post can count
again on another day. Opening a post or clearing the classification cache
does not subtract flags. Counters survive browser restarts.

Counters and today's post IDs (for deduplication) stay in browser-local storage;
they are not sent to an analytics service.

## Review activity

**Recent activity** keeps the latest 100 reviewed posts, with **Flagged** and
**Kept** labels,
newest first, with titles, visible body previews, the flag probability, policy,
vote score, model and threshold at decision time. Old vote-rule
entries are preserved as **Previous vote rule**, without claiming an AI judgment. Click a title to
open the original Reddit post; deliberately opened posts are not filtered.

Entries update live without replacing unsaved settings. Each post is recorded
once per local day, including cached decisions; a changed decision updates its row
and moves it to the top. Previously kept posts appear only when encountered again.
Changing settings does not re-score posts that are no longer in the feed. Entries from the former
category-based filter remain visible and are marked **Previous policy**.
New arrivals animate briefly unless reduced motion is enabled.

Titles and up to 500 characters of preview text are saved **unencrypted locally**
for this review list; nothing is uploaded just to populate it. **Clear review
history** deletes the list without changing counters, API usage or classification
cache. Posts can enter the cleared list again when encountered after reloading
Reddit. Older entries are automatically dropped when the list reaches 100.

## Cost and failures

One `/decisions` request asks one `flagged` question of type `noul` (yes/no
probability) for each uncached post. Requests are serialized across tabs;
probabilities are cached locally for up to 3,000 post/model/policy combinations.
Changes to the policy, model, title, body preview, subreddit, vote score or prompt
version produce a new classification. Live vote-score changes can therefore cause
additional paid requests. All subreddits can incur inference costs, even when
the policy tells Jev to keep their posts. Changing the threshold reuses probabilities.

Decision models are discovered from Venice's `/models?type=decision` endpoint,
not hardcoded. The picker shows advertised USD input/output prices per million
tokens and the model's privacy label, ordered by input price. Refresh uses the
entered key, or the saved key if the field is blank, to check account availability.
Jev is listed as `jev-latest` with **anonymized** privacy; the upstream provider
can see the post text. No chat models or chat-completion fallback are used.
The Decisions API is beta; availability and behavior may change.

After upgrading, reload the extension and Reddit tabs. Existing thresholds,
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
developer server is involved. Venice and the selected model's privacy policies apply.

The API key is stored **unencrypted in browser-local extension storage**, not
synced, packaged, or exposed to Reddit content scripts. Browser extensions are
not secret vaults: use a dedicated inference key in a trusted browser profile,
set provider-side limits, and revoke it if the profile is compromised. The
configuration page never reads back the saved key; a blank field retains it, and **Forget key**
removes it. Cache keys hash post content and the policy. Separately, the latest 100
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

Change the filtering policy in Reddit; saving a new policy automatically uses
fresh cache keys. When changing the request format or decision semantics in code,
increment `PROMPT_VERSION` in `extension/core.js` so old judgments are not reused.

MIT licensed.
