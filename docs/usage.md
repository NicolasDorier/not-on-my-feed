# Usage

Click the extension’s toolbar icon to open its settings.

## Write your rules

**Reddit** and **X** each have a policy and threshold. Describe what to
hide and what to keep, then **Save settings**. The API key, model and
**Enable filtering** toggle are shared.

Each post receives a flag probability. Posts above the threshold are removed
without a placeholder. The default threshold is **50%**; increase it to hide
fewer posts. Probabilities are not guarantees, and Jev does not provide written
reasoning.

The example state in the **Test this policy** dialog shows what the model receives:

- **Reddit:** title, visible body preview, subreddit and vote score.
- **X:** post text, author handle and any captured quoted text/author.
  Reposts use the original tweet.

Only captured text is evaluated—not images, videos or linked articles.
A missing body preview does not mean the original post has no body.
The decision model applies subreddit restrictions in your policy; those posts
still require decisions.

## Try a policy before saving

Under **Reddit** or **X**, click **Test this policy** to open a dialog and evaluate
an editable JSON state with your current, possibly unsaved policy. You can also
open it with captured post data using **Try current policy** on an expanded
Review row. Closing the dialog keeps your test state and result.

The result shows the flag probability and outcome using the source tab's threshold.
Each run uses Venice credits, but does not change Review, counters or the
decision cache. Save settings only when you want your edits applied to your feed.

## Review decisions

**Review** shows the latest 100 kept and flagged posts, newest first.
Expand a row to see the probability and policy used, or click its title to open
the original. Deliberately opened posts are not hidden.

**Flagged today**, **Scanned today** and **Flag rate** update live.
Posts with recorded decisions count once per local day across tabs and reloads,
including cached decisions. Failures do not count as scanned.
Clearing review history or the cache does not reset these counters.

## Updates and troubleshooting

Saved settings apply to open feed tabs automatically. After updating extension
files, reload the extension on the browser’s extensions page and reload feed tabs.

If filtering stops, check **Settings** for a missing key or model, and
**Advanced & diagnostics** for the latest API error. Failed requests leave posts
visible and temporarily pause new requests.

Reddit/X layout changes can break extraction. Unrecognized posts stay visible;
modern and old Reddit are supported.
