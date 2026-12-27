// ============================
// 1. IndexedDB Storage Layer
// ============================
const DB_NAME = 'MyMusicOfflineDB';
const DB_VERSION = 2;
const STORE_TRACKS = 'tracks';
const STORE_PLAYS = 'plays';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains(STORE_PLAYS)) {
        db.createObjectStore(STORE_PLAYS, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllTracks() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    const req = tx.objectStore(STORE_TRACKS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function addTrackToDB(track) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const req = tx.objectStore(STORE_TRACKS).add(track);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putTrackToDB(track) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const req = tx.objectStore(STORE_TRACKS).put(track);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function deleteTrackFromDB(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TRACKS, 'readwrite');
    const req = tx.objectStore(STORE_TRACKS).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function recordPlayEvent(track, seconds) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PLAYS, 'readwrite');
    const req = tx.objectStore(STORE_PLAYS).add({
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      seconds: Math.round(seconds || track.duration || 180),
      playedAt: Date.now()
    });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function getAllPlays() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PLAYS, 'readonly');
    const req = tx.objectStore(STORE_PLAYS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// ============================
// 2. Metadata Parsers (MP3 + M4A + FLAC)
// ============================
function inferMimeType(file) {
  if (file.type && file.type.startsWith('audio/')) {
    return file.type === 'audio/x-m4a' ? 'audio/mp4' : file.type;
  }
  const ext = (file.name || '').split('.').pop().toLowerCase();
  const map = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    aac: 'audio/aac',
    wav: 'audio/wav',
    flac: 'audio/flac',
    ogg: 'audio/ogg'
  };
  return map[ext] || 'audio/mpeg';
}

function parseFilenameMeta(filename) {
  const clean = (filename || 'Unknown').replace(/\.[^/.]+$/, '').trim();
  const parts = clean.split(' - ');
  if (parts.length >= 2) {
    return {
      artist: parts[0].trim(),
      title: parts.slice(1).join(' - ').trim()
    };
  }
  return { artist: 'Nhạc Offline', title: clean };
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function decodeTextFrame(bytes) {
  if (!bytes || bytes.length < 2) return '';
  const enc = bytes[0];
  const payload = bytes.slice(1);
  try {
    if (enc === 0) return new TextDecoder('iso-8859-1').decode(payload).replace(/\0/g, '').trim();
    if (enc === 1) return new TextDecoder('utf-16').decode(payload).replace(/\0/g, '').trim();
    if (enc === 2) return new TextDecoder('utf-16be').decode(payload).replace(/\0/g, '').trim();
    if (enc === 3) return new TextDecoder('utf-8').decode(payload).replace(/\0/g, '').trim();
  } catch (_) {}
  return '';
}

async function parseID3v2(blob, meta) {
  try {
    const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return false;

    const version = head[3];
    const tagSize =
      ((head[6] & 0x7f) << 21) |
      ((head[7] & 0x7f) << 14) |
      ((head[8] & 0x7f) << 7) |
      (head[9] & 0x7f);

    const readLimit = Math.min(tagSize + 10, 1024 * 1024 * 3);
    const buf = new Uint8Array(await blob.slice(10, readLimit).arrayBuffer());
    let offset = 0;

    while (offset + 10 < buf.length) {
      const frameId = String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;

      const frameSize =
        version === 4
          ? ((buf[offset + 4] & 0x7f) << 21) |
            ((buf[offset + 5] & 0x7f) << 14) |
            ((buf[offset + 6] & 0x7f) << 7) |
            (buf[offset + 7] & 0x7f)
          : (buf[offset + 4] << 24) |
            (buf[offset + 5] << 16) |
            (buf[offset + 6] << 8) |
            buf[offset + 7];

      offset += 10;
      if (frameSize <= 0 || offset + frameSize > buf.length) break;

      const data = buf.slice(offset, offset + frameSize);
      if (frameId === 'TIT2') {
        const val = decodeTextFrame(data);
        if (val) meta.title = val;
      } else if (frameId === 'TPE1') {
        const val = decodeTextFrame(data);
        if (val) meta.artist = val;
      } else if (frameId === 'TALB') {
        const val = decodeTextFrame(data);
        if (val) meta.album = val;
      } else if (frameId === 'USLT' && !meta.lyricsText && data.length > 4) {
        const enc = data[0];
        let p = 4;
        if (enc === 1 || enc === 2) {
          while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p += 2;
          p += 2;
        } else {
          while (p < data.length && data[p] !== 0) p++;
          p += 1;
        }
        if (p < data.length) {
          const textBytes = new Uint8Array(1 + (data.length - p));
          textBytes[0] = enc;
          textBytes.set(data.slice(p), 1);
          const lyr = decodeTextFrame(textBytes);
          if (lyr) meta.lyricsText = lyr;
        }
      } else if (frameId === 'APIC' && !meta.coverDataUrl) {
        let p = 1;
        while (p < data.length && data[p] !== 0) p++;
        const mime = new TextDecoder('ascii').decode(data.slice(1, p)) || 'image/jpeg';
        p += 2;
        if (data[0] === 1 || data[0] === 2) {
          while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p += 2;
          p += 2;
        } else {
          while (p < data.length && data[p] !== 0) p++;
          p += 1;
        }
        if (p < data.length) {
          meta.coverDataUrl = await blobToDataUrl(new Blob([data.slice(p)], { type: mime }));
        }
      }
      offset += frameSize;
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function parseM4A(blob, meta) {
  try {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(buf.buffer);

    function readBoxType(pos) {
      return String.fromCharCode(buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]);
    }

    async function walkBoxes(start, end) {
      let pos = start;
      while (pos + 8 <= end) {
        let size = view.getUint32(pos);
        const type = readBoxType(pos + 4);
        let headerSize = 8;
        if (size === 1 && pos + 16 <= end) {
          size = Number(view.getBigUint64(pos + 8));
          headerSize = 16;
        } else if (size === 0) {
          size = end - pos;
        }
        if (size < headerSize || pos + size > end) break;

        const contentStart = pos + headerSize;
        const contentEnd = pos + size;

        if (type === 'moov' || type === 'udta' || type === 'ilst') {
          await walkBoxes(contentStart, contentEnd);
        } else if (type === 'meta') {
          await walkBoxes(contentStart + 4, contentEnd);
        } else if (
          type === '\xa9nam' ||
          type === '\xa9ART' ||
          type === '\xa9alb' ||
          type === '\xa9lyr' ||
          type === 'covr'
        ) {
          let sub = contentStart;
          while (sub + 16 <= contentEnd) {
            const subSize = view.getUint32(sub);
            const subType = readBoxType(sub + 4);
            if (subSize < 16 || sub + subSize > contentEnd) break;
            if (subType === 'data') {
              const dataType = view.getUint32(sub + 8);
              const payload = buf.slice(sub + 16, sub + subSize);
              if (type === 'covr' && !meta.coverDataUrl) {
                const imgMime = dataType === 14 ? 'image/png' : 'image/jpeg';
                meta.coverDataUrl = await blobToDataUrl(new Blob([payload], { type: imgMime }));
              } else if (type !== 'covr') {
                const txt = new TextDecoder('utf-8').decode(payload).trim();
                if (txt) {
                  if (type === '\xa9nam') meta.title = txt;
                  if (type === '\xa9ART') meta.artist = txt;
                  if (type === '\xa9alb') meta.album = txt;
                  if (type === '\xa9lyr') meta.lyricsText = txt;
                }
              }
            }
            sub += subSize;
          }
        }
        pos += size;
      }
    }

    await walkBoxes(0, buf.length);
  } catch (_) {}
}

async function parseFLAC(blob, meta) {
  try {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (String.fromCharCode(...head) !== 'fLaC') return false;

    const buf = new Uint8Array(await blob.slice(0, Math.min(blob.size, 4 * 1024 * 1024)).arrayBuffer());
    const view = new DataView(buf.buffer);
    let pos = 4;

    while (pos + 4 <= buf.length) {
      const headerByte = buf[pos];
      const isLast = (headerByte & 0x80) !== 0;
      const blockType = headerByte & 0x7f;
      const blockLen = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
      pos += 4;
      if (pos + blockLen > buf.length) break;

      if (blockType === 4) {
        let p = pos;
        const vendorLen = view.getUint32(p, true);
        p += 4 + vendorLen;
        const count = view.getUint32(p, true);
        p += 4;
        for (let i = 0; i < count && p + 4 <= pos + blockLen; i++) {
          const len = view.getUint32(p, true);
          p += 4;
          const entry = new TextDecoder('utf-8').decode(buf.slice(p, p + len));
          p += len;
          const eq = entry.indexOf('=');
          if (eq > 0) {
            const k = entry.slice(0, eq).toUpperCase();
            const v = entry.slice(eq + 1).trim();
            if (k === 'TITLE' && v) meta.title = v;
            if (k === 'ARTIST' && v) meta.artist = v;
            if (k === 'ALBUM' && v) meta.album = v;
            if ((k === 'LYRICS' || k === 'UNSYNCEDLYRICS') && v) meta.lyricsText = v;
          }
        }
      } else if (blockType === 6 && !meta.coverDataUrl) {
        let p = pos + 4;
        const mimeLen = view.getUint32(p, false);
        p += 4;
        const mime = new TextDecoder('ascii').decode(buf.slice(p, p + mimeLen)) || 'image/jpeg';
        p += mimeLen;
        const descLen = view.getUint32(p, false);
        p += 4 + descLen + 16;
        const picLen = view.getUint32(p, false);
        p += 4;
        if (p + picLen <= pos + blockLen) {
          meta.coverDataUrl = await blobToDataUrl(new Blob([buf.slice(p, p + picLen)], { type: mime }));
        }
      }

      pos += blockLen;
      if (isLast) break;
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function parseAudioMetadata(blob, filename) {
  const fallback = parseFilenameMeta(filename);
  const meta = {
    title: fallback.title,
    artist: fallback.artist,
    album: 'Thư viện Offline',
    coverDataUrl: null,
    lyricsText: null
  };

  const hasId3 = await parseID3v2(blob, meta);
  if (!hasId3) {
    const isFlac = await parseFLAC(blob, meta);
    if (!isFlac) {
      await parseM4A(blob, meta);
    }
  }
  return meta;
}

function getAudioDuration(blob) {
  return new Promise((resolve) => {
    const tempUrl = URL.createObjectURL(blob);
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      const dur = Number.isFinite(probe.duration) ? probe.duration : 0;
      URL.revokeObjectURL(tempUrl);
      resolve(dur);
    };
    probe.onerror = () => {
      URL.revokeObjectURL(tempUrl);
      resolve(0);
    };
    probe.src = tempUrl;
  });
}

// ============================
// 3. LRC Lyrics & Aurora Palette
// ============================
function parseLyrics(raw) {
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  const timed = [];
  const plain = [];
  const timeRe = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const line of lines) {
    const matches = [...line.matchAll(timeRe)];
    const text = line.replace(timeRe, '').trim();
    if (matches.length > 0) {
      if (!text) continue;
      for (const m of matches) {
        const mins = parseInt(m[1], 10);
        const secs = parseInt(m[2], 10);
        const ms = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) / 1000 : 0;
        timed.push({ time: mins * 60 + secs + ms, text });
      }
    } else if (text && !/^\[[a-z]+:.*\]$/i.test(line.trim())) {
      plain.push({ time: null, text });
    }
  }

  if (timed.length > 0) {
    timed.sort((a, b) => a.time - b.time);
    return timed;
  }
  return plain;
}

function pickVibrantSpotifyColor(r, g, b) {
  // Normalize to a rich, saturated mid-bright tone so white text & dark upcoming text both pop
  const max = Math.max(r, g, b) || 1;
  const min = Math.min(r, g, b);
  if (max - min < 18) return '#1565c0'; // crisp Spotify cobalt fallback for grayscale art
  const scale = 195 / max;
  const nr = Math.min(225, Math.max(20, Math.round(r * scale)));
  const ng = Math.min(225, Math.max(20, Math.round(g * scale)));
  const nb = Math.min(225, Math.max(20, Math.round(b * scale)));
  return `rgb(${nr}, ${ng}, ${nb})`;
}

function extractAuroraPalette(dataUrl) {
  return new Promise((resolve) => {
    const fallback = ['#294c60', '#182b3a', '#4a3f28', '#1565c0'];
    if (!dataUrl) {
      resolve(fallback);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        const buckets = [[], [], []];
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          if (lum > 30 && lum < 225) {
            const idx = Math.floor((i / 4) % 3);
            buckets[idx].push([r, g, b]);
          }
        }
        const colors = buckets.map((list, i) => {
          if (list.length === 0) return fallback[i];
          const avg = list.reduce((acc, c) => [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2]], [0, 0, 0]);
          let r = avg[0] / list.length;
          let g = avg[1] / list.length;
          let b = avg[2] / list.length;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const mid = (maxC + minC) / 2;
          // Boost saturation by 1.35x so aurora colors pop vividly
          r = Math.min(255, Math.max(0, Math.round(mid + (r - mid) * 1.35)));
          g = Math.min(255, Math.max(0, Math.round(mid + (g - mid) * 1.35)));
          b = Math.min(255, Math.max(0, Math.round(mid + (b - mid) * 1.35)));
          return `rgb(${r}, ${g}, ${b})`;
        });
        const firstValid = buckets.find((b) => b.length > 0);
        const cardColor = firstValid ? pickVibrantSpotifyColor(...firstValid[Math.floor(firstValid.length / 2)]) : '#1565c0';
        resolve([...colors, cardColor]);
      } catch (_) {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = dataUrl;
  });
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 2400);
}

// ============================
// 4. Player State & Elements
// ============================
const audio = document.getElementById('audio-player');
const topHeaderEl = document.getElementById('top-header');
const trackListContainerEl = document.getElementById('track-list-container');
const trackListEl = document.getElementById('track-list');
const emptyStateEl = document.getElementById('empty-state');
const libraryStatsEl = document.getElementById('library-stats');
const searchInputEl = document.getElementById('search-input');
const fileInputEl = document.getElementById('file-input');
const allFilterBtn = document.getElementById('all-filter-btn');
const favFilterBtn = document.getElementById('fav-filter-btn');
const favEmptyStateEl = document.getElementById('fav-empty-state');
const lrcSingleInputEl = document.getElementById('lrc-single-input');
const lrcSheetInputEl = document.getElementById('lrc-sheet-input');

const miniPlayerEl = document.getElementById('mini-player');
const miniCoverEl = document.getElementById('mini-cover');
const miniTitleEl = document.getElementById('mini-title');
const miniArtistEl = document.getElementById('mini-artist');
const miniProgressFillEl = document.getElementById('mini-progress-fill');
const miniPlayBtn = document.getElementById('mini-play-btn');
const miniNextBtn = document.getElementById('mini-next-btn');

const nowPlayingEl = document.getElementById('now-playing');
const npArtworkWrapEl = document.getElementById('np-artwork-wrap');
const npArtFrameEl = document.getElementById('np-art-frame');
const npArtworkEl = document.getElementById('np-artwork');
const npVinylBtn = document.getElementById('np-vinyl-btn');
const npSleepBtn = document.getElementById('np-sleep-btn');
const sleepBadgeEl = document.getElementById('sleep-badge');
const lyricsModalEl = document.getElementById('lyrics-modal');
const npScrollShellEl = document.getElementById('np-scroll-shell');
const slcPreviewLinesEl = document.getElementById('slc-preview-lines');
const lmSeekEl = document.getElementById('lm-seek');
const lmCurrentTimeEl = document.getElementById('lm-current-time');
const lmDurationEl = document.getElementById('lm-duration');
const lmPlayBtn = document.getElementById('lm-play-btn');
const npLyricsScrollEl = document.getElementById('np-lyrics-scroll');
const npLyricsEmptyEl = document.getElementById('np-lyrics-empty');

const npTitleEl = document.getElementById('np-title');
const npArtistEl = document.getElementById('np-artist');
const npFavBtn = document.getElementById('np-fav-btn');
const npSeekEl = document.getElementById('np-seek');
const npCurrentTimeEl = document.getElementById('np-current-time');
const npDurationEl = document.getElementById('np-duration');
const npPlayBtn = document.getElementById('np-play-btn');
const npPrevBtn = document.getElementById('np-prev-btn');
const npNextBtn = document.getElementById('np-next-btn');
const npShuffleBtn = document.getElementById('np-shuffle-btn');
const npRepeatBtn = document.getElementById('np-repeat-btn');
const repeatOneBadge = document.getElementById('repeat-one-badge');
const shuffleBtn = document.getElementById('shuffle-btn');
const playAllBtn = document.getElementById('play-all-btn');

const wrappedModalEl = document.getElementById('wrapped-modal');
const openWrappedBtn = document.getElementById('open-wrapped-btn');
const closeWrappedBtn = document.getElementById('close-wrapped-btn');

const sheetBackdropEl = document.getElementById('track-sheet-backdrop');
let sheetTargetTrackId = null;

let tracks = [];
let currentIndex = -1;
let currentObjectUrl = null;
let isShuffle = localStorage.getItem('mymusic_shuffle') === 'true';
let repeatMode = localStorage.getItem('mymusic_repeat') || 'all';
let isVinylMode = localStorage.getItem('norxfa_vinyl') === 'true';
let favFilterOnly = false;
let shuffleBagIds = JSON.parse(localStorage.getItem('norxfa_shuffle_bag_ids') || '[]');
let shuffleRecentIds = JSON.parse(localStorage.getItem('norxfa_shuffle_recent_ids') || '[]');
let queueIds = [];
let playHistory = [];
let isSeeking = false;
let isTogglingPlay = false;

// Anti-glitch guards for iOS audio & click-through
let isSwitchingTrack = false;
let trackStartedAt = 0;
let modalLockUntil = 0;
let shouldBePlaying = false;
let pausedAtTimestamp = 0;
let pausedPosition = 0;

let showLyricsView = false;
let currentParsedLyrics = [];
let lastActiveLyricIdx = -1;
let hasCountedCurrentPlay = false;
let listenAccumSeconds = 0;
let lastTimeUpdateStamp = 0;
let wrappedRange = 'week';
let recentTrackIds = JSON.parse(localStorage.getItem('norxfa_recent_ids') || '[]');
let sleepTimerId = null;
let sleepEndsAt = 0;
let sleepAfterTrack = false;

// ============================
// 5. UI Rendering
// ============================
function renderLibrary() {
  const q = searchInputEl.value.trim().toLowerCase();
  const filtered = tracks.filter((t) => {
    if (favFilterOnly && !t.isFavorite) return false;
    return t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q);
  });

  const totalBytes = tracks.reduce((sum, t) => sum + (t.size || 0), 0);
  const totalMB = (totalBytes / (1024 * 1024)).toFixed(1);
  libraryStatsEl.textContent = `${tracks.length} bài hát • ${totalMB} MB`;

  if (tracks.length === 0) {
    emptyStateEl.classList.remove('hidden');
    favEmptyStateEl.classList.add('hidden');
    trackListEl.innerHTML = '';
    document.getElementById('quick-grid').classList.add('hidden');
    return;
  }

  emptyStateEl.classList.add('hidden');
  if (favFilterOnly && filtered.length === 0) {
    favEmptyStateEl.classList.remove('hidden');
  } else {
    favEmptyStateEl.classList.add('hidden');
  }
  const frag = document.createDocumentFragment();
  const currentTrackId = currentIndex >= 0 && tracks[currentIndex] ? tracks[currentIndex].id : null;

  filtered.forEach((track) => {
    const li = document.createElement('li');
    li.className = 'track-item' + (track.id === currentTrackId ? ' is-active' : '');
    li.dataset.trackId = String(track.id);

    const coverWrap = document.createElement('div');
    coverWrap.className = 'track-cover-wrap';

    const img = document.createElement('img');
    img.className = 'track-cover';
    img.src = track.coverDataUrl || './icon-192.png';
    img.alt = '';
    img.loading = 'lazy';

    const eq = document.createElement('div');
    eq.className = 'eq-bars';
    eq.innerHTML = '<span></span><span></span><span></span>';

    coverWrap.appendChild(img);
    coverWrap.appendChild(eq);

    const info = document.createElement('div');
    info.className = 'track-info';

    const title = document.createElement('div');
    title.className = 'track-title';
    title.textContent = track.title;

    const sub = document.createElement('div');
    sub.className = 'track-sub';
    sub.textContent = `${track.artist} • ${formatTime(track.duration)}`;
    if (track.isFavorite) {
      const heart = document.createElement('span');
      heart.className = 'track-lrc-badge';
      heart.textContent = '♥';
      sub.appendChild(heart);
    }
    if (track.lyricsText) {
      const badge = document.createElement('span');
      badge.className = 'track-lrc-badge';
      badge.textContent = 'LRC';
      sub.appendChild(badge);
    }

    info.appendChild(title);
    info.appendChild(sub);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'track-more-btn';
    moreBtn.ariaLabel = 'Tùy chọn bài hát';
    moreBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>';

    moreBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTrackSheet(track.id);
    });

    li.addEventListener('click', () => {
      if (Date.now() < modalLockUntil) return;
      const idx = tracks.findIndex((t) => t.id === track.id);
      if (idx !== -1) playTrack(idx);
    });

    li.appendChild(coverWrap);
    li.appendChild(info);
    li.appendChild(moreBtn);
    frag.appendChild(li);
  });

  trackListEl.innerHTML = '';
  trackListEl.appendChild(frag);
  renderQuickGrid(q);
}

function renderQuickGrid(q) {
  const quickGridEl = document.getElementById('quick-grid');
  if (q || favFilterOnly || tracks.length < 2) {
    quickGridEl.classList.add('hidden');
    return;
  }

  const ordered = [];
  for (const id of recentTrackIds) {
    const found = tracks.find((t) => t.id === id);
    if (found && ordered.length < 4) ordered.push(found);
  }
  for (const t of tracks) {
    if (ordered.length >= 4) break;
    if (!ordered.some((x) => x.id === t.id)) ordered.push(t);
  }

  quickGridEl.classList.remove('hidden');
  quickGridEl.innerHTML = '';
  ordered.forEach((track) => {
    const card = document.createElement('div');
    card.className = 'quick-card';
    const qImg = document.createElement('img');
    qImg.src = track.coverDataUrl || './icon-192.png';
    qImg.alt = '';
    const qSpan = document.createElement('span');
    qSpan.textContent = track.title;
    card.appendChild(qImg);
    card.appendChild(qSpan);
    card.addEventListener('click', () => {
      if (Date.now() < modalLockUntil) return;
      const idx = tracks.findIndex((t) => t.id === track.id);
      if (idx !== -1) playTrack(idx);
    });
    quickGridEl.appendChild(card);
  });
}

function updateActiveTrackHighlight() {
  const currentTrackId = currentIndex >= 0 && tracks[currentIndex] ? String(tracks[currentIndex].id) : null;
  trackListEl.querySelectorAll('.track-item').forEach((li) => {
    li.classList.toggle('is-active', li.dataset.trackId === currentTrackId);
  });
}

function updatePlayPauseIcons() {
  const playing = !audio.paused && !audio.ended;
  nowPlayingEl.classList.toggle('is-paused', !playing);
  lyricsModalEl.classList.toggle('is-paused', !playing);
  [miniPlayBtn, npPlayBtn, lmPlayBtn].forEach((btn) => {
    btn.querySelector('.icon-play').classList.toggle('hidden', playing);
    btn.querySelector('.icon-pause').classList.toggle('hidden', !playing);
  });
}

function updateSpotifyPreviewLines(activeIdx) {
  if (currentParsedLyrics.length === 0) return;
  const startIdx = activeIdx >= 0 ? Math.max(0, activeIdx) : 0;
  const slice = currentParsedLyrics.slice(startIdx, startIdx + 4);
  slcPreviewLinesEl.innerHTML = '';
  slice.forEach((line, i) => {
    const div = document.createElement('div');
    div.className = 'slc-line' + (i === 3 ? ' is-muted' : '');
    div.textContent = line.text;
    slcPreviewLinesEl.appendChild(div);
  });
}

function scrollLyricNodeIntoCenter(node, instant = false) {
  if (!node || !npLyricsScrollEl) return;
  const targetTop = Math.max(0, node.offsetTop - npLyricsScrollEl.clientHeight * 0.36);
  npLyricsScrollEl.scrollTo({
    top: targetTop,
    behavior: instant ? 'auto' : 'smooth'
  });
}

function renderLyricsForTrack(track) {
  currentParsedLyrics = parseLyrics(track.lyricsText);
  lastActiveLyricIdx = -1;
  npLyricsScrollEl.innerHTML = '';
  npLyricsScrollEl.scrollTop = 0;
  slcPreviewLinesEl.innerHTML = '';

  if (currentParsedLyrics.length === 0) {
    npLyricsScrollEl.classList.add('hidden');
    npLyricsEmptyEl.classList.remove('hidden');
    slcPreviewLinesEl.innerHTML = '<div class="slc-line is-muted">Chưa có lời bài hát — bấm + .lrc để thêm</div>';
    return;
  }

  npLyricsEmptyEl.classList.add('hidden');
  npLyricsScrollEl.classList.remove('hidden');

  updateSpotifyPreviewLines(0);

  const frag = document.createDocumentFragment();
  currentParsedLyrics.forEach((line, idx) => {
    const p = document.createElement('div');
    p.className = 'lyric-line' + (line.time === null ? ' is-plain' : '');
    p.dataset.idx = String(idx);
    p.textContent = line.text;
    if (line.time !== null) {
      p.addEventListener('click', () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (track.duration || 9999);
        const target = Math.max(0, Math.min(line.time, dur - 0.2));
        try {
          if (typeof audio.fastSeek === 'function' && audio.readyState >= 1) {
            audio.currentTime = target;
          } else {
            audio.currentTime = target;
          }
        } catch (_) {}
        lastActiveLyricIdx = -99;
        syncLyricsScroll(target, true);
        syncMediaPositionState();
        if (audio.paused) {
          shouldBePlaying = true;
          safeResumeAudio().catch(() => {});
        }
      });
    }
    frag.appendChild(p);
  });
  npLyricsScrollEl.appendChild(frag);
}

function syncLyricsScroll(currentTime, instant = false) {
  if (currentParsedLyrics.length === 0) return;
  if (currentParsedLyrics[0].time === null) return;

  let activeIdx = -1;
  for (let i = 0; i < currentParsedLyrics.length; i++) {
    if (currentParsedLyrics[i].time <= currentTime + 0.15) {
      activeIdx = i;
    } else {
      break;
    }
  }

  if (activeIdx !== lastActiveLyricIdx) {
    lastActiveLyricIdx = activeIdx;
    updateSpotifyPreviewLines(activeIdx);
    const nodes = npLyricsScrollEl.querySelectorAll('.lyric-line');
    let activeNode = null;
    nodes.forEach((n, idx) => {
      const isCur = idx === activeIdx;
      n.classList.toggle('is-current', isCur);
      n.classList.toggle('is-past', activeIdx >= 0 && idx < activeIdx);
      if (isCur) activeNode = n;
    });
    if (showLyricsView) {
      if (activeNode) {
        scrollLyricNodeIntoCenter(activeNode, instant);
      } else if (activeIdx === -1) {
        npLyricsScrollEl.scrollTop = 0;
      }
    }
  }
}

async function updateNowPlayingUI(track) {
  const cover = track.coverDataUrl || './icon-512.png';
  miniPlayerEl.classList.remove('hidden');
  miniCoverEl.src = track.coverDataUrl || './icon-192.png';
  miniTitleEl.textContent = track.title;
  miniArtistEl.textContent = track.artist;

  npArtworkEl.src = cover;
  npTitleEl.textContent = track.title;
  npArtistEl.textContent = track.artist;
  npDurationEl.textContent = formatTime(track.duration);
  npFavBtn.classList.toggle('is-fav', Boolean(track.isFavorite));

  renderLyricsForTrack(track);

  document.getElementById('lm-title').textContent = track.title;
  document.getElementById('lm-artist').textContent = track.artist;
  lmDurationEl.textContent = formatTime(track.duration);

  const [c1, c2, c3, cardColor] = await extractAuroraPalette(track.coverDataUrl);
  nowPlayingEl.style.setProperty('--c1', c1);
  nowPlayingEl.style.setProperty('--c2', c2);
  nowPlayingEl.style.setProperty('--c3', c3);
  nowPlayingEl.style.setProperty('--lyric-card-bg', cardColor);
  lyricsModalEl.style.setProperty('--lyric-card-bg', cardColor);
}

function updateModeButtons() {
  shuffleBtn.classList.toggle('active', isShuffle);
  npShuffleBtn.classList.toggle('active', isShuffle);
  npRepeatBtn.classList.toggle('active', repeatMode !== 'off');
  repeatOneBadge.classList.toggle('hidden', repeatMode !== 'one');
  npVinylBtn.classList.toggle('active', isVinylMode);
  npArtFrameEl.classList.toggle('is-vinyl', isVinylMode);
  allFilterBtn.classList.toggle('active', !favFilterOnly);
  favFilterBtn.classList.toggle('active', favFilterOnly);
}

// ============================
// 6. Bulletproof iOS Playback Engine
// ============================
function secureRandomInt(maxExclusive) {
  if (maxExclusive <= 1) return 0;
  if (window.crypto && window.crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function cryptoShuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function saveShuffleState() {
  localStorage.setItem('norxfa_shuffle_bag_ids', JSON.stringify(shuffleBagIds));
  localStorage.setItem('norxfa_shuffle_recent_ids', JSON.stringify(shuffleRecentIds.slice(0, 25)));
}

function markTrackPlayedInShuffle(trackId) {
  if (trackId == null) return;
  shuffleBagIds = shuffleBagIds.filter((id) => id !== trackId);
  shuffleRecentIds = [trackId, ...shuffleRecentIds.filter((id) => id !== trackId)].slice(0, 25);
  saveShuffleState();
}

function spreadSameArtist(orderedTracks) {
  // Reorder gently so the same artist doesn't play back-to-back
  const result = [];
  const pool = [...orderedTracks];
  while (pool.length > 0) {
    const prevArtist = result.length > 0 ? String(result[result.length - 1].artist || '').trim().toLowerCase() : '';
    let pickIdx = pool.findIndex((t) => String(t.artist || '').trim().toLowerCase() !== prevArtist);
    if (pickIdx === -1) pickIdx = 0;
    result.push(pool.splice(pickIdx, 1)[0]);
  }
  return result;
}

function refillShuffleBag(excludeIndex = -1) {
  const excludeId = excludeIndex >= 0 && tracks[excludeIndex] ? tracks[excludeIndex].id : null;
  const recentWindow = Math.min(Math.max(2, Math.floor(tracks.length * 0.25)), 12);
  const recentSet = new Set(shuffleRecentIds.slice(0, recentWindow));

  const freshTracks = [];
  const recentlyPlayedTracks = [];

  for (const t of tracks) {
    if (t.id === excludeId) continue;
    if (recentSet.has(t.id)) {
      recentlyPlayedTracks.push(t);
    } else {
      freshTracks.push(t);
    }
  }

  // Fresh tracks come FIRST, recently played go to the END so a new cycle never feels repeated
  cryptoShuffleArray(freshTracks);
  cryptoShuffleArray(recentlyPlayedTracks);
  const combined = spreadSameArtist([...freshTracks, ...recentlyPlayedTracks]);
  // Store reversed because we pop() from the end
  shuffleBagIds = combined.map((t) => t.id).reverse();
  saveShuffleState();
}

function syncShuffleBagWithLibrary() {
  const validIds = new Set(tracks.map((t) => t.id));
  shuffleBagIds = shuffleBagIds.filter((id) => validIds.has(id));
  shuffleRecentIds = shuffleRecentIds.filter((id) => validIds.has(id));
  // Add any newly imported tracks into random positions inside the existing bag
  const inBag = new Set(shuffleBagIds);
  const currentId = currentIndex >= 0 && tracks[currentIndex] ? tracks[currentIndex].id : null;
  const missing = tracks.filter((t) => !inBag.has(t.id) && t.id !== currentId);
  if (missing.length > 0 && shuffleBagIds.length > 0) {
    for (const t of missing) {
      const insertAt = secureRandomInt(shuffleBagIds.length + 1);
      shuffleBagIds.splice(insertAt, 0, t.id);
    }
  }
  saveShuffleState();
}

function popNextShuffleIndex() {
  syncShuffleBagWithLibrary();
  while (shuffleBagIds.length > 0) {
    const nextId = shuffleBagIds.pop();
    const idx = tracks.findIndex((t) => t.id === nextId);
    if (idx !== -1 && idx !== currentIndex) {
      saveShuffleState();
      return idx;
    }
  }
  refillShuffleBag(currentIndex);
  while (shuffleBagIds.length > 0) {
    const nextId = shuffleBagIds.pop();
    const idx = tracks.findIndex((t) => t.id === nextId);
    if (idx !== -1 && idx !== currentIndex) {
      saveShuffleState();
      return idx;
    }
  }
  return tracks.length > 1 ? (currentIndex + 1) % tracks.length : 0;
}

function createTrackObjectUrl(track) {
  const prevUrl = currentObjectUrl;
  if (prevUrl) {
    setTimeout(() => {
      try { URL.revokeObjectURL(prevUrl); } catch (_) {}
    }, 1500);
    currentObjectUrl = null;
  }
  const blob =
    track.blob instanceof Blob
      ? track.blob
      : new Blob([track.blob], { type: track.mimeType || 'audio/mpeg' });
  currentObjectUrl = URL.createObjectURL(blob);
  return currentObjectUrl;
}

function getTrackStreamUrl(track) {
  if ('serviceWorker' in navigator && navigator.serviceWorker.controller && track && track.id != null) {
    return `./local-audio/${track.id}`;
  }
  return createTrackObjectUrl(track);
}

function waitCanPlay(timeoutMs = 380) {
  return new Promise((resolve) => {
    if (audio.readyState >= 3) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      audio.removeEventListener('canplay', finish);
      resolve();
    };
    audio.addEventListener('canplay', finish, { once: true });
    setTimeout(finish, timeoutMs);
  });
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  const artSrc = track.coverDataUrl || new URL('./icon-512.png', location.href).href;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || 'NORXFA Music',
    artwork: [{ src: artSrc, sizes: '512x512', type: 'image/png' }]
  });
}

function ensurePlaybackAudioSession() {
  try {
    if ('audioSession' in navigator && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch (_) {}
}

function syncMediaPositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(audio.currentTime || 0, audio.duration)
    });
  } catch (_) {}
}

async function safeResumeAudio() {
  if (currentIndex < 0 || !tracks[currentIndex]) return;
  ensurePlaybackAudioSession();
  const track = tracks[currentIndex];
  const currentPos = Number.isFinite(audio.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0;
  const resumeAt = currentPos || pausedPosition || 0;
  const needsRouteRefresh = Boolean(audio.error || audio.readyState === 0 || !audio.src || pausedAtTimestamp > 0);

  if (needsRouteRefresh) {
    isSwitchingTrack = true;
    const baseUrl = getTrackStreamUrl(track);
    audio.src = baseUrl.startsWith('blob:') ? baseUrl : `${baseUrl}?r=${Date.now()}`;
    audio.load();
    audio.addEventListener('canplay', () => {
      if (resumeAt > 0 && Number.isFinite(audio.duration)) {
        try {
          audio.currentTime = Math.min(resumeAt, Math.max(0, audio.duration - 0.25));
        } catch (_) {}
      }
      syncMediaPositionState();
    }, { once: true });
    setTimeout(() => {
      isSwitchingTrack = false;
    }, 450);
  }

  try {
    await audio.play();
    pausedAtTimestamp = 0;
    updatePlayPauseIcons();
    syncMediaPositionState();
  } catch (err) {
    console.warn('Resume retry:', err);
    await waitCanPlay(450);
    try {
      await audio.play();
      pausedAtTimestamp = 0;
      updatePlayPauseIcons();
      syncMediaPositionState();
    } catch (_) {
      updatePlayPauseIcons();
    }
  }
}

async function playTrack(index, recordHistory = true, autoPlay = true) {
  if (index < 0 || index >= tracks.length) return;
  ensurePlaybackAudioSession();

  if (recordHistory && currentIndex >= 0 && currentIndex !== index) {
    playHistory.push(currentIndex);
    if (playHistory.length > 50) playHistory.shift();
  }

  isSwitchingTrack = true;
  trackStartedAt = Date.now();
  pausedAtTimestamp = 0;
  pausedPosition = 0;
  currentIndex = index;
  hasCountedCurrentPlay = false;
  listenAccumSeconds = 0;
  lastTimeUpdateStamp = 0;

  const track = tracks[currentIndex];
  recentTrackIds = [track.id, ...recentTrackIds.filter((id) => id !== track.id)].slice(0, 6);
  localStorage.setItem('norxfa_recent_ids', JSON.stringify(recentTrackIds));
  localStorage.setItem('norxfa_last_track_id', String(track.id));
  localStorage.setItem('norxfa_last_time', '0');
  markTrackPlayedInShuffle(track.id);

  if (!autoPlay) {
    shouldBePlaying = false;
    audio.pause();
  } else {
    shouldBePlaying = true;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'playing';
    }
  }

  miniProgressFillEl.style.width = '0%';
  npSeekEl.value = 0;
  lmSeekEl.value = 0;
  npCurrentTimeEl.textContent = '0:00';
  lmCurrentTimeEl.textContent = '0:00';
  npDurationEl.textContent = formatTime(track.duration);
  lmDurationEl.textContent = formatTime(track.duration);

  audio.src = getTrackStreamUrl(track);
  audio.load();
  updateNowPlayingUI(track);
  updateMediaSession(track);
  updateActiveTrackHighlight();

  if (!autoPlay) {
    await waitCanPlay(360);
    isSwitchingTrack = false;
    updatePlayPauseIcons();
    return;
  }

  try {
    await audio.play();
    updatePlayPauseIcons();
    syncMediaPositionState();
  } catch (err) {
    console.warn('Playback blocked or retrying on canplay:', err);
    await waitCanPlay(500);
    try {
      await audio.play();
      updatePlayPauseIcons();
      syncMediaPositionState();
    } catch (_) {
      updatePlayPauseIcons();
    }
  } finally {
    setTimeout(() => {
      isSwitchingTrack = false;
    }, 450);
  }
}

async function togglePlayPause() {
  if (tracks.length === 0 || isTogglingPlay) return;
  if (currentIndex === -1) {
    if (isShuffle) {
      playTrack(popNextShuffleIndex());
    } else {
      playTrack(0);
    }
    return;
  }

  isTogglingPlay = true;
  try {
    if (audio.paused) {
      shouldBePlaying = true;
      await safeResumeAudio();
    } else {
      shouldBePlaying = false;
      audio.pause();
      updatePlayPauseIcons();
      syncMediaPositionState();
    }
  } catch (err) {
    console.warn('Toggle play error:', err);
  } finally {
    setTimeout(() => {
      isTogglingPlay = false;
    }, 180);
  }
}

function playNext(auto = false) {
  if (tracks.length === 0) return;

  if (auto && sleepAfterTrack) {
    sleepAfterTrack = false;
    updateSleepUI();
    audio.pause();
    updatePlayPauseIcons();
    showToast('Đã dừng theo hẹn giờ');
    return;
  }

  if (auto && repeatMode === 'one') {
    hasCountedCurrentPlay = false;
    listenAccumSeconds = 0;
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }

  if (queueIds.length > 0) {
    const qId = queueIds.shift();
    const qIdx = tracks.findIndex((t) => t.id === qId);
    if (qIdx !== -1) {
      playTrack(qIdx);
      return;
    }
  }

  if (isShuffle && tracks.length > 1) {
    syncShuffleBagWithLibrary();
    if (shuffleBagIds.length === 0 && auto && repeatMode === 'off') {
      updatePlayPauseIcons();
      return;
    }
    const nextIdx = popNextShuffleIndex();
    playTrack(nextIdx);
    return;
  }

  const nextIdx = currentIndex + 1;
  if (nextIdx < tracks.length) {
    playTrack(nextIdx);
  } else if (repeatMode === 'all' || !auto) {
    playTrack(0);
  } else {
    updatePlayPauseIcons();
  }
}

function playPrev() {
  if (tracks.length === 0) return;
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    syncMediaPositionState();
    return;
  }
  if (isShuffle && playHistory.length > 0) {
    const prevIdx = playHistory.pop();
    if (prevIdx >= 0 && prevIdx < tracks.length) {
      playTrack(prevIdx, false);
      return;
    }
  }
  const prevIdx = currentIndex - 1 >= 0 ? currentIndex - 1 : tracks.length - 1;
  playTrack(prevIdx, false);
}

function setupMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return;

  const handlers = [
    ['play', () => { shouldBePlaying = true; safeResumeAudio().catch(() => {}); }],
    ['pause', () => {
      shouldBePlaying = false;
      audio.pause();
      updatePlayPauseIcons();
      syncMediaPositionState();
    }],
    ['previoustrack', () => playPrev()],
    ['nexttrack', () => playNext(false)],
    ['seekto', (details) => {
      if (details.seekTime !== undefined && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, Math.min(details.seekTime, audio.duration));
        syncMediaPositionState();
      }
    }],
    ['seekbackward', (details) => {
      audio.currentTime = Math.max(0, audio.currentTime - (details.seekOffset || 10));
      syncMediaPositionState();
    }],
    ['seekforward', (details) => {
      if (Number.isFinite(audio.duration)) {
        audio.currentTime = Math.min(audio.duration, audio.currentTime + (details.seekOffset || 10));
        syncMediaPositionState();
      }
    }]
  ];

  handlers.forEach(([action, fn]) => {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
    } catch (_) {}
  });
}

// ============================
// 7. File Import, Action Sheet & Favorites
// ============================
function normalizeDupText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\s+\(\d+\)$/, '')
    .replace(/\s+-\s+copy(\s+\d+)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBaseFilename(name) {
  const noExt = String(name || '').replace(/\.[^/.]+$/, '');
  return normalizeDupText(noExt);
}

function findMatchingExistingTrack(list, candidate) {
  const candFile = normalizeBaseFilename(candidate.fileName);
  const candTitle = normalizeDupText(candidate.title);
  const candArtist = normalizeDupText(candidate.artist);
  const candSize = Number(candidate.size) || 0;
  const candDur = Number(candidate.duration) || 0;

  return list.find((t) => {
    const tFile = normalizeBaseFilename(t.fileName);
    const tSize = Number(t.size) || 0;
    const tTitle = normalizeDupText(t.title);
    const tArtist = normalizeDupText(t.artist);
    const tDur = Number(t.duration) || 0;

    // 1. Exact same normalized file name and file size
    if (candFile && tFile === candFile && candSize > 0 && tSize === candSize) return true;
    // 2. Exact same normalized file name (ignoring iOS/Windows " (1)" copy suffix) & close duration
    if (candFile && tFile === candFile && (candDur <= 0 || tDur <= 0 || Math.abs(candDur - tDur) <= 2)) return true;
    // 3. Same normalized title + artist + close duration
    if (
      candTitle &&
      tTitle === candTitle &&
      tArtist === candArtist &&
      candDur > 0 &&
      tDur > 0 &&
      Math.abs(candDur - tDur) <= 2
    ) {
      return true;
    }
    return false;
  }) || null;
}

async function deduplicateExistingTracks() {
  const kept = [];
  const toDeleteIds = [];
  const toUpdate = new Set();

  for (const track of tracks) {
    const match = findMatchingExistingTrack(kept, track);
    if (!match) {
      kept.push(track);
      continue;
    }
    // Merge useful metadata/state from duplicate into the kept copy before removing
    let changed = false;
    if (track.isFavorite && !match.isFavorite) {
      match.isFavorite = true;
      changed = true;
    }
    if (track.lyricsText && !match.lyricsText) {
      match.lyricsText = track.lyricsText;
      changed = true;
    }
    if (track.coverDataUrl && !match.coverDataUrl) {
      match.coverDataUrl = track.coverDataUrl;
      changed = true;
    }
    if (changed) toUpdate.add(match);
    toDeleteIds.push(track.id);
  }

  if (toDeleteIds.length === 0) return 0;

  for (const item of toUpdate) {
    await putTrackToDB(item);
  }
  for (const id of toDeleteIds) {
    await deleteTrackFromDB(id);
  }
  tracks = await getAllTracks();
  return toDeleteIds.length;
}

fileInputEl.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;

  const audioFiles = [];
  const lrcFiles = [];

  files.forEach((f) => {
    if (f.name.toLowerCase().endsWith('.lrc')) {
      lrcFiles.push(f);
    } else {
      audioFiles.push(f);
    }
  });

  showToast(`Đang nhập ${files.length} tệp...`);
  let addedAudio = 0;
  let skippedDup = 0;
  let matchedLrc = 0;

  const lrcMap = new Map();
  for (const lf of lrcFiles) {
    const base = lf.name.replace(/\.[^/.]+$/, '').trim().toLowerCase();
    lrcMap.set(base, await lf.text());
  }

  const knownTracks = [...tracks];

  for (const file of audioFiles) {
    try {
      const mimeType = inferMimeType(file);
      const blob = new Blob([await file.arrayBuffer()], { type: mimeType });
      const [meta, duration] = await Promise.all([
        parseAudioMetadata(blob, file.name),
        getAudioDuration(blob)
      ]);

      const base = file.name.replace(/\.[^/.]+$/, '').trim().toLowerCase();
      const matchedLyrics = lrcMap.get(base) || meta.lyricsText || null;

      const candidate = {
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        coverDataUrl: meta.coverDataUrl,
        lyricsText: matchedLyrics,
        fileName: file.name,
        isFavorite: false,
        duration,
        mimeType,
        size: file.size,
        addedAt: Date.now(),
        metaV3: true,
        blob
      };

      const existing = findMatchingExistingTrack(knownTracks, candidate);
      if (existing) {
        skippedDup++;
        let updatedExisting = false;
        if (matchedLyrics && !existing.lyricsText) {
          existing.lyricsText = matchedLyrics;
          updatedExisting = true;
        }
        if (meta.coverDataUrl && !existing.coverDataUrl) {
          existing.coverDataUrl = meta.coverDataUrl;
          updatedExisting = true;
        }
        if (updatedExisting && existing.id != null) {
          await putTrackToDB(existing);
        }
        continue;
      }

      const newId = await addTrackToDB(candidate);
      knownTracks.push({ ...candidate, id: newId });
      addedAudio++;
    } catch (err) {
      console.error('Failed to import file:', file.name, err);
    }
  }

  tracks = await getAllTracks();
  if (lrcMap.size > 0) {
    for (const track of tracks) {
      const baseTitle = `${track.artist} - ${track.title}`.toLowerCase();
      const baseFile = (track.fileName || '').replace(/\.[^/.]+$/, '').trim().toLowerCase();
      const found = lrcMap.get(baseFile) || lrcMap.get(baseTitle) || lrcMap.get(track.title.toLowerCase());
      if (found && track.lyricsText !== found) {
        track.lyricsText = found;
        await putTrackToDB(track);
        matchedLrc++;
      }
    }
    tracks = await getAllTracks();
  }

  fileInputEl.value = '';
  if (isShuffle) syncShuffleBagWithLibrary();
  renderLibrary();

  if (currentIndex >= 0 && tracks[currentIndex]) {
    renderLyricsForTrack(tracks[currentIndex]);
  }
  if (addedAudio === 0 && skippedDup > 0 && matchedLrc === 0) {
    showToast(`Bỏ qua ${skippedDup} bài đã có sẵn`);
  } else {
    const parts = [];
    if (addedAudio > 0) parts.push(`Đã thêm ${addedAudio} bài`);
    if (skippedDup > 0) parts.push(`bỏ qua ${skippedDup} trùng`);
    if (matchedLrc > 0) parts.push(`${matchedLrc} lời .lrc`);
    showToast(parts.join(' • ') || 'Đã cập nhật thư viện');
  }
});

async function attachLyricsToTrack(track, file) {
  if (!track || !file) return;
  track.lyricsText = await file.text();
  await putTrackToDB(track);
  if (currentIndex >= 0 && tracks[currentIndex] && tracks[currentIndex].id === track.id) {
    renderLyricsForTrack(track);
  }
  renderLibrary();
  showToast('Đã nạp lời bài hát');
}

lrcSingleInputEl.addEventListener('change', async (e) => {
  const file = (e.target.files || [])[0];
  if (currentIndex >= 0 && tracks[currentIndex]) {
    await attachLyricsToTrack(tracks[currentIndex], file);
  }
  lrcSingleInputEl.value = '';
});

lrcSheetInputEl.addEventListener('change', async (e) => {
  const file = (e.target.files || [])[0];
  const track = tracks.find((t) => t.id === sheetTargetTrackId);
  await attachLyricsToTrack(track, file);
  lrcSheetInputEl.value = '';
  closeTrackSheet();
});

async function toggleFavoriteTrack(track) {
  if (!track) return;
  track.isFavorite = !track.isFavorite;
  await putTrackToDB(track);
  if (currentIndex >= 0 && tracks[currentIndex] && tracks[currentIndex].id === track.id) {
    npFavBtn.classList.toggle('is-fav', track.isFavorite);
  }
  renderLibrary();
  showToast(track.isFavorite ? 'Đã thêm vào Yêu thích' : 'Đã bỏ Yêu thích');
}

async function handleDeleteTrack(id) {
  const idx = tracks.findIndex((t) => t.id === id);
  if (idx === -1) return;

  const isCurrent = idx === currentIndex;
  await deleteTrackFromDB(id);
  tracks = await getAllTracks();

  if (isCurrent) {
    audio.pause();
    audio.removeAttribute('src');
    if (currentObjectUrl) {
      URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = null;
    }
    currentIndex = -1;
    miniPlayerEl.classList.add('hidden');
    closeNowPlaying();
  } else if (idx < currentIndex) {
    currentIndex--;
  }

  if (isShuffle) syncShuffleBagWithLibrary();
  renderLibrary();
  showToast('Đã xóa bài hát');
}

function openTrackSheet(trackId) {
  const track = tracks.find((t) => t.id === trackId);
  if (!track) return;
  sheetTargetTrackId = trackId;
  document.getElementById('sheet-cover').src = track.coverDataUrl || './icon-192.png';
  document.getElementById('sheet-title').textContent = track.title;
  document.getElementById('sheet-artist').textContent = track.artist;
  document.getElementById('sheet-fav-btn').textContent = track.isFavorite ? 'Bỏ khỏi Yêu thích' : 'Thêm vào Yêu thích';
  sheetBackdropEl.classList.remove('hidden');
}

function closeTrackSheet() {
  sheetBackdropEl.classList.add('hidden');
  sheetTargetTrackId = null;
  modalLockUntil = Date.now() + 260;
}

sheetBackdropEl.addEventListener('click', (e) => {
  if (e.target === sheetBackdropEl) closeTrackSheet();
});

document.getElementById('sheet-queue-btn').addEventListener('click', () => {
  if (sheetTargetTrackId !== null) {
    queueIds.push(sheetTargetTrackId);
    showToast('Đã thêm vào hàng chờ tiếp theo');
  }
  closeTrackSheet();
});

document.getElementById('sheet-fav-btn').addEventListener('click', async () => {
  const track = tracks.find((t) => t.id === sheetTargetTrackId);
  closeTrackSheet();
  await toggleFavoriteTrack(track);
});

document.getElementById('sheet-edit-btn').addEventListener('click', async () => {
  const track = tracks.find((t) => t.id === sheetTargetTrackId);
  closeTrackSheet();
  if (!track) return;
  const newTitle = prompt('Tên bài hát:', track.title);
  if (newTitle === null) return;
  const newArtist = prompt('Tên nghệ sĩ:', track.artist);
  if (newArtist === null) return;
  track.title = newTitle.trim() || track.title;
  track.artist = newArtist.trim() || track.artist;
  await putTrackToDB(track);
  if (currentIndex >= 0 && tracks[currentIndex] && tracks[currentIndex].id === track.id) {
    updateNowPlayingUI(track);
    updateMediaSession(track);
  }
  renderLibrary();
  showToast('Đã cập nhật thông tin');
});

document.getElementById('sheet-delete-btn').addEventListener('click', async () => {
  const id = sheetTargetTrackId;
  closeTrackSheet();
  if (id !== null) await handleDeleteTrack(id);
});

// ============================
// 8. Sleep Timer & Wrapped
// ============================
function updateSleepUI() {
  const active = sleepAfterTrack || sleepEndsAt > Date.now();
  npSleepBtn.classList.toggle('active', active);
  if (sleepAfterTrack) {
    sleepBadgeEl.textContent = '1 bài';
    sleepBadgeEl.classList.remove('hidden');
  } else if (sleepEndsAt > Date.now()) {
    const mins = Math.max(1, Math.ceil((sleepEndsAt - Date.now()) / 60000));
    sleepBadgeEl.textContent = `${mins}p`;
    sleepBadgeEl.classList.remove('hidden');
  } else {
    sleepBadgeEl.classList.add('hidden');
  }
}

npSleepBtn.addEventListener('click', () => {
  if (sleepTimerId) {
    clearInterval(sleepTimerId);
    sleepTimerId = null;
  }
  const modes = [0, 15, 30, 60, -1]; // -1 = end of current track
  let cur = 0;
  if (sleepAfterTrack) cur = -1;
  else if (sleepEndsAt > Date.now()) {
    const mins = Math.ceil((sleepEndsAt - Date.now()) / 60000);
    cur = mins <= 15 ? 15 : mins <= 30 ? 30 : 60;
  }
  const next = modes[(modes.indexOf(cur) + 1) % modes.length];

  sleepAfterTrack = false;
  sleepEndsAt = 0;

  if (next === -1) {
    sleepAfterTrack = true;
    showToast('Hẹn tắt: Sau bài này');
  } else if (next > 0) {
    sleepEndsAt = Date.now() + next * 60000;
    sleepTimerId = setInterval(() => {
      if (Date.now() >= sleepEndsAt) {
        clearInterval(sleepTimerId);
        sleepTimerId = null;
        sleepEndsAt = 0;
        audio.pause();
        updatePlayPauseIcons();
        updateSleepUI();
        showToast('Đã tắt nhạc theo hẹn giờ');
      } else {
        updateSleepUI();
      }
    }, 15000);
    showToast(`Hẹn tắt sau ${next} phút`);
  } else {
    showToast('Đã tắt hẹn giờ');
  }
  updateSleepUI();
});

async function renderWrapped() {
  const plays = await getAllPlays();
  const now = Date.now();
  const cutoff =
    wrappedRange === 'week'
      ? now - 7 * 86400 * 1000
      : wrappedRange === 'month'
      ? now - 30 * 86400 * 1000
      : 0;

  const filtered = plays.filter((p) => p.playedAt >= cutoff);

  const trackMap = new Map();
  const artistMap = new Map();
  let totalSec = 0;

  for (const p of filtered) {
    totalSec += p.seconds || 0;
    const tKey = `${p.title}|||${p.artist}`;
    const existingTrack = tracks.find((t) => t.id === p.trackId);
    if (!trackMap.has(tKey)) {
      trackMap.set(tKey, {
        trackId: p.trackId,
        title: p.title,
        artist: p.artist,
        coverDataUrl: existingTrack ? existingTrack.coverDataUrl : null,
        count: 0
      });
    }
    trackMap.get(tKey).count++;

    const aKey = p.artist || 'Nhạc Offline';
    artistMap.set(aKey, (artistMap.get(aKey) || 0) + 1);
  }

  document.getElementById('kpi-plays').textContent = String(filtered.length);
  document.getElementById('kpi-minutes').textContent = String(Math.round(totalSec / 60));
  document.getElementById('kpi-unique').textContent = String(trackMap.size);

  const topTracks = [...trackMap.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  const topTracksEl = document.getElementById('wrapped-top-tracks');
  topTracksEl.innerHTML = topTracks.length
    ? ''
    : '<li class="wrapped-row"><div class="wrapped-row-sub">Chưa có dữ liệu nghe trong khoảng thời gian này.</div></li>';

  topTracks.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'wrapped-row';
    li.innerHTML = `
      <span class="wrapped-rank">${idx + 1}</span>
      <img src="${item.coverDataUrl || './icon-192.png'}" alt="" />
      <div class="wrapped-row-info">
        <div class="wrapped-row-title"></div>
        <div class="wrapped-row-sub"></div>
      </div>
      <span class="wrapped-count">${item.count} lượt</span>
    `;
    li.querySelector('.wrapped-row-title').textContent = item.title;
    li.querySelector('.wrapped-row-sub').textContent = item.artist;
    li.addEventListener('click', () => {
      const tIdx = tracks.findIndex((t) => t.id === item.trackId);
      if (tIdx !== -1) {
        wrappedModalEl.classList.add('hidden');
        playTrack(tIdx);
      }
    });
    topTracksEl.appendChild(li);
  });

  const topArtists = [...artistMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topArtistsEl = document.getElementById('wrapped-top-artists');
  topArtistsEl.innerHTML = topArtists.length
    ? ''
    : '<li class="wrapped-row"><div class="wrapped-row-sub">Nghe thêm vài bài để xem nghệ sĩ yêu thích nhé.</div></li>';

  topArtists.forEach(([artist, count], idx) => {
    const li = document.createElement('li');
    li.className = 'wrapped-row';
    li.innerHTML = `
      <span class="wrapped-rank">${idx + 1}</span>
      <div class="wrapped-row-info">
        <div class="wrapped-row-title"></div>
      </div>
      <span class="wrapped-count">${count} lượt</span>
    `;
    li.querySelector('.wrapped-row-title').textContent = artist;
    topArtistsEl.appendChild(li);
  });
}

// ============================
// 9. Events, Gestures & Init
// ============================
function openNowPlaying() {
  npScrollShellEl.scrollTop = 0;
  modalLockUntil = Date.now() + 320;
  nowPlayingEl.style.transform = '';
  nowPlayingEl.classList.add('is-entering');
  nowPlayingEl.classList.remove('hidden');
  nowPlayingEl.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => {
    nowPlayingEl.classList.remove('is-entering');
  });
}

function closeNowPlaying() {
  modalLockUntil = Date.now() + 320;
  nowPlayingEl.style.transform = 'translateY(100%)';
  nowPlayingEl.setAttribute('aria-hidden', 'true');
  setTimeout(() => {
    nowPlayingEl.classList.add('hidden');
    nowPlayingEl.style.transform = '';
  }, 320);
}

function bindAudioElement(el) {
  el.addEventListener('play', () => {
    if (el !== audio) return;
    updatePlayPauseIcons();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'playing';
    }
  });
  
  el.addEventListener('pause', () => {
    if (el !== audio) return;
    if (isSwitchingTrack) return;
    pausedAtTimestamp = Date.now();
    if (Number.isFinite(audio.currentTime) && audio.currentTime > 0) {
      pausedPosition = audio.currentTime;
    }
    updatePlayPauseIcons();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'paused';
    }
  });
  
  el.addEventListener('loadedmetadata', () => {
    if (el !== audio) return;
    syncMediaPositionState();
  });
}
bindAudioElement(audio);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && shouldBePlaying && audio.paused && currentIndex >= 0) {
    if (Number.isFinite(audio.duration) && audio.duration > 1 && audio.currentTime >= audio.duration - 0.5) {
      playNext(true);
    } else {
      safeResumeAudio().catch(() => {});
    }
  }
});

audio.addEventListener('ended', () => {
  // Ignore spurious ended events fired right as a new blob track loads on iOS
  if (isSwitchingTrack) return;
  if (!Number.isFinite(audio.duration) || audio.duration < 1) return;
  if (Date.now() - trackStartedAt < 900) return;
  if (audio.currentTime < 1 && audio.duration > 2) return;
  playNext(true);
});

audio.addEventListener('timeupdate', () => {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const pct = (audio.currentTime / audio.duration) * 100;
  miniProgressFillEl.style.width = `${pct}%`;

  if (!isSeeking) {
    npSeekEl.value = pct;
    npCurrentTimeEl.textContent = formatTime(audio.currentTime);
    npDurationEl.textContent = formatTime(audio.duration);
    lmSeekEl.value = pct;
    lmCurrentTimeEl.textContent = formatTime(audio.currentTime);
    lmDurationEl.textContent = formatTime(audio.duration);
  }

  if (Math.floor(audio.currentTime) % 3 === 0) {
    localStorage.setItem('norxfa_last_time', String(Math.floor(audio.currentTime)));
  }

  syncLyricsScroll(audio.currentTime);

  const now = Date.now();
  if (!audio.paused && lastTimeUpdateStamp > 0) {
    const dt = (now - lastTimeUpdateStamp) / 1000;
    if (dt > 0 && dt < 2.5) listenAccumSeconds += dt;
  }
  lastTimeUpdateStamp = now;

  if (!hasCountedCurrentPlay && listenAccumSeconds >= 10 && currentIndex >= 0 && tracks[currentIndex]) {
    hasCountedCurrentPlay = true;
    recordPlayEvent(tracks[currentIndex], tracks[currentIndex].duration || 180).catch(() => {});
  }
});

npSeekEl.addEventListener('input', () => {
  isSeeking = true;
  if (Number.isFinite(audio.duration)) {
    const target = (parseFloat(npSeekEl.value) / 100) * audio.duration;
    npCurrentTimeEl.textContent = formatTime(target);
  }
});

npSeekEl.addEventListener('change', () => {
  if (Number.isFinite(audio.duration)) {
    audio.currentTime = (parseFloat(npSeekEl.value) / 100) * audio.duration;
    syncMediaPositionState();
  }
  isSeeking = false;
});

miniPlayBtn.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  togglePlayPause();
});

miniNextBtn.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  playNext(false);
});

document.getElementById('mini-player-open').addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  openNowPlaying();
});

document.getElementById('np-collapse-btn').addEventListener('click', closeNowPlaying);

function openLyricsModal() {
  showLyricsView = true;
  lyricsModalEl.classList.remove('hidden');
  lyricsModalEl.setAttribute('aria-hidden', 'false');
  lastActiveLyricIdx = -99;
  npLyricsScrollEl.scrollTop = 0;
  const t = isSwitchingTrack ? 0 : (Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
  requestAnimationFrame(() => {
    syncLyricsScroll(t, true);
  });
}

function closeLyricsModal() {
  showLyricsView = false;
  lyricsModalEl.classList.add('hidden');
  lyricsModalEl.setAttribute('aria-hidden', 'true');
}

document.getElementById('slc-open-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  openLyricsModal();
});
document.getElementById('spotify-lyric-card').addEventListener('click', (e) => {
  if (e.target.closest('.slc-add-lrc') || e.target.closest('#lrc-single-input')) return;
  openLyricsModal();
});
document.getElementById('lm-close-btn').addEventListener('click', closeLyricsModal);
lmPlayBtn.addEventListener('click', togglePlayPause);

lmSeekEl.addEventListener('input', () => {
  isSeeking = true;
  if (Number.isFinite(audio.duration)) {
    const target = (parseFloat(lmSeekEl.value) / 100) * audio.duration;
    lmCurrentTimeEl.textContent = formatTime(target);
  }
});

lmSeekEl.addEventListener('change', () => {
  if (Number.isFinite(audio.duration)) {
    audio.currentTime = (parseFloat(lmSeekEl.value) / 100) * audio.duration;
    syncMediaPositionState();
  }
  isSeeking = false;
});

npVinylBtn.addEventListener('click', () => {
  isVinylMode = !isVinylMode;
  localStorage.setItem('norxfa_vinyl', String(isVinylMode));
  updateModeButtons();
  showToast(isVinylMode ? 'Chế độ đĩa than' : 'Ảnh bìa tiêu chuẩn');
});

npFavBtn.addEventListener('click', () => {
  if (currentIndex >= 0 && tracks[currentIndex]) {
    toggleFavoriteTrack(tracks[currentIndex]);
  }
});

allFilterBtn.addEventListener('click', () => {
  favFilterOnly = false;
  updateModeButtons();
  renderLibrary();
});

favFilterBtn.addEventListener('click', () => {
  favFilterOnly = !favFilterOnly;
  updateModeButtons();
  renderLibrary();
});

document.getElementById('btn-back-all').addEventListener('click', () => {
  favFilterOnly = false;
  updateModeButtons();
  renderLibrary();
});

npPlayBtn.addEventListener('click', togglePlayPause);
npPrevBtn.addEventListener('click', playPrev);
npNextBtn.addEventListener('click', () => playNext(false));

function toggleShuffle() {
  isShuffle = !isShuffle;
  localStorage.setItem('mymusic_shuffle', String(isShuffle));
  if (isShuffle) {
    refillShuffleBag(currentIndex);
    showToast('Đã bật ngẫu nhiên thông minh');
  } else {
    shuffleBagIds = [];
    saveShuffleState();
    showToast('Đã tắt phát ngẫu nhiên');
  }
  updateModeButtons();
}

shuffleBtn.addEventListener('click', toggleShuffle);
npShuffleBtn.addEventListener('click', toggleShuffle);

npRepeatBtn.addEventListener('click', () => {
  const order = ['off', 'all', 'one'];
  repeatMode = order[(order.indexOf(repeatMode) + 1) % order.length];
  localStorage.setItem('mymusic_repeat', repeatMode);
  updateModeButtons();
  const labels = { off: 'Tắt lặp lại', all: 'Lặp lại danh sách', one: 'Lặp lại 1 bài' };
  showToast(labels[repeatMode]);
});

playAllBtn.addEventListener('click', () => {
  if (tracks.length === 0) {
    showToast('Hãy thêm nhạc trước nhé');
    return;
  }
  if (isShuffle) {
    refillShuffleBag(currentIndex);
    playTrack(popNextShuffleIndex());
  } else {
    playTrack(0);
  }
});

searchInputEl.addEventListener('input', renderLibrary);

// Collapsible search on scroll
trackListContainerEl.addEventListener('scroll', () => {
  if (searchInputEl.value.trim()) {
    topHeaderEl.classList.remove('is-collapsed');
    return;
  }
  topHeaderEl.classList.toggle('is-collapsed', trackListContainerEl.scrollTop > 42);
}, { passive: true });

// Real-time finger-tracking swipe-down on Now Playing
(function setupSwipeAndInstall() {
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let dy = 0;

  nowPlayingEl.addEventListener('touchstart', (e) => {
    if (npScrollShellEl.scrollTop > 2 || e.target.closest('.np-seek') || e.target.closest('.spotify-lyric-card')) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    dragging = true;
    dy = 0;
    nowPlayingEl.style.transition = 'none';
  }, { passive: true });

  nowPlayingEl.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    const dx = e.touches[0].clientX - startX;
    dy = Math.max(0, e.touches[0].clientY - startY);
    if (Math.abs(dx) > Math.abs(dy) && dy < 26) {
      dragging = false;
      nowPlayingEl.style.transform = '';
      return;
    }
    if (dy > 26) {
      const damped = (dy - 26) * 0.65;
      nowPlayingEl.style.transform = `translateY(${damped}px)`;
    }
  }, { passive: true });

  nowPlayingEl.addEventListener('touchend', () => {
    if (!dragging) return;
    dragging = false;
    nowPlayingEl.style.transition = '';
    const dismissThreshold = Math.max(185, window.innerHeight * 0.24);
    if (dy > dismissThreshold) {
      closeNowPlaying();
    } else {
      nowPlayingEl.style.transform = '';
    }
    dy = 0;
  }, { passive: true });

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const dismissed = localStorage.getItem('norxfa_install_dismissed') === '1';
  const banner = document.getElementById('install-banner');
  const sheet = document.getElementById('install-sheet');

  if (!isStandalone && !dismissed && banner) {
    banner.classList.remove('hidden');
  }

  document.getElementById('btn-install-open')?.addEventListener('click', () => {
    sheet.classList.remove('hidden');
  });

  document.getElementById('btn-sheet-done')?.addEventListener('click', () => {
    sheet.classList.add('hidden');
  });

  document.getElementById('btn-install-close')?.addEventListener('click', () => {
    banner.classList.add('hidden');
    localStorage.setItem('norxfa_install_dismissed', '1');
  });
})();

openWrappedBtn.addEventListener('click', () => {
  wrappedModalEl.classList.remove('hidden');
  wrappedModalEl.setAttribute('aria-hidden', 'false');
  renderWrapped();
});

closeWrappedBtn.addEventListener('click', () => {
  wrappedModalEl.classList.add('hidden');
  wrappedModalEl.setAttribute('aria-hidden', 'true');
});

document.getElementById('wrapped-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.wrapped-tab');
  if (!btn) return;
  wrappedRange = btn.dataset.range;
  document.querySelectorAll('.wrapped-tab').forEach((b) => b.classList.toggle('active', b === btn));
  renderWrapped();
});

function updateNetworkBadge() {
  const pill = document.getElementById('network-status');
  const label = document.getElementById('network-label');
  pill.classList.toggle('is-offline', !navigator.onLine);
  label.textContent = 'v14';
}

window.addEventListener('online', updateNetworkBadge);
window.addEventListener('offline', updateNetworkBadge);

async function upgradeOldTracksMetadata() {
  let updated = false;
  for (const track of tracks) {
    if (!track.metaV3 && track.blob) {
      const blob = track.blob instanceof Blob ? track.blob : new Blob([track.blob], { type: track.mimeType || 'audio/mpeg' });
      const parsed = await parseAudioMetadata(blob, track.fileName || `${track.artist} - ${track.title}`);
      if (parsed.coverDataUrl && !track.coverDataUrl) track.coverDataUrl = parsed.coverDataUrl;
      if (parsed.lyricsText && !track.lyricsText) track.lyricsText = parsed.lyricsText;
      if (parsed.title && track.title === 'Unknown') track.title = parsed.title;
      if (parsed.artist && track.artist === 'Nhạc Offline') track.artist = parsed.artist;
      track.metaV3 = true;
      await putTrackToDB(track);
      updated = true;
    }
  }
  if (updated) {
    tracks = await getAllTracks();
    renderLibrary();
  }
}

async function init() {
  if ('serviceWorker' in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        location.reload();
      }
    });
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  }

  ensurePlaybackAudioSession();
  setupMediaSessionHandlers();
  updateModeButtons();
  updateNetworkBadge();

  tracks = await getAllTracks();
  const removedDups = await deduplicateExistingTracks();
  if (isShuffle) {
    syncShuffleBagWithLibrary();
    if (shuffleBagIds.length === 0) refillShuffleBag(currentIndex);
  }
  renderLibrary();
  if (removedDups > 0) {
    showToast(`Đã tự gộp ${removedDups} bài bị trùng`);
  }

  // Restore last played track ready in Mini Player without auto-playing
  const lastId = parseInt(localStorage.getItem('norxfa_last_track_id') || '', 10);
  const lastTime = parseInt(localStorage.getItem('norxfa_last_time') || '0', 10);
  if (lastId) {
    const idx = tracks.findIndex((t) => t.id === lastId);
    if (idx !== -1) {
      await playTrack(idx, false, false);
      if (lastTime > 0 && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.min(lastTime, audio.duration);
      }
    }
  }

  upgradeOldTracksMetadata().catch(() => {});
}

init();


// ============================
// 10. V14 Stage / Ambient Mode
// ============================
const stageModalEl = document.getElementById('stage-modal');
const stageBgImgEl = document.getElementById('stage-bg-img');
const stagePopoverEl = document.getElementById('stage-popover');
const stageCarouselEl = document.getElementById('stage-carousel');
const sfArtCardEl = document.getElementById('sf-art-card');
const sfArtImgEl = document.getElementById('sf-art-img');
const sfTitleEl = document.getElementById('sf-title');
const sfArtistEl = document.getElementById('sf-artist');
const sfLyricsScrollEl = document.getElementById('sf-lyrics-scroll');
const sfLyricsEmptyEl = document.getElementById('sf-lyrics-empty');
const stPlayBtn = document.getElementById('st-play-btn');
const stShuffleBtn = document.getElementById('st-shuffle-btn');
const stRepeatBtn = document.getElementById('st-repeat-btn');
const stRepeatBadgeEl = document.getElementById('st-repeat-badge');
const stVinylBtn = document.getElementById('st-vinyl-btn');
const stLyricsBtn = document.getElementById('st-lyrics-btn');
const stFavBtn = document.getElementById('st-fav-btn');
const stThumbEl = document.getElementById('st-thumb');
const stTitleEl = document.getElementById('st-title');
const stArtistEl = document.getElementById('st-artist');
const stCurTimeEl = document.getElementById('st-cur-time');
const stDurTimeEl = document.getElementById('st-dur-time');
const stSeekEl = document.getElementById('st-seek');
const stSearchInputEl = document.getElementById('st-search-input');
const stSearchResultsEl = document.getElementById('st-search-results');

const STAGE_THEMES = {
  auto: null,
  sunset: '#ff7a18',
  ocean: '#0ea5e9',
  violet: '#8b5cf6',
  emerald: '#10b981',
  crimson: '#e11d48',
  obsidian: '#1e293b'
};

let stageOpen = false;
let stageStyle = localStorage.getItem('norxfa_stage_style') || 'classic';
let stageTheme = localStorage.getItem('norxfa_stage_theme') || 'auto';
let stageBgEnabled = localStorage.getItem('norxfa_stage_bg') !== 'false';
let lastStageLyricIdx = -1;
let stageClockTimer = null;

function updateStageClock() {
  const now = new Date();
  const days = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  document.getElementById('sc-date').textContent = `${days[now.getDay()]}, ${now.getDate()} THG ${now.getMonth() + 1}`;
  document.getElementById('sc-time').textContent = `${hh}:${mm}`;
}

function applyStageStyleAndTheme() {
  stageModalEl.classList.remove('mode-classic', 'mode-lyrics', 'mode-balanced');
  stageModalEl.classList.add(`mode-${stageStyle}`);
  document.querySelectorAll('.sp-option').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.style === stageStyle);
  });
  stLyricsBtn.classList.toggle('active', stageStyle === 'lyrics' || stageStyle === 'balanced');

  document.querySelectorAll('.sp-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.theme === stageTheme);
  });
  const bgToggle = document.getElementById('st-bg-toggle');
  if (bgToggle) bgToggle.checked = stageBgEnabled;
  stageModalEl.style.setProperty('--stage-bg-opacity', stageBgEnabled ? '0.8' : '0.0');

  if (STAGE_THEMES[stageTheme]) {
    stageModalEl.style.setProperty('--stage-tint', STAGE_THEMES[stageTheme]);
  } else {
    const autoCol = nowPlayingEl.style.getPropertyValue('--lyric-card-bg') || '#ff7a18';
    stageModalEl.style.setProperty('--stage-tint', autoCol);
  }
}

function syncStagePlayState() {
  const playing = !audio.paused && !audio.ended;
  stageModalEl.classList.toggle('is-paused', !playing);
  stPlayBtn.querySelector('.icon-play').classList.toggle('hidden', playing);
  stPlayBtn.querySelector('.icon-pause').classList.toggle('hidden', !playing);
  stShuffleBtn.classList.toggle('active', isShuffle);
  stRepeatBtn.classList.toggle('active', repeatMode !== 'off');
  stRepeatBadgeEl.classList.toggle('hidden', repeatMode !== 'one');
  stVinylBtn.classList.toggle('active', isVinylMode);
  sfArtCardEl.classList.toggle('is-vinyl', isVinylMode);
}

function renderStageCarousel() {
  if (!stageCarouselEl) return;
  stageCarouselEl.innerHTML = '';
  if (tracks.length === 0) return;

  const active = currentIndex >= 0 ? currentIndex : 0;
  const maxOffset = Math.min(3, Math.floor((tracks.length - 1) / 2));
  const seen = new Set();

  for (let offset = -maxOffset; offset <= maxOffset; offset++) {
    const idx = (active + offset + tracks.length) % tracks.length;
    if (seen.has(idx)) continue;
    seen.add(idx);
    const t = tracks[idx];
    const abs = Math.abs(offset);

    const card = document.createElement('div');
    card.className = 'sc-card';
    const tx = offset * (window.innerWidth < 720 ? 112 : 178);
    const scale = abs === 0 ? 1 : abs === 1 ? 0.84 : abs === 2 ? 0.68 : 0.56;
    const rotY = offset * -14;
    const opacity = abs === 0 ? 1 : abs === 1 ? 0.78 : abs === 2 ? 0.45 : 0.22;
    const z = 20 - abs;
    card.style.zIndex = String(z);
    card.style.opacity = String(opacity);
    card.style.filter = abs === 0 ? 'none' : `brightness(${Math.max(0.55, 1 - abs * 0.16)})`;
    card.style.transform = `translate(calc(-50% + ${tx}px), -50%) scale(${scale}) rotateY(${rotY}deg)`;

    const img = document.createElement('img');
    img.src = t.coverDataUrl || './icon-512.png';
    img.alt = '';
    card.appendChild(img);

    if (abs <= 1) {
      const info = document.createElement('div');
      info.className = 'sc-card-info';
      const ttl = document.createElement('div');
      ttl.className = 'sc-card-title';
      ttl.textContent = t.title;
      const art = document.createElement('div');
      art.className = 'sc-card-artist';
      art.textContent = t.artist;
      info.appendChild(ttl);
      info.appendChild(art);
      card.appendChild(info);
    }

    card.addEventListener('click', () => {
      if (idx === currentIndex) {
        togglePlayPause();
      } else {
        playTrack(idx);
      }
    });
    stageCarouselEl.appendChild(card);
  }
}

function renderStageLyrics(track) {
  sfLyricsScrollEl.innerHTML = '';
  sfLyricsScrollEl.scrollTop = 0;
  lastStageLyricIdx = -1;

  if (!track || currentParsedLyrics.length === 0) {
    sfLyricsScrollEl.classList.add('hidden');
    sfLyricsEmptyEl.classList.remove('hidden');
    return;
  }

  sfLyricsEmptyEl.classList.add('hidden');
  sfLyricsScrollEl.classList.remove('hidden');

  const frag = document.createDocumentFragment();
  currentParsedLyrics.forEach((line, idx) => {
    const div = document.createElement('div');
    div.className = 'sf-lyric-line' + (line.time === null ? ' is-plain' : '');
    div.textContent = line.text;
    if (line.time !== null) {
      div.addEventListener('click', () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (track.duration || 9999);
        const target = Math.max(0, Math.min(line.time, dur - 0.2));
        try { audio.currentTime = target; } catch (_) {}
        lastStageLyricIdx = -99;
        syncStageLyrics(target, true);
        syncMediaPositionState();
        if (audio.paused) {
          shouldBePlaying = true;
          safeResumeAudio().catch(() => {});
        }
      });
    }
    frag.appendChild(div);
  });
  sfLyricsScrollEl.appendChild(frag);
}

function syncStageLyrics(currentTime, instant = false) {
  if (!stageOpen || currentParsedLyrics.length === 0) return;
  if (currentParsedLyrics[0].time === null) return;

  let activeIdx = -1;
  for (let i = 0; i < currentParsedLyrics.length; i++) {
    if (currentParsedLyrics[i].time <= currentTime + 0.15) activeIdx = i;
    else break;
  }

  if (activeIdx !== lastStageLyricIdx) {
    lastStageLyricIdx = activeIdx;
    const nodes = sfLyricsScrollEl.querySelectorAll('.sf-lyric-line');
    let activeNode = null;
    nodes.forEach((n, idx) => {
      const isCur = idx === activeIdx;
      n.classList.toggle('is-current', isCur);
      n.classList.toggle('is-past', activeIdx >= 0 && idx < activeIdx);
      if (isCur) activeNode = n;
    });
    if (activeNode) {
      const top = Math.max(0, activeNode.offsetTop - sfLyricsScrollEl.clientHeight * 0.36);
      sfLyricsScrollEl.scrollTo({ top, behavior: instant ? 'auto' : 'smooth' });
    } else if (activeIdx === -1) {
      sfLyricsScrollEl.scrollTop = 0;
    }
  }
}

function updateStageUI(track) {
  if (!track) return;
  const cover = track.coverDataUrl || './icon-512.png';
  stageBgImgEl.src = cover;
  sfArtImgEl.src = cover;
  sfTitleEl.textContent = track.title;
  sfArtistEl.textContent = track.artist;
  stThumbEl.src = track.coverDataUrl || './icon-192.png';
  stTitleEl.textContent = track.title;
  stArtistEl.textContent = track.artist;
  stDurTimeEl.textContent = formatTime(track.duration);
  stFavBtn.classList.toggle('is-fav', Boolean(track.isFavorite));
  renderStageCarousel();
  renderStageLyrics(track);
  applyStageStyleAndTheme();
  syncStagePlayState();
}

function openStageModal() {
  stageOpen = true;
  stageModalEl.classList.remove('hidden');
  stageModalEl.setAttribute('aria-hidden', 'false');
  updateStageClock();
  clearInterval(stageClockTimer);
  stageClockTimer = setInterval(updateStageClock, 15000);
  if (currentIndex >= 0 && tracks[currentIndex]) {
    updateStageUI(tracks[currentIndex]);
    const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    requestAnimationFrame(() => syncStageLyrics(t, true));
  } else {
    renderStageCarousel();
    applyStageStyleAndTheme();
    syncStagePlayState();
  }
}

function closeStageModal() {
  stageOpen = false;
  stagePopoverEl.classList.add('hidden');
  stSearchResultsEl.classList.add('hidden');
  stageModalEl.classList.add('hidden');
  stageModalEl.setAttribute('aria-hidden', 'true');
  clearInterval(stageClockTimer);
}

// Wrap existing UI hooks cleanly without touching v13 core audio logic
const _origUpdatePlayPauseIcons = updatePlayPauseIcons;
updatePlayPauseIcons = function () {
  _origUpdatePlayPauseIcons();
  syncStagePlayState();
};

const _origUpdateModeButtons = updateModeButtons;
updateModeButtons = function () {
  _origUpdateModeButtons();
  syncStagePlayState();
};

const _origUpdateNowPlayingUI = updateNowPlayingUI;
updateNowPlayingUI = async function (track) {
  await _origUpdateNowPlayingUI(track);
  updateStageUI(track);
};

const _origSyncLyricsScroll = syncLyricsScroll;
syncLyricsScroll = function (currentTime, instant) {
  _origSyncLyricsScroll(currentTime, instant);
  syncStageLyrics(currentTime, instant);
};

const _origRenderLyricsForTrack = renderLyricsForTrack;
renderLyricsForTrack = function (track) {
  _origRenderLyricsForTrack(track);
  if (stageOpen) renderStageLyrics(track);
};

// Stage Listeners
document.getElementById('open-stage-btn').addEventListener('click', openStageModal);
document.getElementById('st-close-btn').addEventListener('click', closeStageModal);
document.getElementById('st-top-prev').addEventListener('click', playPrev);
document.getElementById('st-top-next').addEventListener('click', () => playNext(false));
stPlayBtn.addEventListener('click', togglePlayPause);
document.getElementById('st-prev-btn').addEventListener('click', playPrev);
document.getElementById('st-next-btn').addEventListener('click', () => playNext(false));
stShuffleBtn.addEventListener('click', toggleShuffle);
stRepeatBtn.addEventListener('click', () => npRepeatBtn.click());
stVinylBtn.addEventListener('click', () => npVinylBtn.click());
stFavBtn.addEventListener('click', () => {
  if (currentIndex >= 0 && tracks[currentIndex]) {
    toggleFavoriteTrack(tracks[currentIndex]).then(() => {
      if (currentIndex >= 0 && tracks[currentIndex]) {
        stFavBtn.classList.toggle('is-fav', Boolean(tracks[currentIndex].isFavorite));
      }
    });
  }
});

stLyricsBtn.addEventListener('click', () => {
  stageStyle = stageStyle === 'lyrics' ? 'classic' : 'lyrics';
  localStorage.setItem('norxfa_stage_style', stageStyle);
  applyStageStyleAndTheme();
  if (stageStyle !== 'classic') {
    lastStageLyricIdx = -99;
    requestAnimationFrame(() => syncStageLyrics(audio.currentTime || 0, true));
  }
});

document.getElementById('st-style-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  stagePopoverEl.classList.toggle('hidden');
});

stagePopoverEl.addEventListener('click', (e) => e.stopPropagation());
stageModalEl.addEventListener('click', () => {
  stagePopoverEl.classList.add('hidden');
  stSearchResultsEl.classList.add('hidden');
});

document.querySelectorAll('.sp-option').forEach((btn) => {
  btn.addEventListener('click', () => {
    stageStyle = btn.dataset.style;
    localStorage.setItem('norxfa_stage_style', stageStyle);
    applyStageStyleAndTheme();
    if (stageStyle !== 'classic') {
      lastStageLyricIdx = -99;
      requestAnimationFrame(() => syncStageLyrics(audio.currentTime || 0, true));
    }
  });
});

document.querySelectorAll('.sp-swatch').forEach((btn) => {
  btn.addEventListener('click', () => {
    stageTheme = btn.dataset.theme;
    localStorage.setItem('norxfa_stage_theme', stageTheme);
    applyStageStyleAndTheme();
  });
});

document.getElementById('st-bg-toggle').addEventListener('change', (e) => {
  stageBgEnabled = e.target.checked;
  localStorage.setItem('norxfa_stage_bg', String(stageBgEnabled));
  applyStageStyleAndTheme();
});

stSeekEl.addEventListener('input', () => {
  isSeeking = true;
  if (Number.isFinite(audio.duration)) {
    stCurTimeEl.textContent = formatTime((parseFloat(stSeekEl.value) / 100) * audio.duration);
  }
});
stSeekEl.addEventListener('change', () => {
  if (Number.isFinite(audio.duration)) {
    audio.currentTime = (parseFloat(stSeekEl.value) / 100) * audio.duration;
    syncMediaPositionState();
  }
  isSeeking = false;
});

audio.addEventListener('timeupdate', () => {
  if (!stageOpen || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  if (!isSeeking) {
    stSeekEl.value = (audio.currentTime / audio.duration) * 100;
    stCurTimeEl.textContent = formatTime(audio.currentTime);
    stDurTimeEl.textContent = formatTime(audio.duration);
  }
});

// Quick Search in Stage
stSearchInputEl.addEventListener('click', (e) => e.stopPropagation());
stSearchInputEl.addEventListener('input', () => {
  const q = stSearchInputEl.value.trim().toLowerCase();
  if (!q) {
    stSearchResultsEl.classList.add('hidden');
    return;
  }
  const hits = tracks.filter((t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)).slice(0, 8);
  stSearchResultsEl.innerHTML = '';
  if (hits.length === 0) {
    stSearchResultsEl.innerHTML = '<div class="st-res-row"><div class="st-res-artist">Không tìm thấy bài hát</div></div>';
  } else {
    hits.forEach((t) => {
      const row = document.createElement('div');
      row.className = 'st-res-row';
      row.innerHTML = `<img src="${t.coverDataUrl || './icon-192.png'}" alt="" /><div class="st-res-info"><div class="st-res-title"></div><div class="st-res-artist"></div></div>`;
      row.querySelector('.st-res-title').textContent = t.title;
      row.querySelector('.st-res-artist').textContent = t.artist;
      row.addEventListener('click', () => {
        const idx = tracks.findIndex((x) => x.id === t.id);
        if (idx !== -1) playTrack(idx);
        stSearchInputEl.value = '';
        stSearchResultsEl.classList.add('hidden');
      });
      stSearchResultsEl.appendChild(row);
    });
  }
  stSearchResultsEl.classList.remove('hidden');
});

// Touch swipe left/right on Carousel
let scStartX = 0;
stageCarouselEl.addEventListener('touchstart', (e) => {
  scStartX = e.touches[0].clientX;
}, { passive: true });
stageCarouselEl.addEventListener('touchend', (e) => {
  const dx = e.changedTouches[0].clientX - scStartX;
  if (Math.abs(dx) > 48) {
    if (dx < 0) playNext(false);
    else playPrev();
  }
}, { passive: true });

// Desktop keyboard shortcuts in Stage mode
document.addEventListener('keydown', (e) => {
  if (!stageOpen || document.activeElement === stSearchInputEl) return;
  if (e.code === 'Space') {
    e.preventDefault();
    togglePlayPause();
  } else if (e.code === 'ArrowRight') {
    playNext(false);
  } else if (e.code === 'ArrowLeft') {
    playPrev();
  } else if (e.code === 'Escape') {
    if (!stagePopoverEl.classList.contains('hidden')) stagePopoverEl.classList.add('hidden');
    else closeStageModal();
  }
});

window.addEventListener('resize', () => {
  if (stageOpen && stageStyle === 'classic') renderStageCarousel();
});
