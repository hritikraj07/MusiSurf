'use strict';

/**
 * MusicBrainz WS/2 API Provider
 * Official endpoint: https://musicbrainz.org/ws/2/
 * No API key required. Enforces descriptive User-Agent and ~1 req/sec rate limiting.
 */

const MB_BASE = 'https://musicbrainz.org/ws/2';
const USER_AGENT = process.env.MUSICBRAINZ_USER_AGENT || 'MusiSurf/2.0.0 ( https://musisurf.app; support@musisurf.app )';

const cache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX = 400;

let lastRequestTime = 0;
let rateQueue = Promise.resolve();

function setCache(key, value) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  cache.set(key, { value, timestamp: Date.now() });
}

function getCache(key) {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.timestamp < CACHE_TTL_MS) {
    return entry.value;
  }
  if (entry) cache.delete(key);
  return null;
}

/**
 * Serialize outgoing MusicBrainz requests to respect 1 req/sec limit
 */
async function mbFetchJson(url, timeoutMs = 4000, maxRetries = 1) {
  const run = async () => {
    const wait = Math.max(0, 1050 - (Date.now() - lastRequestTime));
    if (wait > 0) {
      await new Promise(r => setTimeout(r, wait));
    }
    lastRequestTime = Date.now();

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'application/json'
          },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (res.status === 503 || res.status === 429) {
          if (attempt < maxRetries) {
            await new Promise(r => setTimeout(r, 1100 * (attempt + 1)));
            lastRequestTime = Date.now();
            continue;
          }
          return null;
        }
        if (!res.ok) return null;
        return await res.json();
      } catch (err) {
        if (attempt >= maxRetries) return null;
      }
    }
    return null;
  };

  // Non-blocking queue chain with safe error isolation
  const queued = rateQueue.then(run, run);
  rateQueue = queued.catch(() => {});
  return queued;
}

function escapeLucene(str) {
  return String(str || '').replace(/([+\-&|!(){}\[\]^"~*?:\\/])/g, '\\$1').trim();
}

function mapRecording(rec) {
  if (!rec || !rec.id) return null;
  const credits = Array.isArray(rec['artist-credit']) ? rec['artist-credit'] : [];
  const artists = credits
    .map(c => (c.artist && c.artist.name) || c.name || '')
    .filter(Boolean);
  const artistMbids = credits
    .map(c => c.artist && c.artist.id)
    .filter(Boolean);

  const releases = Array.isArray(rec.releases) ? rec.releases : [];
  // Prefer official album release over compilations/bootlegs
  const sortedReleases = [...releases].sort((a, b) => {
    const aOfficial = a.status === 'Official' ? 2 : 0;
    const bOfficial = b.status === 'Official' ? 2 : 0;
    const aAlbum = a['release-group']?.['primary-type'] === 'Album' ? 2 : 0;
    const bAlbum = b['release-group']?.['primary-type'] === 'Album' ? 2 : 0;
    return (bOfficial + bAlbum) - (aOfficial + aAlbum);
  });

  const bestRelease = sortedReleases[0] || null;
  const isrcs = Array.isArray(rec.isrcs) ? rec.isrcs : [];
  const tags = Array.isArray(rec.tags)
    ? [...rec.tags].sort((a, b) => (b.count || 0) - (a.count || 0)).map(t => t.name).slice(0, 4)
    : [];

  return {
    provider: 'musicbrainz',
    recordingId: rec.id,
    mbid: rec.id,
    title: rec.title || '',
    artist: artists[0] || '',
    featuredArtists: artists.slice(1),
    allArtists: artists,
    artistMbid: artistMbids[0] || null,
    artistMbids,
    album: bestRelease ? bestRelease.title : null,
    releaseMbid: bestRelease ? bestRelease.id : null,
    releaseDate: rec['first-release-date'] || bestRelease?.date || null,
    duration: rec.length ? Math.round(rec.length / 1000) : null,
    isrc: isrcs[0] || null,
    isrcs,
    genre: tags[0] || null,
    genres: tags,
    disambiguation: rec.disambiguation || '',
    mbScore: typeof rec.score === 'number' ? rec.score : 100
  };
}

/**
 * Search MusicBrainz recordings using title and optional artist
 */
async function searchRecordings(titleQuery, artistQuery = '', limit = 8) {
  const cleanTitle = (titleQuery || '').trim();
  const cleanArtist = (artistQuery || '').trim();
  if (!cleanTitle) return [];

  const cacheKey = `mb_search:${cleanTitle.toLowerCase()}|${cleanArtist.toLowerCase()}|${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  let luceneQuery = `recording:"${escapeLucene(cleanTitle)}"`;
  if (cleanArtist) {
    luceneQuery += ` AND artist:"${escapeLucene(cleanArtist)}"`;
  }
  const url = `${MB_BASE}/recording/?query=${encodeURIComponent(luceneQuery)}&limit=${Math.min(25, limit)}&fmt=json`;
  const data = await mbFetchJson(url);

  const list = Array.isArray(data?.recordings)
    ? data.recordings.map(mapRecording).filter(Boolean)
    : [];

  setCache(cacheKey, list);
  return list;
}

/**
 * Direct ISRC lookup
 */
async function lookupByIsrc(isrc) {
  const clean = String(isrc || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length < 10) return [];

  const cacheKey = `mb_isrc:${clean}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const url = `${MB_BASE}/isrc/${encodeURIComponent(clean)}?inc=releases+artist-credits+tags&fmt=json`;
  const data = await mbFetchJson(url);

  const list = Array.isArray(data?.recordings)
    ? data.recordings.map(r => mapRecording({ ...r, isrcs: [clean] })).filter(Boolean)
    : [];

  setCache(cacheKey, list);
  return list;
}

/**
 * Lookup detailed recording metadata by MBID
 */
async function getRecordingByMbid(mbid) {
  if (!mbid || typeof mbid !== 'string') return null;
  const cacheKey = `mb_rec:${mbid}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const url = `${MB_BASE}/recording/${encodeURIComponent(mbid)}?inc=releases+isrcs+artist-credits+tags&fmt=json`;
  const data = await mbFetchJson(url);
  const mapped = mapRecording(data);
  if (mapped) setCache(cacheKey, mapped);
  return mapped;
}

module.exports = {
  searchRecordings,
  lookupByIsrc,
  getRecordingByMbid
};
