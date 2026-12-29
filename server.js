import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const defaultModel = 'black-forest-labs/flux-kontext-pro';
const maxBodyBytes = 12 * 1024 * 1024;
const maxImageBytes = 8 * 1024 * 1024;
const allowedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const staticFiles = new Map([
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      throw new HttpError(413, 'Gönderilen veri çok büyük. Görsel 8 MB’den küçük olmalıdır.');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Geçerli JSON gönderin.');
  }
}

function parseImage(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw new HttpError(400, 'Lütfen bir görsel yükleyin.');
  }
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || !allowedImageTypes.has(match[1])) {
    throw new HttpError(400, 'Desteklenen bir görsel yükleyin: JPG, PNG, WebP veya GIF.');
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > maxImageBytes) {
    throw new HttpError(400, 'Görsel boyutu 8 MB’den küçük olmalıdır.');
  }
  const extension = match[1] === 'image/jpeg' ? 'jpg' : match[1].split('/')[1];
  return {
    blob: new Blob([buffer], { type: match[1] }),
    extension
  };
}

function createRateLimiter({ max = 5, windowMs = 10 * 60 * 1000 } = {}) {
  const hits = new Map();
  return key => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(timestamp => now - timestamp < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

async function replicateFetch(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, options);
  } catch {
    throw new HttpError(502, 'Görsel servisine bağlanılamadı. Lütfen tekrar deneyin.');
  }
}

async function uploadImage(fetchImpl, baseUrl, token, dataUrl) {
  const { blob, extension } = parseImage(dataUrl);
  const form = new FormData();
  form.append('content', blob, `input.${extension}`);
  form.append('title', 'promptpix-input');
  const response = await replicateFetch(fetchImpl, `${baseUrl}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form
  });
  if (!response.ok) {
    throw new HttpError(502, 'Görsel Replicate’a yüklenemedi. Lütfen tekrar deneyin.');
  }
  const file = await response.json();
  const inputImage = file.urls?.get;
  if (typeof inputImage !== 'string' || !inputImage) {
    throw new HttpError(502, 'Görsel servisi geçersiz yanıt verdi.');
  }
  return inputImage;
}

async function generateImage({ fetchImpl, baseUrl, token, model, prompt, image, predictionTimeoutMs, pollIntervalMs }) {
  const inputImage = await uploadImage(fetchImpl, baseUrl, token, image);
  const response = await replicateFetch(fetchImpl, `${baseUrl}/models/${model}/predictions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Prefer: 'wait'
    },
    body: JSON.stringify({
      input: {
        prompt,
        input_image: inputImage,
        aspect_ratio: 'match_input_image',
        output_format: 'png',
        safety_tolerance: 2,
        prompt_upsampling: false
      }
    })
  });
  if (!response.ok) {
    throw new HttpError(502, 'Görsel üretilemedi. Lütfen tekrar deneyin.');
  }
  let prediction = await response.json();
  const deadline = Date.now() + predictionTimeoutMs;
  while (!['succeeded', 'failed', 'canceled'].includes(prediction.status)) {
    if (typeof prediction.urls?.get !== 'string') {
      throw new HttpError(502, 'Görsel servisi geçersiz yanıt verdi.');
    }
    if (Date.now() >= deadline) {
      throw new HttpError(504, 'Görsel işleme zaman aşımına uğradı. Lütfen tekrar deneyin.');
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
    const statusResponse = await replicateFetch(fetchImpl, prediction.urls.get, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!statusResponse.ok) {
      throw new HttpError(502, 'Görsel durumu alınamadı.');
    }
    prediction = await statusResponse.json();
  }
  if (prediction.status !== 'succeeded') {
    throw new HttpError(502, prediction.error || 'Görsel üretilemedi. Lütfen tekrar deneyin.');
  }
  const output = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
  if (typeof output !== 'string' || !output) {
    throw new HttpError(502, 'Görsel servisi çıktı vermedi.');
  }
  return output;
}

export function createAppServer(options = {}) {
  const token = options.token ?? process.env.REPLICATE_API_TOKEN ?? '';
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = (options.baseUrl ?? 'https://api.replicate.com/v1').replace(/\/+$/, '');
  const model = options.model ?? defaultModel;
  const predictionTimeoutMs = options.predictionTimeoutMs ?? 55_000;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const rateLimit = options.rateLimit ?? createRateLimiter();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/generate') {
        if (!token) {
          throw new HttpError(503, 'Sunucu yapılandırılmamış: REPLICATE_API_TOKEN eksik.');
        }
        if (!rateLimit(req.socket.remoteAddress || 'unknown')) {
          throw new HttpError(429, 'Çok fazla deneme. Lütfen birkaç dakika sonra tekrar deneyin.');
        }
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          throw new HttpError(415, 'Lütfen JSON gönderin.');
        }
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, 'Geçerli bir istek gönderin.');
        }
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt) {
          throw new HttpError(400, 'Lütfen bir prompt yazın.');
        }
        if (prompt.length > 1000) {
          throw new HttpError(400, 'Prompt 1000 karakterden uzun olamaz.');
        }
        const imageUrl = await generateImage({
          fetchImpl,
          baseUrl,
          token,
          model,
          prompt,
          image: body.image,
          predictionTimeoutMs,
          pollIntervalMs
        });
        return sendJson(res, 200, { imageUrl });
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
        const staticFile = staticFiles.get(pathname);
        if (staticFile) {
          const content = await readFile(path.join(publicDir, staticFile.file));
          res.writeHead(200, {
            'Content-Type': staticFile.type,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff'
          });
          res.end(req.method === 'HEAD' ? undefined : content);
          return;
        }
      }
      throw new HttpError(404, 'Bulunamadı.');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, status, {
        error: status === 500 ? 'Beklenmeyen bir hata oluştu.' : error.message
      });
    }
  });
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  createAppServer().listen(port, '0.0.0.0', () => {
    console.log(`PromptPix listening on http://localhost:${port}`);
  });
}
