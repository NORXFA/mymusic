// ============================
// 1. IndexedDB Storage Layer
// ============================
const DB_NAME = 'MyMusicOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllTracks() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function addTrackToDB(track) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).add(track);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function deleteTrackFromDB(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ============================
// 2. Helpers & ID3v2 Parser
// ============================
function inferMimeType(file) {
  if (file.type && file.type.startsWith('audio/')) {
    return file.type === 'audio/x-m4a' ? 'audio/mp4' : file.type;
  }
  const ext = file.name.split('.').pop().toLowerCase();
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
  const clean = filename.replace(/\.[^/.]+$/, '').trim();
  const parts = clean.split(' - ');
  if (parts.length >= 2) {
    return {
      artist: parts[0].trim(),
      title: parts.slice(1).join(' - ').trim()
    };
  }
  return { artist: 'Nhạc Offline', title: clean };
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

async function parseID3v2(file) {
  const fallback = parseFilenameMeta(file.name);
  const meta = { title: fallback.title, artist: fallback.artist, album: 'Thư viện Offline', coverDataUrl: null };

  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return meta;

    const version = head[3];
    const tagSize =
      ((head[6] & 0x7f) << 21) |
      ((head[7] & 0x7f) << 14) |
      ((head[8] & 0x7f) << 7) |
      (head[9] & 0x7f);

    const readLimit = Math.min(tagSize + 10, 1024 * 1024 * 2);
    const buf = new Uint8Array(await file.slice(10, readLimit).arrayBuffer());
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
          const imgBlob = new Blob([data.slice(p)], { type: mime });
          meta.coverDataUrl = await new Promise((res) => {
            const reader = new FileReader();
            reader.onload = () => res(reader.result);
            reader.onerror = () => res(null);
            reader.readAsDataURL(imgBlob);
          });
        }
      }
      offset += frameSize;
    }
  } catch (_) {}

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
// 3. Player State & Elements
// ============================
const audio = document.getElementById('audio-player');
const trackListEl = document.getElementById('track-list');
const emptyStateEl = document.getElementById('empty-state');
const libraryStatsEl = document.getElementById('library-stats');
const searchInputEl = document.getElementById('search-input');
const fileInputEl = document.getElementById('file-input');

const miniPlayerEl = document.getElementById('mini-player');
const miniCoverEl = document.getElementById('mini-cover');
const miniTitleEl = document.getElementById('mini-title');
const miniArtistEl = document.getElementById('mini-artist');
const miniProgressFillEl = document.getElementById('mini-progress-fill');
const miniPlayBtn = document.getElementById('mini-play-btn');
const miniNextBtn = document.getElementById('mini-next-btn');

const nowPlayingEl = document.getElementById('now-playing');
const npArtworkEl = document.getElementById('np-artwork');
const npTitleEl = document.getElementById('np-title');
const npArtistEl = document.getElementById('np-artist');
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

let tracks = [];
let currentIndex = -1;
let currentObjectUrl = null;
let isShuffle = localStorage.getItem('mymusic_shuffle') === 'true';
let repeatMode = localStorage.getItem('mymusic_repeat') || 'all'; // 'off' | 'all' | 'one'
let shuffleBag = [];
let playHistory = [];
let isSeeking = false;
let isTogglingPlay = false;

// ============================
// 4. UI Rendering (Zero-jank)
// ============================
function renderLibrary() {
  const q = searchInputEl.value.trim().toLowerCase();
  const filtered = tracks.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      t.artist.toLowerCase().includes(q)
  );

  const totalBytes = tracks.reduce((sum, t) => sum + (t.size || 0), 0);
  const totalMB = (totalBytes / (1024 * 1024)).toFixed(1);
  libraryStatsEl.textContent = `${tracks.length} bài hát • ${totalMB} MB`;

  if (tracks.length === 0) {
    emptyStateEl.classList.remove('hidden');
    trackListEl.innerHTML = '';
    return;
  }

  emptyStateEl.classList.add('hidden');
  const frag = document.createDocumentFragment();
  const currentTrackId = currentIndex >= 0 && tracks[currentIndex] ? tracks[currentIndex].id : null;

  filtered.forEach((track) => {
    const li = document.createElement('li');
    li.className = 'track-item' + (track.id === currentTrackId ? ' is-active' : '');
    li.dataset.trackId = String(track.id);

    const img = document.createElement('img');
    img.className = 'track-cover';
    img.src = track.coverDataUrl || './icon-192.png';
    img.alt = '';
    img.loading = 'lazy';

    const info = document.createElement('div');
    info.className = 'track-info';

    const title = document.createElement('div');
    title.className = 'track-title';
    title.textContent = track.title;

    const sub = document.createElement('div');
    sub.className = 'track-sub';
    sub.textContent = `${track.artist} • ${formatTime(track.duration)}`;

    info.appendChild(title);
    info.appendChild(sub);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'track-delete';
    delBtn.ariaLabel = 'Xóa bài hát';
    delBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>';

    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDeleteTrack(track.id);
    });

    li.addEventListener('click', () => {
      const idx = tracks.findIndex((t) => t.id === track.id);
      if (idx !== -1) playTrack(idx);
    });

    li.appendChild(img);
    li.appendChild(info);
    li.appendChild(delBtn);
    frag.appendChild(li);
  });

  trackListEl.innerHTML = '';
  trackListEl.appendChild(frag);
}

function updateActiveTrackHighlight() {
  const currentTrackId = currentIndex >= 0 && tracks[currentIndex] ? String(tracks[currentIndex].id) : null;
  const items = trackListEl.querySelectorAll('.track-item');
  items.forEach((li) => {
    li.classList.toggle('is-active', li.dataset.trackId === currentTrackId);
  });
}

function updatePlayPauseIcons() {
  const playing = !audio.paused && !audio.ended;
  [miniPlayBtn, npPlayBtn].forEach((btn) => {
    btn.querySelector('.icon-play').classList.toggle('hidden', playing);
    btn.querySelector('.icon-pause').classList.toggle('hidden', !playing);
  });
}

function updateNowPlayingUI(track) {
  const cover = track.coverDataUrl || './icon-512.png';
  miniPlayerEl.classList.remove('hidden');
  miniCoverEl.src = track.coverDataUrl || './icon-192.png';
  miniTitleEl.textContent = track.title;
  miniArtistEl.textContent = track.artist;

  npArtworkEl.src = cover;
  npTitleEl.textContent = track.title;
  npArtistEl.textContent = track.artist;
  npDurationEl.textContent = formatTime(track.duration);
}

function updateModeButtons() {
  shuffleBtn.classList.toggle('active', isShuffle);
  npShuffleBtn.classList.toggle('active', isShuffle);
  npRepeatBtn.classList.toggle('active', repeatMode !== 'off');
  repeatOneBadge.classList.toggle('hidden', repeatMode !== 'one');
}

// ============================
// 5. Shuffle Queue & Playback
// ============================
function refillShuffleBag(excludeIndex = -1) {
  const pool = [];
  for (let i = 0; i < tracks.length; i++) {
    if (i !== excludeIndex) pool.push(i);
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  shuffleBag = pool;
}

function createTrackObjectUrl(track) {
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
  const blob =
    track.blob instanceof Blob
      ? track.blob
      : new Blob([track.blob], { type: track.mimeType || 'audio/mpeg' });
  currentObjectUrl = URL.createObjectURL(blob);
  return currentObjectUrl;
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;

  const artSrc = track.coverDataUrl || new URL('./icon-512.png', location.href).href;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || 'MyMusic Offline',
    artwork: [{ src: artSrc, sizes: '512x512', type: 'image/png' }]
  });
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
  const track = tracks[currentIndex];

  // If iOS Safari unloaded the blob buffer while paused, rebind & restore position
  if (audio.error || audio.readyState === 0 || !audio.src) {
    const resumeAt = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    audio.src = createTrackObjectUrl(track);
    audio.load();
    await new Promise((resolve) => {
      const done = () => resolve();
      audio.addEventListener('canplay', done, { once: true });
      setTimeout(done, 400);
    });
    if (resumeAt > 0 && Number.isFinite(audio.duration)) {
      audio.currentTime = Math.min(resumeAt, audio.duration);
    }
  }

  await audio.play();
  updatePlayPauseIcons();
  syncMediaPositionState();
}

async function playTrack(index, recordHistory = true) {
  if (index < 0 || index >= tracks.length) return;

  if (recordHistory && currentIndex >= 0 && currentIndex !== index) {
    playHistory.push(currentIndex);
    if (playHistory.length > 50) playHistory.shift();
  }

  currentIndex = index;
  const track = tracks[currentIndex];

  audio.src = createTrackObjectUrl(track);
  updateNowPlayingUI(track);
  updateMediaSession(track);
  updateActiveTrackHighlight();

  try {
    await audio.play();
    updatePlayPauseIcons();
    syncMediaPositionState();
  } catch (err) {
    console.warn('Playback blocked or failed:', err);
    updatePlayPauseIcons();
  }
}

async function togglePlayPause() {
  if (tracks.length === 0 || isTogglingPlay) return;
  if (currentIndex === -1) {
    if (isShuffle) {
      refillShuffleBag();
      playTrack(shuffleBag.length ? shuffleBag.pop() : 0);
    } else {
      playTrack(0);
    }
    return;
  }

  isTogglingPlay = true;
  try {
    if (audio.paused) {
      await safeResumeAudio();
    } else {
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
  if (auto && repeatMode === 'one') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }

  if (isShuffle && tracks.length > 1) {
    if (shuffleBag.length === 0) {
      if (auto && repeatMode === 'off') {
        updatePlayPauseIcons();
        return;
      }
      refillShuffleBag(currentIndex);
    }
    const nextIdx = shuffleBag.pop();
    if (nextIdx !== undefined) {
      playTrack(nextIdx);
      return;
    }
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
    ['play', () => safeResumeAudio().catch(() => {})],
    ['pause', () => {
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
// 6. File Import & Deletion
// ============================
fileInputEl.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;

  showToast(`Đang nhập ${files.length} bài hát...`);
  let addedCount = 0;

  for (const file of files) {
    try {
      const mimeType = inferMimeType(file);
      const blob = new Blob([await file.arrayBuffer()], { type: mimeType });
      const [meta, duration] = await Promise.all([
        parseID3v2(file),
        getAudioDuration(blob)
      ]);

      await addTrackToDB({
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        coverDataUrl: meta.coverDataUrl,
        duration,
        mimeType,
        size: file.size,
        addedAt: Date.now(),
        blob
      });
      addedCount++;
    } catch (err) {
      console.error('Failed to import file:', file.name, err);
    }
  }

  fileInputEl.value = '';
  tracks = await getAllTracks();
  if (isShuffle) refillShuffleBag(currentIndex);
  renderLibrary();
  showToast(`Đã lưu ${addedCount} bài hát offline`);
});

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
    nowPlayingEl.classList.add('hidden');
  } else if (idx < currentIndex) {
    currentIndex--;
  }

  if (isShuffle) refillShuffleBag(currentIndex);
  renderLibrary();
  showToast('Đã xóa bài hát');
}

// ============================
// 7. Events & Initialization
// ============================
audio.addEventListener('play', () => {
  updatePlayPauseIcons();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = 'playing';
  }
});

audio.addEventListener('pause', () => {
  updatePlayPauseIcons();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = 'paused';
  }
});

audio.addEventListener('ended', () => playNext(true));

audio.addEventListener('timeupdate', () => {
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const pct = (audio.currentTime / audio.duration) * 100;
  miniProgressFillEl.style.width = `${pct}%`;

  if (!isSeeking) {
    npSeekEl.value = pct;
    npCurrentTimeEl.textContent = formatTime(audio.currentTime);
    npDurationEl.textContent = formatTime(audio.duration);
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
  e.stopPropagation();
  togglePlayPause();
});

miniNextBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  playNext(false);
});

document.getElementById('mini-player-open').addEventListener('click', () => {
  nowPlayingEl.classList.remove('hidden');
  nowPlayingEl.setAttribute('aria-hidden', 'false');
});

document.getElementById('np-collapse-btn').addEventListener('click', () => {
  nowPlayingEl.classList.add('hidden');
  nowPlayingEl.setAttribute('aria-hidden', 'true');
});

document.getElementById('np-delete-btn').addEventListener('click', () => {
  if (currentIndex >= 0 && tracks[currentIndex]) {
    handleDeleteTrack(tracks[currentIndex].id);
  }
});

npPlayBtn.addEventListener('click', togglePlayPause);
npPrevBtn.addEventListener('click', playPrev);
npNextBtn.addEventListener('click', () => playNext(false));

function toggleShuffle() {
  isShuffle = !isShuffle;
  localStorage.setItem('mymusic_shuffle', String(isShuffle));
  if (isShuffle) {
    refillShuffleBag(currentIndex);
  } else {
    shuffleBag = [];
  }
  updateModeButtons();
  showToast(isShuffle ? 'Đã bật phát ngẫu nhiên' : 'Đã tắt phát ngẫu nhiên');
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
    refillShuffleBag();
    playTrack(shuffleBag.length ? shuffleBag.pop() : 0);
  } else {
    playTrack(0);
  }
});

searchInputEl.addEventListener('input', renderLibrary);

function updateNetworkBadge() {
  const pill = document.getElementById('network-status');
  const label = document.getElementById('network-label');
  if (navigator.onLine) {
    pill.classList.remove('is-offline');
    label.textContent = 'Offline • v2.1';
  } else {
    pill.classList.add('is-offline');
    label.textContent = 'Offline • v2.1';
  }
}

window.addEventListener('online', updateNetworkBadge);
window.addEventListener('offline', updateNetworkBadge);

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

  setupMediaSessionHandlers();
  updateModeButtons();
  updateNetworkBadge();

  tracks = await getAllTracks();
  if (isShuffle) refillShuffleBag();
  renderLibrary();
}

init();
