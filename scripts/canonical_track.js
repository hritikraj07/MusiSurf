/**
 * MusiSurf Canonical Track Identity & 4-Level Deduplication Engine
 * Provides stable, provider-agnostic track identification, version preservation,
 * and cross-provider metadata merging.
 */

function normalizeString(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // remove combining diacritics safely
    .replace(/\s*[\(\[\{].*?[\)\]\}]/g, '') // strip parenthetical descriptors
    .replace(/\s*-\s*(?:from\s+.*|single|ep|full\s*song|official\s*.*|original\s*motion\s*picture\s*soundtrack|soundtrack|ost).*$/gi, '')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ') // keep all Unicode letters/marks/numbers (Hindi, Punjabi, English, etc.)
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPrimaryArtist(artistStr) {
  if (!artistStr || typeof artistStr !== 'string') return '';
  const first = artistStr.split(/[,&/|]|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b/i)[0];
  return normalizeString(first);
}

function extractAllNormalizedArtists(artistStr) {
  if (!artistStr || typeof artistStr !== 'string') return [];
  return artistStr
    .split(/[,&/|]|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b/i)
    .map(a => normalizeString(a))
    .filter(Boolean);
}

function extractVersionTag(titleStr) {
  if (!titleStr || typeof titleStr !== 'string') return 'standard';
  const lower = titleStr.toLowerCase();
  if (/\b(radio\s*edit|radio\s*mix)\b/.test(lower)) return 'radio_edit';
  if (/\b(extended\s*(?:mix|version|cut|edit)?)\b/.test(lower)) return 'extended';
  if (/\b(re-?recorded|reworked|taylor'?s\s*version|new\s*version)\b/.test(lower)) return 're_recorded';
  if (/\b(acoustic|stripped|piano\s*version)\b/.test(lower)) return 'acoustic';
  if (/\b(unplugged)\b/.test(lower)) return 'unplugged';
  if (/\b(live|concert|in\s+concert|session)\b/.test(lower)) return 'live';
  if (/\b(remix|club\s*mix|vip\s*mix|dj\s*mix|mashup)\b/.test(lower) || /\bmix\b/.test(lower)) return 'remix';
  if (/\b(reprise)\b/.test(lower)) return 'reprise';
  if (/\b(lofi|lo-fi)\b/.test(lower)) return 'lofi';
  if (/\b(slowed|reverb)\b/.test(lower)) return 'slowed_reverb';
  if (/\b(cover|tribute)\b/.test(lower)) return 'cover';
  if (/\b(instrumental|karaoke|backing\s*track)\b/.test(lower)) return 'instrumental';
  return 'standard';
}

function getCanonicalTrackId(track) {
  if (!track || typeof track !== 'object') return '';

  // Priority 1: ISRC (International Standard Recording Code)
  if (track.isrc && typeof track.isrc === 'string') {
    const isrcClean = track.isrc.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (isrcClean.length >= 10 && isrcClean.length <= 15) {
      return `isrc_${isrcClean}`;
    }
  }

  // Priority 1.5: MusicBrainz Recording ID (MBID)
  if (track.mbid && typeof track.mbid === 'string' && track.mbid.trim().length >= 16) {
    return `mbid_${track.mbid.trim().toLowerCase()}`;
  }

  // Priority 2: Canonical Provider Track ID
  const rawId = String(track.id || track.trackId || track.originalId || track.ytId || '').trim();
  if (rawId) {
    if (rawId.startsWith('saavn_')) {
      const core = rawId.replace(/^saavn_/, '');
      if (core) return `saavn_${core}`;
    }
    if (rawId.startsWith('yt_')) {
      const core = rawId.replace(/^yt_/, '');
      if (core) return `yt_${core}`;
    }
    if (track.source === 'saavn' || track.hasDirectAudio && !track.ytId) {
      return `saavn_${rawId}`;
    }
    if (track.source === 'youtube' || track.ytId) {
      return `yt_${rawId}`;
    }
    if (!rawId.startsWith('fp_') && !rawId.startsWith('id_') && rawId.length >= 4) {
      return `id_${rawId}`;
    }
  }

  // Priority 3: Normalized Fingerprint Fallback (Title + Primary Artist + Version)
  const normTitle = normalizeString(track.title);
  const primaryArtist = extractPrimaryArtist(track.artist);
  const version = extractVersionTag(track.title);

  if (normTitle && primaryArtist) {
    return `fp_${normTitle}__${primaryArtist}__${version}`;
  }
  if (normTitle) {
    return `fp_${normTitle}__unknown__${version}`;
  }

  return rawId ? `id_${rawId}` : '';
}

function getTrackFingerprint(track) {
  if (!track || typeof track !== 'object') return '';
  const normTitle = normalizeString(track.title);
  const primaryArtist = extractPrimaryArtist(track.artist);
  const version = extractVersionTag(track.title);
  return `${normTitle}:::${primaryArtist}:::${version}`;
}

function areArtistsCompatible(artistStrA, artistStrB) {
  const listA = extractAllNormalizedArtists(artistStrA);
  const listB = extractAllNormalizedArtists(artistStrB);
  if (listA.length === 0 || listB.length === 0) return false;
  if (listA[0] === listB[0]) return true;
  return listA.some(a => listB.some(b => a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a)))));
}

/**
 * 4-Level Duplicate Check:
 * 1. Exact IDs / ISRC / MBID
 * 2. Normalized Title + Artist compatibility
 * 3. Version Tag & Duration compatibility (preserves genuine alternate versions)
 */
function areTracksIdentical(trackA, trackB) {
  if (!trackA || !trackB) return false;
  if (trackA === trackB) return true;

  // Level 1: Exact ISRC or MBID
  if (trackA.isrc && trackB.isrc) {
    const a = String(trackA.isrc).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const b = String(trackB.isrc).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (a.length >= 10 && a === b) return true;
  }
  if (trackA.mbid && trackB.mbid && String(trackA.mbid).toLowerCase() === String(trackB.mbid).toLowerCase()) {
    return true;
  }

  const idA = getCanonicalTrackId(trackA);
  const idB = getCanonicalTrackId(trackB);
  if (idA && idB && idA === idB) return true;

  const origA = String(trackA.originalId || trackA.id || '').replace(/^saavn_/, '');
  const origB = String(trackB.originalId || trackB.id || '').replace(/^saavn_/, '');
  if (origA && origB && origA === origB && origA.length >= 4 && !origA.startsWith('fp_')) return true;

  // Level 3 Guard: Genuine alternate versions are NEVER merged
  const verA = extractVersionTag(trackA.title);
  const verB = extractVersionTag(trackB.title);
  if (verA !== verB) {
    return false;
  }

  // Level 2: Normalized title + artist check
  const titleA = normalizeString(trackA.title);
  const titleB = normalizeString(trackB.title);
  if (!titleA || !titleB || titleA !== titleB) {
    return false;
  }

  if (!areArtistsCompatible(trackA.artist, trackB.artist)) {
    return false;
  }

  // Level 3 Duration Guard: Distinct duration (> 25s apart) indicates different recording/edit
  const durA = Number(trackA.duration || 0);
  const durB = Number(trackB.duration || 0);
  if (durA > 30 && durB > 30 && Math.abs(durA - durB) > 25) {
    return false;
  }

  return true;
}

function isRealAlbum(album) {
  if (!album || typeof album !== 'string') return false;
  const low = album.trim().toLowerCase();
  return low.length >= 2 && !['single', 'singles', 'unknown', 'musisurf', 'downloaded track'].includes(low);
}

/**
 * Level 4: Merge duplicate entries cleanly, preserving playable stream and highest-confidence metadata.
 */
function mergeTrackMetadata(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;

  // Choose stronger playable base (direct Saavn studio audio > YouTube > unplayable metadata stub)
  const rankSource = t => {
    let r = 0;
    if (t.audioUrl || t.streamUrl) r += 100;
    if (t.source === 'saavn') r += 30;
    else if (t.source === 'youtube') r += 20;
    if (t.isVerified) r += 10;
    r += Math.min(10, Math.floor((t.playCount || 0) / 1000000));
    return r;
  };

  const primaryBetterPlayable = rankSource(primary) >= rankSource(secondary);
  const base = primaryBetterPlayable ? primary : secondary;
  const extra = primaryBetterPlayable ? secondary : primary;

  const mergedAlbum = isRealAlbum(base.album)
    ? base.album
    : (isRealAlbum(extra.album) ? extra.album : (base.album || extra.album || ''));

  // Prefer fuller artist credit (including featured artists)
  const baseArtistCount = extractAllNormalizedArtists(base.artist).length;
  const extraArtistCount = extractAllNormalizedArtists(extra.artist).length;
  const mergedArtist = extraArtistCount > baseArtistCount && extra.artist ? extra.artist : (base.artist || extra.artist);

  return {
    ...base,
    title: base.title || extra.title,
    artist: mergedArtist,
    album: mergedAlbum,
    image: (base.image && !base.image.includes('unsplash.com')) ? base.image : (extra.image || base.image),
    isrc: base.isrc || extra.isrc || null,
    mbid: base.mbid || extra.mbid || null,
    releaseMbid: base.releaseMbid || extra.releaseMbid || null,
    artistMbid: base.artistMbid || extra.artistMbid || null,
    releaseDate: base.releaseDate || extra.releaseDate || base.year || extra.year || null,
    year: base.year || extra.year || null,
    genre: base.genre || extra.genre || null,
    featuredArtists: (base.featuredArtists && base.featuredArtists.length) ? base.featuredArtists : (extra.featuredArtists || []),
    language: base.language || extra.language || '',
    playCount: Math.max(Number(base.playCount || 0), Number(extra.playCount || 0)),
    duration: base.duration || extra.duration || 210,
    score: Math.max(Number(base.score || 0), Number(extra.score || 0)),
    isLyricsMatch: Boolean(base.isLyricsMatch || extra.isLyricsMatch),
    matchedLine: base.matchedLine || extra.matchedLine || null,
    versionTag: extractVersionTag(base.title)
  };
}

/**
 * Deduplicate and merge a list of tracks across all 4 levels.
 */
function deduplicateAndMergeTracks(tracks) {
  if (!Array.isArray(tracks)) return [];
  const merged = [];

  for (const track of tracks) {
    if (!track || !track.title) continue;
    const existingIdx = merged.findIndex(existing => areTracksIdentical(existing, track));
    if (existingIdx === -1) {
      merged.push({
        ...track,
        versionTag: track.versionTag || extractVersionTag(track.title)
      });
    } else {
      merged[existingIdx] = mergeTrackMetadata(merged[existingIdx], track);
    }
  }

  return merged;
}

module.exports = {
  getCanonicalTrackId,
  getTrackFingerprint,
  areTracksIdentical,
  areArtistsCompatible,
  mergeTrackMetadata,
  deduplicateAndMergeTracks,
  normalizeString,
  extractPrimaryArtist,
  extractAllNormalizedArtists,
  extractVersionTag
};
