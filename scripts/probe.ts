/**
 * Metadata probe — fills data/metadata.json WITHOUT an API key, using only the official YouTube IFrame Player.
 *
 *   npm run grade:probe            → open http://127.0.0.1:5199 and press "Start" (?workers=4&max=30 to go faster)
 *   npm run grade:probe -- --all   → re-check everything (default: only ids missing or older than 30 days)
 *
 * The page cues each playlist in a visible, muted player to read its video ids (player.getPlaylist()), then cues each
 * video to read its duration and title (getDuration / getVideoData). Unplayable videos (errors 100/101/150) are stored
 * with ok=false. Results are saved incrementally, so the probe can be stopped and resumed.
 *
 * Prefer `npm run grade:sync` (YouTube Data API) once you have a key: it also checks region and age restrictions.
 */
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelFileSchema, metadataSchema, type Metadata } from './schema';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const META = join(ROOT, 'data', 'metadata.json');
const PAGE = join(ROOT, 'scripts', 'probe.html');
const PORT = Number(process.env.PROBE_PORT ?? 5199);
const ALL = process.argv.includes('--all');
const MAX_AGE = 30 * 86_400_000;

function readMeta(): Metadata {
  if (!existsSync(META)) return { generatedAt: new Date(0).toISOString(), playlists: {}, videos: {} };
  return metadataSchema.parse(JSON.parse(readFileSync(META, 'utf8')));
}

function sources() {
  const dir = join(ROOT, 'data', 'channels');
  const playlists = new Set<string>();
  const videos = new Set<string>();
  const live = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const parsed = channelFileSchema.safeParse(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    if (!parsed.success) {
      console.warn(`skip ${f}: invalid`);
      continue;
    }
    for (const p of Object.values(parsed.data.programs)) {
      for (const s of p.sources) {
        if (s.type === 'playlist') playlists.add(s.id);
        else if (s.type === 'live') live.add(s.id);
        else videos.add(s.id);
      }
    }
  }
  const meta = readMeta();
  const fresh = (checkedAt?: string) => !ALL && !!checkedAt && Date.now() - Date.parse(checkedAt) < MAX_AGE;
  return {
    playlists: [...playlists].filter((id) => !fresh(meta.playlists[id]?.checkedAt)),
    knownPlaylistVideos: Object.fromEntries([...playlists].map((id) => [id, meta.playlists[id]?.videoIds ?? []])),
    videos: [...videos, ...live],
    live: [...live],
    fresh: Object.entries(meta.videos)
      .filter(([, v]) => fresh(v.checkedAt))
      .map(([id]) => id),
  };
}

interface SavePayload {
  playlists?: Record<string, { videoIds: string[]; title?: string }>;
  videos?: Record<string, { title: string; duration: number; live?: boolean; channelTitle?: string; ok: boolean; reason?: string }>;
}

function save(body: SavePayload): number {
  const meta = readMeta();
  const now = new Date().toISOString();
  for (const [id, p] of Object.entries(body.playlists ?? {})) {
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(id)) continue;
    meta.playlists[id] = { title: p.title, videoIds: p.videoIds.filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v)), checkedAt: now };
  }
  for (const [id, v] of Object.entries(body.videos ?? {})) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    const prev = meta.videos[id];
    meta.videos[id] = {
      title: String(v.title || prev?.title || id).slice(0, 200),
      duration: Math.max(0, Math.round(Number(v.duration) || 0)),
      live: v.live || undefined,
      channelTitle: v.channelTitle ? String(v.channelTitle).slice(0, 120) : prev?.channelTitle,
      ok: !!v.ok,
      reason: v.reason,
      madeForKids: prev?.madeForKids,
      checkedAt: now,
    };
  }
  meta.generatedAt = now;
  // Stable, diff-friendly output.
  const sorted: Metadata = {
    generatedAt: meta.generatedAt,
    playlists: Object.fromEntries(Object.entries(meta.playlists).sort(([a], [b]) => a.localeCompare(b))),
    videos: Object.fromEntries(Object.entries(meta.videos).sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(META, JSON.stringify(sorted, null, 1) + '\n');
  return Object.keys(sorted.videos).length;
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'strict-origin-when-cross-origin' });
    res.end(readFileSync(PAGE));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/sources') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(sources()));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/save') {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      try {
        const total = save(JSON.parse(raw) as SavePayload);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, total }));
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
      }
    });
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Probe ready: http://127.0.0.1:${PORT}  (Ctrl+C to stop)`);
});
