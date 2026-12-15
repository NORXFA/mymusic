const CACHE_NAME = 'norxfa-pwa-v11';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

function getTrackFromIDB(trackId) {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open('MyMusicOfflineDB', 2);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tracks')) {
        resolve(null);
        return;
      }
      const tx = db.transaction('tracks', 'readonly');
      const getReq = tx.objectStore('tracks').get(Number(trackId));
      getReq.onsuccess = () => resolve(getReq.result || null);
      getReq.onerror = () => reject(getReq.error);
    };
    req.onerror = () => reject(req.error);
  });
}

async function serveLocalAudio(request, trackId) {
  try {
    const track = await getTrackFromIDB(trackId);
    if (!track || !track.blob) {
      return new Response('Track not found', { status: 404 });
    }

    const mime = track.mimeType || (track.blob && track.blob.type) || 'audio/mp4';
    const blob = track.blob instanceof Blob ? track.blob : new Blob([track.blob], { type: mime });
    const total = blob.size;
    const rangeHeader = request.headers.get('Range');

    if (rangeHeader) {
      const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
      if (match) {
        let start = match[1] ? parseInt(match[1], 10) : 0;
        let end = match[2] ? parseInt(match[2], 10) : total - 1;
        if (!match[1] && match[2]) {
          start = Math.max(0, total - parseInt(match[2], 10));
          end = total - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || start > end) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` }
          });
        }
        end = Math.min(end, total - 1);
        const chunk = blob.slice(start, end + 1, mime);
        return new Response(chunk, {
          status: 206,
          statusText: 'Partial Content',
          headers: {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(end - start + 1),
            'Cache-Control': 'private, max-age=3600'
          }
        });
      }
    }

    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Cache-Control': 'private, max-age=3600'
      }
    });
  } catch (err) {
    return new Response('Audio stream error', { status: 500 });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (url.pathname.includes('/local-audio/')) {
    const parts = url.pathname.split('/local-audio/');
    const trackId = parts[parts.length - 1].replace(/[^0-9]/g, '');
    if (trackId) {
      event.respondWith(serveLocalAudio(req, trackId));
      return;
    }
  }

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') return caches.match('./index.html');
        })
      )
  );
});
