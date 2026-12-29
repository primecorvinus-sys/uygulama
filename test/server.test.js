import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.js';

const image = 'data:image/png;base64,iVBORw0KGgo=';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function withServer(options, run) {
  const server = createAppServer({
    token: 'test-token',
    rateLimit: () => true,
    ...options
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
}

async function postGenerate(baseUrl, body) {
  return fetch(`${baseUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('static page and health endpoint are available', async () => {
  await withServer({}, async baseUrl => {
    const home = await fetch(`${baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /PromptPix/);
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  });
});

test('generates an image through Replicate files and predictions APIs', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/files')) {
      return jsonResponse({ urls: { get: 'https://files.test/input.png' } }, 201);
    }
    if (String(url).includes('/models/')) {
      return jsonResponse({ status: 'succeeded', output: 'https://images.test/output.png' }, 201);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  await withServer({ fetchImpl }, async baseUrl => {
    const response = await postGenerate(baseUrl, { prompt: 'Fotoğrafı sulu boyaya çevir', image });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { imageUrl: 'https://images.test/output.png' });
  });
  const uploadCall = calls.find(call => call.url.endsWith('/files'));
  assert.ok(uploadCall.init.body instanceof FormData);
  const predictionCall = calls.find(call => call.url.includes('/models/'));
  const requestBody = JSON.parse(predictionCall.init.body);
  assert.equal(requestBody.input.prompt, 'Fotoğrafı sulu boyaya çevir');
  assert.equal(requestBody.input.input_image, 'https://files.test/input.png');
  assert.equal(requestBody.input.aspect_ratio, 'match_input_image');
  assert.equal(predictionCall.init.headers.Authorization, 'Bearer test-token');
});

test('polls until an asynchronous prediction succeeds', async () => {
  let statusCalls = 0;
  const fetchImpl = async url => {
    if (String(url).endsWith('/files')) {
      return jsonResponse({ urls: { get: 'https://files.test/input.png' } }, 201);
    }
    if (String(url).includes('/models/')) {
      return jsonResponse({
        status: 'processing',
        urls: { get: 'https://api.replicate.com/v1/predictions/abc' }
      }, 201);
    }
    if (String(url).endsWith('/predictions/abc')) {
      statusCalls += 1;
      return jsonResponse({ status: 'succeeded', output: 'https://images.test/done.png' });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  await withServer({ fetchImpl, pollIntervalMs: 0, predictionTimeoutMs: 1000 }, async baseUrl => {
    const response = await postGenerate(baseUrl, { prompt: 'Arka planı değiştir', image });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { imageUrl: 'https://images.test/done.png' });
  });
  assert.equal(statusCalls, 1);
});

test('validates prompt before calling Replicate', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({});
  };
  await withServer({ fetchImpl }, async baseUrl => {
    const response = await postGenerate(baseUrl, { image });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /prompt/i);
  });
  assert.equal(called, false);
});

test('reports missing server configuration', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({});
  };
  await withServer({ token: '', fetchImpl }, async baseUrl => {
    const response = await postGenerate(baseUrl, { prompt: 'Deneme', image });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /REPLICATE_API_TOKEN/);
  });
  assert.equal(called, false);
});

test('does not expose upstream credentials or error details', async () => {
  const fetchImpl = async () => jsonResponse({ detail: 'invalid credentials' }, 401);
  await withServer({ fetchImpl }, async baseUrl => {
    const response = await postGenerate(baseUrl, { prompt: 'Deneme', image });
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.error, 'Görsel Replicate’a yüklenemedi. Lütfen tekrar deneyin.');
    assert.doesNotMatch(body.error, /invalid credentials/);
  });
});
