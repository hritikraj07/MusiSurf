'use strict';

/**
 * Musixmatch Official API v1.1 Provider
 * Official portal: https://developer.musixmatch.com/
 * Base URL: https://api.musixmatch.com/ws/1.1/
 *
 * Security:
 * - Reads API key exclusively from process.env.MUSIXMATCH_API_KEY
 * - Never exposes API key in responses, frontend bundles, APK assets, or logs
 *
 * Licensing & Restrictions:
 * - Free developer plan returns up to 30% preview snippets for evaluation/non-commercial prototyping
 * - Commercial full/synced lyrics require an authorized Musixmatch commercial license
 * - Checks instrumental flags, restricted flags, territory restrictions, and copyright attribution
 */

const MXM_BASE = 'https://api.musixmatch.com/ws/1.1';
const { computeLyricsMatchScore } = require('../../scripts/lyrics_matcher');

const cache = new Map();
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const CACHE_MAX = 300;

function getApiKey() {
  const k = process.env.MUSIXMATCH_API_KEY;
  return (k && typeof k === 'string' && k.trim()) ? k.trim() : null;
}

function isConfigured() {
  return Boolean(getApiKey());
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

/**
 * Execute an authenticated Musixmatch WS/1.1 GET call (never logging query URL with apikey)
 */
async function callMusixmatch(method, params = {}, timeoutMs = 4500) {
  const apikey = getApiKey();
  if (!apikey) {
    return { statusCode: 401, errorCode: 'NO_API_KEY', body: null };
  }

  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  }
  sp.set('format', 'json');
  sp.set('apikey', apikey);

  try {
    const res = await fetch(`${MXM_BASE}/${method}?${sp.toString()}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      return {
        statusCode: res.status,
        errorCode: res.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR',
        body: null
      };
    }

    const json = await res.json();
    const header = json?.message?.header || {};
    const statusCode = Number(header.status_code || 500);
    const body = json?.message?.body || null;

    if (statusCode !== 200) {
      let errorCode = 'MXM_ERROR';
      if (statusCode === 401) errorCode = 'INVALID_CREDENTIALS';
      else if (statusCode === 402) errorCode = 'USAGE_LIMIT_REACHED';
      else if (statusCode === 403) errorCode = 'RESTRICTED';
      else if (statusCode === 404) errorCode = 'NOT_FOUND';
      else if (statusCode === 429) errorCode = 'RATE_LIMITED';
      return { statusCode, errorCode, body: null };
    }

    return { statusCode: 200, errorCode: null, body };
  } catch (err) {
    return {
      statusCode: 0,
      errorCode: err.name === 'TimeoutError' || err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      body: null
    };
  }
}

/**
 * Evaluate Musixmatch territory restriction payload against configured country
 */
function isTerritoryAllowed(lyricsObj, countryCode = (process.env.MUSIXMATCH_COUNTRY || 'IN')) {
  if (!lyricsObj || !lyricsObj.restrictions) return true;
  const r = lyricsObj.restrictions;
  const cc = String(countryCode || 'IN').toUpperCase();
  const allowed = Array.isArray(r.allowed) ? r.allowed.map(x => String(x).toUpperCase()) : null;
  const blocked = Array.isArray(r.blocked) ? r.blocked.map(x => String(x).toUpperCase()) : [];

  if (blocked.includes('XW') || blocked.includes(cc)) {
    if (!allowed || !allowed.includes(cc)) return false;
  }
  if (allowed && allowed.length > 0 && !allowed.includes('XW') && !allowed.includes(cc)) {
    return false;
  }
  return true;
}

/**
 * Match track via ISRC or title+artist+album and retrieve verified lyrics if permitted.
 */
async function findLyrics(targetMeta) {
  if (!isConfigured()) {
    return { configured: false, found: false, reason: 'NOT_CONFIGURED' };
  }

  const { title, rawTitle, artist, album, duration, isrc, musixmatchTrackId } = targetMeta;
  const cacheKey = `mxm:${isrc || ''}|${(title || '').toLowerCase()}|${(artist || '').toLowerCase()}|${Math.round(duration || 0)}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  let matchedTrack = null;

  // Step 1: Match exact track entity using ISRC first, then title + artist (+ album/duration)
  if (musixmatchTrackId) {
    const tRes = await callMusixmatch('track.get', { track_id: musixmatchTrackId });
    if (tRes.errorCode === 'INVALID_CREDENTIALS' || tRes.errorCode === 'RATE_LIMITED' || tRes.errorCode === 'USAGE_LIMIT_REACHED' || tRes.errorCode === 'TIMEOUT' || tRes.errorCode === 'NETWORK_ERROR') {
      return { configured: true, found: false, errorCode: tRes.errorCode };
    }
    matchedTrack = tRes.body?.track || null;
  }

  if (!matchedTrack && isrc) {
    const cleanIsrc = String(isrc).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanIsrc.length >= 10) {
      const iRes = await callMusixmatch('matcher.track.get', { track_isrc: cleanIsrc });
      if (iRes.errorCode === 'INVALID_CREDENTIALS' || iRes.errorCode === 'RATE_LIMITED' || iRes.errorCode === 'USAGE_LIMIT_REACHED' || iRes.errorCode === 'TIMEOUT' || iRes.errorCode === 'NETWORK_ERROR') {
        return { configured: true, found: false, errorCode: iRes.errorCode };
      }
      matchedTrack = iRes.body?.track || null;
    }
  }

  if (!matchedTrack && title) {
    const mRes = await callMusixmatch('matcher.track.get', {
      q_track: title,
      q_artist: artist || '',
      q_album: album || ''
    });
    if (mRes.errorCode === 'INVALID_CREDENTIALS' || mRes.errorCode === 'RATE_LIMITED' || mRes.errorCode === 'USAGE_LIMIT_REACHED' || mRes.errorCode === 'TIMEOUT' || mRes.errorCode === 'NETWORK_ERROR') {
      return { configured: true, found: false, errorCode: mRes.errorCode };
    }
    matchedTrack = mRes.body?.track || null;
  }

  if (!matchedTrack) {
    const notFoundRes = { configured: true, found: false, reason: 'NO_TRACK_MATCH' };
    setCache(cacheKey, notFoundRes);
    return notFoundRes;
  }

  // Verify candidate identity strictly so wrong version/artist never leaks
  const score = computeLyricsMatchScore({
    title: matchedTrack.track_name,
    artist: matchedTrack.artist_name,
    albumName: matchedTrack.album_name,
    duration: Number(matchedTrack.track_length || 0)
  }, {
    title,
    rawTitle: rawTitle || title,
    artist,
    album,
    duration
  });

  if (score < 68) {
    const mismatchRes = { configured: true, found: false, reason: 'LOW_CONFIDENCE_MATCH', matchScore: score };
    setCache(cacheKey, mismatchRes);
    return mismatchRes;
  }

  if (matchedTrack.instrumental === 1) {
    const instRes = { configured: true, found: false, isInstrumental: true, reason: 'INSTRUMENTAL' };
    setCache(cacheKey, instRes);
    return instRes;
  }

  if (matchedTrack.restricted === 1) {
    const restRes = { configured: true, found: false, restricted: true, reason: 'RESTRICTED' };
    setCache(cacheKey, restRes);
    return restRes;
  }

  if (matchedTrack.has_lyrics === 0 && matchedTrack.has_subtitles === 0) {
    const noLyrRes = { configured: true, found: false, reason: 'NO_LYRICS_AVAILABLE' };
    setCache(cacheKey, noLyrRes);
    return noLyrRes;
  }

  // Step 2: Fetch subtitle (if permitted) or lyrics body via track_id
  let syncedLyrics = null;
  if (matchedTrack.has_subtitles === 1) {
    const subRes = await callMusixmatch('track.subtitle.get', {
      track_id: matchedTrack.track_id,
      subtitle_format: 'lrc'
    });
    if (subRes.statusCode === 200 && subRes.body?.subtitle?.subtitle_body) {
      if (!isTerritoryAllowed(subRes.body.subtitle)) {
        return { configured: true, found: false, restricted: true, reason: 'TERRITORY_RESTRICTED' };
      }
      syncedLyrics = subRes.body.subtitle.subtitle_body;
    }
  }

  const lyrRes = await callMusixmatch('track.lyrics.get', { track_id: matchedTrack.track_id });
  if (lyrRes.errorCode === 'INVALID_CREDENTIALS' || lyrRes.errorCode === 'RATE_LIMITED' || lyrRes.errorCode === 'USAGE_LIMIT_REACHED') {
    return { configured: true, found: false, errorCode: lyrRes.errorCode };
  }

  const lyricsObj = lyrRes.body?.lyrics || null;
  if (lyricsObj && !isTerritoryAllowed(lyricsObj)) {
    return { configured: true, found: false, restricted: true, reason: 'TERRITORY_RESTRICTED' };
  }

  if (lyricsObj && lyricsObj.instrumental === 1) {
    return { configured: true, found: false, isInstrumental: true, reason: 'INSTRUMENTAL' };
  }

  if (lyricsObj && lyricsObj.restricted === 1) {
    return { configured: true, found: false, restricted: true, reason: 'RESTRICTED' };
  }

  let plainLyrics = lyricsObj?.lyrics_body ? String(lyricsObj.lyrics_body).trim() : null;
  if (!plainLyrics && !syncedLyrics) {
    return { configured: true, found: false, reason: 'EMPTY_LYRICS' };
  }

  const isPartialPreview = Boolean(
    plainLyrics && /This Lyrics is NOT for Commercial use|\*\*\*\*\*\*\*/i.test(plainLyrics)
  );

  // Clean trailing commercial disclaimer cleanly while preserving honest attribution notice
  if (plainLyrics && isPartialPreview) {
    plainLyrics = plainLyrics
      .replace(/\.{3}\s*\*{4,}\s*This Lyrics is NOT for Commercial use\s*\*{4,}[\s\S]*$/i, '')
      .trim();
  }

  const result = {
    configured: true,
    found: true,
    trackId: matchedTrack.track_id,
    commontrackId: matchedTrack.commontrack_id,
    trackName: matchedTrack.track_name || title,
    artistName: matchedTrack.artist_name || artist,
    albumName: matchedTrack.album_name || album || null,
    duration: Number(matchedTrack.track_length || duration || 0) || null,
    isrc: matchedTrack.track_isrc || isrc || null,
    syncedLyrics: syncedLyrics || null,
    plainLyrics: plainLyrics || null,
    isPartialPreview,
    attribution: lyricsObj?.lyrics_copyright || 'Lyrics powered by Musixmatch',
    matchScore: score
  };

  setCache(cacheKey, result);
  return result;
}

module.exports = {
  isConfigured,
  findLyrics
};
