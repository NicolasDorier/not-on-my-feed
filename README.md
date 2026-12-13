<p align="center">
  <img src="extension/icons/logo.svg" width="128" height="128" alt="Not on my Feed logo">
</p>

# Not on my Feed

**Your feed, your rules.** A Chrome / Brave extension that hides Reddit and X
posts based on rules you write in plain English.

For example: “Hide US politics and product advertisements. Keep research,
project updates and sincere questions.”

It uses [Venice AI](https://venice.ai/) decision models, including Jev, with
**your own API key**. There’s no middleman server, but Venice inference costs apply.

- Write a different policy for Reddit and X.
- Adjust the filtering threshold.
- Review kept and hidden posts, and open any original post.
- Posts you deliberately open stay visible. API failures leave posts visible.

## Screenshots

| Review decisions | Write your rules | Connect Venice |
| --- | --- | --- |
| [![Review with daily statistics and recent decisions](docs/screenshots/review.png)](docs/screenshots/review.png) | [![Reddit policy editor and filtering threshold](docs/screenshots/reddit-policy.png)](docs/screenshots/reddit-policy.png) | [![Settings with Venice connection and model selection](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

## Get started

1. [Install from the Chrome Web Store](https://chromewebstore.google.com/detail/khegbidchbgeganjfomkggogljliidcf).
2. Click the extension’s toolbar icon, open **Settings**, and enter a
   [Venice inference key](https://venice.ai/settings/api).
3. Click **Refresh models**, choose a decision model, and **Save settings**.
4. Edit your rules in **Reddit** and **X**, then save. Open feed tabs update automatically.

For manual installation, [download and unzip the repository](https://github.com/NicolasDorier/not-on-my-feed/archive/refs/heads/main.zip)
or clone it. Open `chrome://extensions` or `brave://extensions`, enable
**Developer mode**, click **Load unpacked**, and select the `extension/` folder.

The included policy filters AI/Bitcoin doom, exaggerated claims, US politics,
commercial advertisements and mainstream-media posts. Replace it with your own preferences.

## Before you use it

**Post text and your policy are sent to Venice.** Your key and recent review
history are stored unencrypted in your browser profile. Use a dedicated key
with Venice-side spending limits; the extension has no spending cap.

Filtering is text-only and can make mistakes. It does not inspect images,
videos or linked articles, and media-only tweets are skipped.

## More

- [Usage](docs/usage.md): policies, thresholds, Review and updates.
- [Privacy and costs](docs/privacy-and-costs.md): what leaves your browser and what incurs charges.
- [Development](docs/development.md): tests and builds.

## A note from Nicolas

I built this mainly for myself, and I encourage you to copy it and adapt it to
your own needs. Issues and pull requests are welcome as useful feedback, but I
may not be very responsive or get around to reviewing them.

If you distribute a modified version publicly, please give it a different name and logo
to avoid confusion. Additional credits are appreciated, not required.

## Support

If you find this useful, consider [supporting my work with Bitcoin](https://donate.nicolas-dorier.com/).

Inspired by [Lovely Bubbly](https://github.com/deepbreathin/lovely-bubbly),
independently implemented using Venice’s [Decisions API](https://docs.venice.ai/guides/features/decisions).
Licensed under [MIT](LICENSE).
