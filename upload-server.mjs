import express from 'express';
import Busboy from 'busboy';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const app = express();
const PORT = Number(process.env.PORT || 10000);
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'gomesbarbosaraully@gmail.com').toLowerCase();
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const OWNER = process.env.GITHUB_OWNER || 'raullygomesbarbosa2-lgtm';
const REPO = process.env.GITHUB_REPO || 'byte-vortex-loja-publica';
const MAX_BYTES = 1024 * 1024 * 1024;
const allowedOrigins = new Set(['https://raullygomesbarbosa2-lgtm.github.io']);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin || allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.get('/health', (_req, res) => res.json({ ok: true, service: 'byte-vortex-game-upload' }));

async function isAdmin(req) {
  if (!FIREBASE_API_KEY) throw new Error('Firebase key is not configured');
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: header.slice(7) }),
  });
  if (!response.ok) return false;
  const result = await response.json();
  const user = result.users?.[0];
  return Boolean(user?.emailVerified && String(user.email || '').toLowerCase() === ADMIN_EMAIL);
}
function ghHeaders(extra = {}) {
  return { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...extra };
}
async function ghJson(url, options = {}) {
  const r = await fetch(url, { ...options, headers: ghHeaders(options.headers || {}) });
  const text = await r.text(); let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!r.ok) throw new Error(data.message || `GitHub ${r.status}`);
  return data;
}
function cleanMedia(name) {
  const value = path.basename(String(name || '')).normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
  return /\.(mp3|mp4)$/i.test(value) ? value : '';
}
function sizeText(n) { return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`; }

app.post('/api/upload', async (req, res) => {
  let ok = false;
  try { ok = await isAdmin(req); } catch (e) { console.error('auth check', e.message); return res.status(503).json({ error: 'Não consegui validar sua conta agora. Tente novamente.' }); }
  if (!ok) return res.status(403).json({ error: 'Entre com a conta administradora verificada para enviar mídia.' });
  if (!GITHUB_TOKEN) return res.status(503).json({ error: 'O armazenamento seguro ainda não está configurado.' });
  if (!String(req.headers['content-type'] || '').includes('multipart/form-data')) return res.status(415).json({ error: 'Use o botão para selecionar o APK.' });

  let tempPath = '', originalName = '', bytes = 0, tooLarge = false, kind = 'game', gotFile = false;
  const bb = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_BYTES, fields: 2 } });
  let fileDone = Promise.resolve();
  bb.on('field', (name, value) => { if (name === 'kind') kind = String(value || 'game'); });
  bb.on('file', (field, stream, info) => {
    gotFile = true;
    if (field !== 'file') { stream.resume(); return; }
    const rawName = path.basename(String(info.filename || ''));
    const ext = path.extname(rawName).toLowerCase();
    if (kind === 'cover' && ['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
      originalName = rawName.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
    } else originalName = cleanMedia(rawName);
    tempPath = path.join(os.tmpdir(), `bv-${crypto.randomUUID()}${path.extname(originalName || '.apk')}`);
    const out = fs.createWriteStream(tempPath, { flags: 'wx' });
    stream.on('data', chunk => { bytes += chunk.length; });
    stream.on('limit', () => { tooLarge = true; });
    fileDone = new Promise((resolve, reject) => {
      stream.on('error', reject); out.on('error', reject); out.on('finish', resolve);
    });
    stream.pipe(out);
  });
  bb.on('error', () => { if (tempPath) fs.promises.unlink(tempPath).catch(() => {}); if (!res.headersSent) res.status(400).json({ error: 'Não consegui ler o arquivo escolhido.' }); });
  bb.on('finish', async () => {
    try {
      await fileDone;
      if (!gotFile || !tempPath) return res.status(400).json({ error: 'Selecione um arquivo MP3 ou MP4.' });
      if (tooLarge || bytes > MAX_BYTES) return res.status(413).json({ error: 'O arquivo passa do limite de 1 GB.' });
      if (!originalName || bytes < 1) return res.status(400).json({ error: 'Escolha um arquivo .mp3 ou .mp4 válido.' });
      if (kind === 'cover' && bytes > 15 * 1024 * 1024) return res.status(413).json({ error: 'A imagem de capa deve ter no máximo 15 MB.' });
      const tag = `store-upload-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const release = await ghJson(`https://api.github.com/repos/${OWNER}/${REPO}/releases`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag_name: tag, name: `${kind === 'cover' ? 'Capa' : 'Mídia musical'} — ${originalName}`, body: 'Arquivo enviado pelo painel BYTE VORTEX MUSIC.', draft: false, prerelease: false }),
      });
      const assetName = `${crypto.randomUUID().slice(0, 8)}-${originalName}`;
      let contentType = ({ '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' })[path.extname(originalName).toLowerCase()] || 'application/octet-stream';
      if (kind === 'cover') contentType = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(originalName).toLowerCase()] || 'application/octet-stream';
      const stream = fs.createReadStream(tempPath);
      const uploaded = await fetch(`https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, {
        method: 'POST', headers: ghHeaders({ 'Content-Type': contentType, 'Content-Length': String(bytes) }), body: stream, duplex: 'half',
      });
      const text = await uploaded.text(); let asset = {};
      try { asset = text ? JSON.parse(text) : {}; } catch {}
      if (!uploaded.ok || !asset.browser_download_url) {
        console.error('asset upload error', uploaded.status, text.slice(0, 400));
        return res.status(502).json({ error: 'Não consegui terminar de publicar o arquivo. Tente novamente.' });
      }
      return res.json({ url: asset.browser_download_url, fileName: originalName, sizeFormatted: sizeText(bytes) });
    } catch (e) {
      console.error('upload failed', e.message);
      return res.status(502).json({ error: 'Falha ao guardar o arquivo MP3/MP4. Confira a internet e tente novamente.' });
    } finally { if (tempPath) fs.promises.unlink(tempPath).catch(() => {}); }
  });
  req.pipe(bb);
});
app.listen(PORT, '0.0.0.0', () => console.log(`upload API listening on ${PORT}`));
