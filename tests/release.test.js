import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { versionFiles, versionMismatches } from "../scripts/check-version.mjs";
import { createAssertion, getAccessToken, publishToChrome } from "../scripts/publish-chrome.mjs";

const root = new URL("../", import.meta.url);

test("accepts a tag that matches every version", () => {
  assert.deepEqual(versionMismatches("v1.2.3", { "manifest.json": "1.2.3", "package.json": "1.2.3" }), []);
});

test("reports each file whose version differs from the tag", () => {
  const problems = versionMismatches("v1.2.4", { "manifest.json": "1.2.4", "manifest.chromium.json": "1.2.3" });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /manifest\.chromium\.json has version 1\.2\.3/);
});

test("the checked-in manifests and package.json agree on one version", async () => {
  const versions = await Promise.all(versionFiles.map(async (file) =>
    JSON.parse(await readFile(new URL(file, root), "utf8")).version));
  assert.equal(new Set(versions).size, 1, versions.join(", "));
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = {
  client_email: "publisher@example.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  token_uri: "https://oauth2.googleapis.com/token",
};

test("signs a JWT assertion for the Chrome Web Store scope", () => {
  const jwt = createAssertion(key, 1000);
  const [header, claims, signature] = jwt.split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url"));
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url")), {
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/chromewebstore",
    aud: key.token_uri,
    iat: 1000,
    exp: 1600,
  });
});

test("exchanges the assertion for an access token", async () => {
  let sent;
  const token = await getAccessToken(key, async (url, init) => {
    sent = { url, body: new URLSearchParams(init.body) };
    return new Response(JSON.stringify({ access_token: "abc" }));
  });
  assert.equal(token, "abc");
  assert.equal(sent.url, key.token_uri);
  assert.equal(sent.body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
});

function fakeStore(responses) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const [status, body] = responses.shift();
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

const item = "https://chromewebstore.googleapis.com/v2/publishers/pub/items/ext";
const options = { publisherId: "pub", extensionId: "ext", token: "tok", zip: Buffer.from("zip"), pollIntervalMs: 0, log() {} };

test("uploads, waits for processing, then submits for review", async () => {
  const { calls, fetchImpl } = fakeStore([
    [200, { uploadState: "IN_PROGRESS", crxVersion: "1.0.1" }],
    [200, { lastAsyncUploadState: "SUCCEEDED" }],
    [200, { state: "PENDING_REVIEW" }],
  ]);
  const result = await publishToChrome({ ...options, fetchImpl });
  assert.deepEqual(result, { state: "PENDING_REVIEW" });
  assert.deepEqual(calls.map((call) => call.url), [
    "https://chromewebstore.googleapis.com/upload/v2/publishers/pub/items/ext:upload",
    `${item}:fetchStatus`,
    `${item}:publish`,
  ]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(calls[2].init.body), { publishType: "DEFAULT_PUBLISH" });
});

test("does not publish when the upload fails", async () => {
  const { calls, fetchImpl } = fakeStore([[200, { uploadState: "FAILED", itemError: [{ error_detail: "bad version" }] }]]);
  await assert.rejects(publishToChrome({ ...options, fetchImpl }), /state: FAILED.*bad version/);
  assert.equal(calls.length, 1);
});

test("surfaces the API's error message", async () => {
  const { fetchImpl } = fakeStore([[403, { error: { code: 403, message: "The caller does not have permission" } }]]);
  await assert.rejects(publishToChrome({ ...options, fetchImpl }), /Upload failed \(HTTP 403\): The caller does not have permission/);
});
