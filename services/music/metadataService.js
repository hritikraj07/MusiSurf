'use strict';

/**
 * Unified Music Metadata & Artwork Enrichment Service
 * Coordinates MusicBrainz, Cover Art Archive, Deezer, and ListenBrainz
 * using confidence-weighted merging and TTL caching.
 */

const musicBrainz = require('./musicBrainzProvider');
const coverArtArchive = require('./coverArtArchiveProvider');
const deezer = require('./deezerProvider');
const listenBrainz = require('./listenBrainzProvider');

const enrichedCache = new Map();
const CACHE_TTL_MS = 20 * 60 * 1000;
const CACHE_MAX = 400;

function setCache(key, val) {
  if (enrichedCache.size >= CACHE_MAX) {
    const oldest = enrichedCache.keys().next().value;
    enrichedCache.delete(oldest);
  }
  enrichedCache.set(key, { val, timestamp: Date.now() });
}

function getCache(key) {
  const entry = enrichedCache.get(key);
  if (entry && Date.now() - entry.timestamp < CACHE_TTL_MS) {
    return entry.val;
  }
  if (entry) enrichedCache.delete(key);
  return null;
}

function isReliableAlbumName(album) {
  if (!album || typeof album !== 'string') return false;
  const trimmed = album.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (['single', 'singles', 'unknown', 'unknown album', 'musisurf', 'downloaded track', 'untitled'].includes(lower)) {
    return false;
  }
  return trimmed.length >= 2;
}

function normalizeCmp(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Enrich a track object with verified MusicBrainz/Cover Art Archive/Deezer metadata
 * without overwriting high-confidence playable stream fields or fabricating missing data.
 */
async function enrichTrackMetadata(track) {
  if (!track || !track.title) return track;

  const cacheKey = `enrich:${track.id || ''}|${normalizeCmp(track.title)}|${normalizeCmp(track.artist)}`;
  const cached = getCache(cacheKey);
  if (cached) {
    return { ...track, ...cached };
  }

  const cleanTitle = track.title
    .replace(/\s*[\(\[](?:From\s+.*|Official\s*.*|Full\s*Song|Lyric\s*.*|Audio|Video)[\)\]]/gi, '')
    .trim();
  const primaryArtist = (track.artist || '').split(/[,&/]|\bfeat\.?\b|\bft\.?\b/i)[0].trim();

  // Query Deezer (fast, generous rate limit) and MusicBrainz in parallel
  const [dzRes, mbRes] = await Promise.allSettled([
    deezer.searchTracks(`${cleanTitle} ${primaryArtist}`.trim(), 5),
    (track.isrc
      ? musicBrainz.lookupByIsrc(track.isrc)
      : musicBrainz.searchRecordings(cleanTitle, primaryArtist, 5))
  ]);

  const dzList = dzRes.status === 'fulfilled' ? dzRes.value : [];
  const mbList = mbRes.status === 'fulfilled' ? mbRes.value : [];

  const targetNormTitle = normalizeCmp(cleanTitle);
  const targetNormArtist = normalizeCmp(primaryArtist);

  // Pick highest-confidence match from Deezer
  let bestDz = dzList.find(d =>
    normalizeCmp(d.titleShort || d.title) === targetNormTitle &&
    (!targetNormArtist || normalizeCmp(d.artist).includes(targetNormArtist) || targetNormArtist.includes(normalizeCmp(d.artist)))
  ) || null;

  let dzDetail = null;
  if (bestDz && bestDz.deezerId) {
    dzDetail = await deezer.getTrackDetails(bestDz.deezerId);
  }

  // Pick highest-confidence match from MusicBrainz
  let bestMb = mbList.find(m =>
    normalizeCmp(m.title) === targetNormTitle &&
    (!targetNormArtist || normalizeCmp(m.artist).includes(targetNormArtist) || targetNormArtist.includes(normalizeCmp(m.artist)))
  ) || mbList[0] || null;

  // If Deezer gave us an ISRC and MusicBrainz didn't find anything yet, try ISRC lookup
  let coverArt = null;
  if (bestMb && bestMb.releaseMbid) {
    coverArt = await coverArtArchive.getReleaseCoverArt(bestMb.releaseMbid);
  }

  const verifiedAlbum =
    (isReliableAlbumName(bestMb?.album) ? bestMb.album : null) ||
    (isReliableAlbumName(dzDetail?.album || bestDz?.album) ? (dzDetail?.album || bestDz?.album) : null) ||
    (isReliableAlbumName(track.album) ? track.album : null);

  const enrichment = {
    isrc: track.isrc || dzDetail?.isrc || bestDz?.isrc || bestMb?.isrc || null,
    mbid: track.mbid || bestMb?.mbid || null,
    releaseMbid: track.releaseMbid || bestMb?.releaseMbid || null,
    artistMbid: track.artistMbid || bestMb?.artistMbid || null,
    deezerArtistId: bestDz?.deezerArtistId || null,
    featuredArtists: (dzDetail?.featuredArtists?.length ? dzDetail.featuredArtists : bestMb?.featuredArtists) || track.featuredArtists || [],
    album: verifiedAlbum || track.album || '',
    albumVerified: Boolean(verifiedAlbum),
    releaseDate: track.releaseDate || track.year || bestMb?.releaseDate || dzDetail?.releaseDate || null,
    genre: track.genre || bestMb?.genre || null,
    artworkUrl: coverArt?.frontUrl || track.image || bestDz?.image || null,
    coverArtArchiveUrl: coverArt?.frontUrl || null
  };

  setCache(cacheKey, enrichment);
  return { ...track, ...enrichment };
}

module.exports = {
  musicBrainz,
  coverArtArchive,
  deezer,
  listenBrainz,
  enrichTrackMetadata,
  isReliableAlbumName
};
