# Development

Use Node.js 20+ and the `zip` command. The extension itself has no runtime npm dependencies.

```sh
npm ci
npm test
npm run test:browser
npm run build
```

The build produces `dist/chromium/` for unpacked installation and
`dist/not-on-my-feed-<version>.zip`, ready to upload to the Chrome Web Store.
For local development, load `extension/` directly as an unpacked extension.

GitHub Actions runs tests and a build on pushes to `main` and pull requests.
Successful runs provide the unpacked extension as a downloadable artifact.

The browser smoke test needs Chromium at `/usr/bin/chromium`, or a
`CHROMIUM_PATH` environment variable pointing to it. Tests use mocked Venice
responses and synthetic site markup; no API key or paid inference is needed.
They do not establish model accuracy or compatibility with every live feed.

## Finding your way

- `extension/core.js`: defaults, normalized post data and decision requests.
- `extension/controller.js`: inference, cache, counters and review history.
- `extension/reddit.js` / `extension/twitter.js`: site-specific extraction.
- `extension/content.js`: feed scanning and hiding posts.
- `extension/options.*`: settings and Review.

When changing request semantics, increment `PROMPT_VERSION` in
`extension/core.js` to avoid reusing incompatible cached decisions.

Reload the extension and feed tabs after code changes; refresh the options page
for UI changes. Bundled third-party assets retain their licenses under
`extension/vendor/`.
