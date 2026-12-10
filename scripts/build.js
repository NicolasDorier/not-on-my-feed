import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const source = new URL("../extension/", import.meta.url);
const destination = new URL("../dist/chromium/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", source)));
const archive = new URL(`../dist/not-on-my-feed-${manifest.version}.zip`, import.meta.url);
await mkdir(destination, { recursive: true });
// Explicit list prevents accidentally packaging tests, dependencies or secrets.
const files = [
  "manifest.json", "background.js", "controller.js", "core.js", "venice.js",
  "reddit.js", "x.js", "content.js", "content.css", "options.html", "options.js", "options.css", "vendor", "icons"
];
for (const file of files) await cp(new URL(file, source), new URL(file, destination), { recursive: true });
// Remove files from the previous popup-based build, without touching other output.
for (const file of ["popup.html", "popup.js", "popup.css", "twitter.js"]) await rm(new URL(file, destination), { force: true });
// Recreate rather than update the archive so removed files cannot survive a rebuild.
await rm(archive, { force: true });
execFileSync("zip", ["-q", "-r", fileURLToPath(archive), ...files], {
  cwd: fileURLToPath(destination),
  stdio: "inherit"
});
console.log(`${manifest.name} ${manifest.version}: load unpacked from ${fileURLToPath(destination)}`);
console.log(`Chrome Web Store upload: ${fileURLToPath(archive)}`);
