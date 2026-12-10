'use strict';

/**
 * ListenBrainz Public API Provider
 * Official API: https://api.listenbrainz.org/1/ & https://labs.api.listenbrainz.org/
 * Public read endpoints for similar artists, top recordings, and artist radio do not require API keys.
 */

const LB_API = 'https://api.listenbrainz.org/1';
const LB_LABS = 'https://labs.api.listenbrainz.org';
const USER_AGENT = process.env.MUSICBRAINZ_USER_AGENT || 'MusiSurf/2.0.0 ( https://musisurf.app; support@musisurf.app )';

const cache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX = 300;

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
 * Get similar artists using ListenBrainz Labs session-based similarity model
 */
async function getSimilarArtists(artistMbid, limit = 8) {
  if (!artistMbid) return [];
  const cacheKey = `lb_sim_art:${artistMbid}:${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  try {
    const algo = 'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';
    const url = `${LB_LABS}/similar-artists/json?artist_mbids=${encodeURIComponent(artistMbid)}&algorithm=${encodeURIComponent(algo)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data)
      ? data.slice(0, limit).map(item => ({
          artistMbid: item.artist_mbid,
          name: item.name,
          similarity: Number(item.score || 0)
        })).filter(a => a.name)
      : [];
    setCache(cacheKey, list);
    return list;
  } catch (err) {
    return [];
  }
}

/**
 * Get ListenBrainz Artist Radio similar recordings
 */
async function getArtistRadioRecordings(artistMbid, limit = 10) {
  if (!artistMbid) return [];
  const cacheKey = `lb_radio:${artistMbid}:${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  try {
    const url = `${LB_API}/lb-radio/artist/${encodeURIComponent(artistMbid)}?mode=medium&max_similar_artists=5&max_recordings_per_artist=2&pop_begin=10&pop_end=100`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return [];
    const data = await res.json();
    const collected = [];
    if (data && typeof data === 'object') {
      for (const [simMbid, tracks] of Object.entries(data)) {
        if (!Array.isArray(tracks)) continue;
        for (const t of tracks) {
          if (t && t.recording_mbid) {
            collected.push({
              recordingMbid: t.recording_mbid,
              similarArtistMbid: simMbid,
              artistName: t.similar_artist_name || '',
              listenCount: Number(t.total_listen_count || 0)
            });
          }
        }
      }
    }
    const sliced = collected.slice(0, limit);
    setCache(cacheKey, sliced);
    return sliced;
  } catch (err) {
    return [];
  }
}

/**
 * Get top recordings for an artist MBID
 */
async function getTopRecordingsForArtist(artistMbid, limit = 10) {
  if (!artistMbid) return [];
  const cacheKey = `lb_top:${artistMbid}:${limit}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  try {
    const url = `${LB_API}/popularity/top-recordings-for-artist/${encodeURIComponent(artistMbid)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data)
      ? data.slice(0, limit).map(r => ({
          recordingMbid: r.recording_mbid,
          title: r.recording_name,
          artist: r.artist_name,
          releaseName: r.release_name || '',
          listenCount: Number(r.total_listen_count || 0)
        }))
      : [];
    setCache(cacheKey, list);
    return list;
  } catch (err) {
    return [];
  }
}

module.exports = {
  getSimilarArtists,
  getArtistRadioRecordings,
  getTopRecordingsForArtist
};
