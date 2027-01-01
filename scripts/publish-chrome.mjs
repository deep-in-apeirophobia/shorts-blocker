// Uploads a ZIP to an existing Chrome Web Store item and submits it for review,
// using the Chrome Web Store API v2 and a service account key.
// https://developer.chrome.com/docs/webstore/api
// https://developer.chrome.com/docs/webstore/service-accounts
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const apiRoot = 'https://chromewebstore.googleapis.com';
const scope = 'https://www.googleapis.com/auth/chromewebstore';

const base64url = (value) => Buffer.from(value).toString('base64url');

// A signed JWT the service account exchanges for an access token.
export function createAssertion(key, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({
    iss: key.client_email,
    scope,
    aud: key.token_uri ?? 'https://oauth2.googleapis.com/token',
    iat: nowSeconds,
    exp: nowSeconds + 600,
  }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key, 'base64url');
  return `${header}.${claims}.${signature}`;
}

async function readJson(response, action) {
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!response.ok) {
    const message = body.error?.message ?? body.error_description ?? body.error ?? body.raw;
    throw new Error(`${action} failed (HTTP ${response.status}): ${typeof message === 'string' ? message : JSON.stringify(message)}`);
  }
  return body;
}

export async function getAccessToken(key, fetchImpl = fetch) {
  const response = await fetchImpl(key.token_uri ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createAssertion(key),
    }),
  });
  return (await readJson(response, 'Getting an access token')).access_token;
}

export async function publishToChrome({
  publisherId, extensionId, token, zip,
  fetchImpl = fetch, pollIntervalMs = 5000, maxPolls = 60, log = console.log,
}) {
  const item = `publishers/${publisherId}/items/${extensionId}`;
  const auth = { Authorization: `Bearer ${token}` };

  const upload = await readJson(await fetchImpl(`${apiRoot}/upload/v2/${item}:upload`, {
    method: 'POST',
    headers: { ...auth, 'X-Goog-Upload-Protocol': 'raw', 'X-Goog-Upload-File-Name': 'extension.zip' },
    body: zip,
  }), 'Upload');

  // Large uploads are processed asynchronously; poll until the store finishes.
  let state = upload.uploadState;
  for (let polls = 0; state === 'IN_PROGRESS' && polls < maxPolls; polls++) {
    log('Upload is still processing…');
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const status = await readJson(await fetchImpl(`${apiRoot}/v2/${item}:fetchStatus`, { headers: auth }), 'Checking upload status');
    state = status.lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') {
    throw new Error(`Upload did not succeed (state: ${state ?? 'unknown'}): ${JSON.stringify(upload)}`);
  }
  log(`Uploaded version ${upload.crxVersion ?? '(unknown)'}`);

  // DEFAULT_PUBLISH submits for review and goes live once review passes.
  const published = await readJson(await fetchImpl(`${apiRoot}/v2/${item}:publish`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
  }), 'Publish');
  log(`Submitted for review: ${JSON.stringify(published)}`);
  return published;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const zipPath = process.argv[2];
  const missing = ['CHROME_SERVICE_ACCOUNT_KEY', 'CHROME_PUBLISHER_ID', 'CHROME_EXTENSION_ID']
    .filter((name) => !process.env[name]);
  if (!zipPath || missing.length) {
    if (!zipPath) console.error('Usage: node scripts/publish-chrome.mjs <extension.zip>');
    if (missing.length) console.error(`Missing environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }
  let key;
  try {
    key = JSON.parse(process.env.CHROME_SERVICE_ACCOUNT_KEY);
  } catch {
    console.error('CHROME_SERVICE_ACCOUNT_KEY is not valid JSON. Paste the whole service account key file.');
    process.exit(1);
  }
  try {
    await publishToChrome({
      publisherId: process.env.CHROME_PUBLISHER_ID,
      extensionId: process.env.CHROME_EXTENSION_ID,
      token: await getAccessToken(key),
      zip: await readFile(zipPath),
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
