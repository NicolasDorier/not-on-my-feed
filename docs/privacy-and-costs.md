# Privacy and costs

## What is sent

Your policy and captured post text go directly from the extension to
[Venice](https://venice.ai/):

- **Reddit:** title, body preview, subreddit and vote score.
- **X:** text, author handle, quoted text and quoted author.

Images, videos, site cookies and site account credentials are not sent.
Links may appear in captured text, but their destinations are not fetched.
Your Venice key authenticates requests to Venice.

There is no developer server or analytics service.
Venice and the selected model provider’s privacy policies apply; check the
model’s privacy label rather than assuming all models offer the same privacy.

## What stays in your browser

Your API key, settings, cached decisions, counters and latest 100 reviewed posts
are stored locally, not synced. The key and review history are **unencrypted**.
Use a dedicated inference key in a trusted browser profile.

**Forget key** removes the saved key. **Clear review history** deletes the review
list; **Clear classification cache** removes cached decisions. These are separate
actions and do not reset usage or daily counters.

## What costs money

Each uncached post uses a paid Venice decision request. Completed probabilities
are cached; changing only the threshold reuses them. Changes to the policy,
model or captured post content—including Reddit vote scores—can trigger new requests.

Requests run concurrently. Simultaneous encounters with an uncached post can
produce duplicate paid requests.

**There is no extension-side spending cap.** Set limits on your Venice key and
check current model pricing in the selector and your Venice account. Request and
reported-token totals are available under **Advanced & diagnostics**; they are
not a billing statement.
