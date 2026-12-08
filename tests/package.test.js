import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { promisify } from "node:util";

import { manifestFiles } from "../scripts/package.mjs";

const root = new URL("../", import.meta.url);

test("lists icons, popup, and scripts referenced by a manifest", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  const files = manifestFiles(manifest);
  for (const size of [16, 32, 48, 64, 96, 128, 256]) {
    assert.ok(files.includes(`icons/icon-${size}.png`), `icon-${size}`);
  }
  assert.ok(files.includes("popup.html"));
  assert.ok(files.includes("background.js"));
  assert.ok(files.includes("content.js"));
});

test("accepts a single-path action icon", () => {
  assert.deepEqual(
    manifestFiles({ action: { default_icon: "icons/icon-32.png" } }),
    ["icons/icon-32.png"],
  );
});

test("packages every file each browser manifest references, including icons", async () => {
  await promisify(execFile)(process.execPath, ["scripts/package.mjs"], { cwd: root });
  for (const browser of ["firefox", "chromium"]) {
    const target = new URL(`dist/${browser}/`, root);
    const manifest = JSON.parse(await readFile(new URL("manifest.json", target), "utf8"));
    assert.ok(Object.keys(manifest.icons).length > 0, `${browser} manifest declares icons`);
    for (const file of manifestFiles(manifest)) {
      await access(new URL(file, target));
    }
  }
});
