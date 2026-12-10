'use strict';

/**
 * Deezer Public Catalog API Provider (Server-Side Metadata & Related Artists Only)
 * Official endpoint: https://api.deezer.com/
 * Public search/track/album/artist endpoints require no API key.
 * Rate limit: ~50 requests per 5 seconds per IP.
 * Note: Never uses 30s preview URLs as full-song streams; strictly metadata, ISRC, artwork & related artists.
 */

const DEEZER_BASE = 'https://api.deezer.com';

const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 400;

let tokenBucket = 40;
let lastRefill = Date.now();

function consumeToken() {
  const now = Date.now();
  if (now - lastRefill >= 5000) {
    tokenBucket = 40;
    lastRefill = now;
  }
  if (tokenBucket <= 0) return false;
  tokenBucket--;
  return true;
}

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

async function deezerFetch(endpoint, timeoutMs = 3500) {
  if (!consumeToken()) return null;
  try {
    const res = await fetch(`${DEEZER_BASE}${endpoint}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.error) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function mapDeezerTrack(t) {
  if (!t || !t.title) return null;
  return {
    provider: 'deezer',
    deezerId: t.id,
    title: t.title,
    titleShort: t.title_short || t.title,
    artist: t.artist?.name || '',
    deezerArtistId: t.artist?.id || null,
    album: t.album?.title || null,
    deezerAlbumId: t.album?.id || null,
    image: t.album?.cover_big || t.album?.cover_medium || t.album?.cover || null,
    duration: Number(t.duration || 0),
    rank: Number(t.rank || 0),
    isrc: t.isrc || null,
    releaseDate: t.release_date || null,
    explicit: Boolean(t.explicit_lyrics)
  };
}

/**
 * Search Deezer track catalog for metadata enrichment & related discovery
 */
async function searchTracks(query, limit = 10) {
  const q = (query || '').trim();
  if (!q) return [];
  const cacheKey = `dz_search:${q.toLowerCase()}:${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const data = await deezerFetch(`/search/track?q=${encodeURIComponent(q)}&limit=${Math.min(25, limit)}`);
  const list = Array.isArray(data?.data) ? data.data.map(mapDeezerTrack).filter(Boolean) : [];
  setCache(cacheKey, list);
  return list;
}

/**
 * Fetch detailed Deezer track metadata (includes ISRC, release_date, contributors)
 */
async function getTrackDetails(deezerId) {
  if (!deezerId) return null;
  const cacheKey = `dz_track:${deezerId}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const data = await deezerFetch(`/track/${encodeURIComponent(deezerId)}`);
  if (!data || !data.id) return null;

  const contributors = Array.isArray(data.contributors) ? data.contributors.map(c => c.name).filter(Boolean) : [];
  const mapped = {
    ...mapDeezerTrack(data),
    featuredArtists: contributors.filter(name => name.toLowerCase() !== (data.artist?.name || '').toLowerCase()),
    allArtists: contributors.length > 0 ? contributors : (data.artist?.name ? [data.artist.name] : []),
    isrc: data.isrc || null,
    releaseDate: data.release_date || null
  };
  setCache(cacheKey, mapped);
  return mapped;
}

/**
 * Fetch related artists for a Deezer artist ID
 */
async function getRelatedArtists(deezerArtistId, limit = 6) {
  if (!deezerArtistId) return [];
  const cacheKey = `dz_rel_art:${deezerArtistId}:${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const data = await deezerFetch(`/artist/${encodeURIComponent(deezerArtistId)}/related?limit=${limit}`);
  const list = Array.isArray(data?.data)
    ? data.data.map(a => ({ id: a.id, name: a.name, image: a.picture_medium || a.picture })).filter(a => a.name)
    : [];
  setCache(cacheKey, list);
  return list;
}

module.exports = {
  searchTracks,
  getTrackDetails,
  getRelatedArtists
};
