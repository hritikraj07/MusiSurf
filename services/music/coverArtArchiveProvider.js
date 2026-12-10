'use strict';

/**
 * Cover Art Archive Provider
 * Official endpoint: https://coverartarchive.org/
 * Joint MusicBrainz + Internet Archive project. No API key required.
 */

const CAA_BASE = 'https://coverartarchive.org';
const USER_AGENT = process.env.MUSICBRAINZ_USER_AGENT || 'MusiSurf/2.0.0 ( https://musisurf.app; support@musisurf.app )';

const cache = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;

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
 * Fetch front cover art URL for a MusicBrainz Release MBID
 * Returns { available, frontUrl, thumbnails } or null
 */
async function getReleaseCoverArt(releaseMbid) {
  if (!releaseMbid || typeof releaseMbid !== 'string') return null;

  const cacheKey = `caa:${releaseMbid}`;
  const cached = getCache(cacheKey);
  if (cached !== null) return cached;

  try {
    const res = await fetch(`${CAA_BASE}/release/${encodeURIComponent(releaseMbid)}`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(3500)
    });

    if (!res.ok) {
      setCache(cacheKey, { available: false, frontUrl: null });
      return { available: false, frontUrl: null };
    }

    const data = await res.json();
    const images = Array.isArray(data?.images) ? data.images : [];
    const front = images.find(img => img.front) || images[0];
    if (!front) {
      const emptyResult = { available: false, frontUrl: null };
      setCache(cacheKey, emptyResult);
      return emptyResult;
    }

    const frontUrl = front.thumbnails?.['500'] || front.thumbnails?.large || front.image || null;
    const result = {
      available: Boolean(frontUrl),
      frontUrl: frontUrl ? frontUrl.replace(/^http:\/\//i, 'https://') : null,
      thumbnails: {
        small: (front.thumbnails?.['250'] || front.thumbnails?.small || '').replace(/^http:\/\//i, 'https://'),
        medium: (front.thumbnails?.['500'] || front.thumbnails?.large || '').replace(/^http:\/\//i, 'https://'),
        large: (front.thumbnails?.['1200'] || front.image || '').replace(/^http:\/\//i, 'https://')
      }
    };
    setCache(cacheKey, result);
    return result;
  } catch (err) {
    return { available: false, frontUrl: null };
  }
}

module.exports = {
  getReleaseCoverArt
};
