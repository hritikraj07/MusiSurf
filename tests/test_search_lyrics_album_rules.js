/**
 * Comprehensive Automated Verification Suite for Phases 1-11:
 * Tests A-H: Duplicate search merging, Alternate version preservation,
 * Related songs ranking, Lyrics-only glass UI + Album visibility gating,
 * Song-switch race safety, Musixmatch API failure resilience, and Security audit.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

const canonical = require('../scripts/canonical_track');
const searchEngine = require('../scripts/search_engine');
const musixmatchProvider = require('../services/music/musixmatchProvider');
const metadataService = require('../services/music/metadataService');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch (e) {
          resolve({ status: res.statusCode, raw: data });
        }
      });
    }).on('error', reject);
  });
}

async function runTests() {
  console.log('\n============================================================');
  console.log('🧪 RUNNING PHASES 1-11 SEARCH, LYRICS, ALBUM & SECURITY TESTS');
  console.log('============================================================\n');

  let passed = 0;
  let total = 0;

  function test(name, fn) {
    total++;
    try {
      fn();
      console.log(`  ✅ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${name}\n     ${err.message}`);
    }
  }

  async function asyncTest(name, fn) {
    total++;
    try {
      await fn();
      console.log(`  ✅ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${name}\n     ${err.message}`);
    }
  }

  // -------------------------------------------------------------------------
  // TEST A: 4-Level Duplicate Song Search & Cross-Provider Merging
  // -------------------------------------------------------------------------
  test('Test A1: Merges duplicate releases/providers of same recording into 1 result', () => {
    const raw = [
      {
        id: 'saavn_111',
        title: 'Dooron Dooron',
        artist: 'Paresh Pahuja',
        album: 'Single',
        duration: 214,
        source: 'saavn',
        hasDirectAudio: true,
        audioUrl: 'https://cdn.example.com/dooron.mp4',
        image: 'https://c.saavncdn.com/dooron-500.jpg',
        playCount: 5000000
      },
      {
        id: 'yt_xyz',
        title: 'Dooron Dooron (Official Audio)',
        artist: 'Paresh Pahuja, Shiv Tandan, Meghdeep Bose',
        album: 'Dooron Dooron Acoustic Sessions',
        duration: 215,
        source: 'youtube',
        audioUrl: '/api/yt-stream?id=xyz',
        isrc: 'INXYZ2400001'
      },
      {
        id: 'saavn_222',
        title: 'Dooron Dooron [Full Song]',
        artist: 'Paresh Pahuja',
        album: 'Indie Love 2024',
        duration: 214,
        source: 'saavn',
        hasDirectAudio: true,
        audioUrl: 'https://cdn.example.com/dooron2.mp4'
      }
    ];

    const deduped = searchEngine.deduplicateAndMergeTracks(raw);
    assert.strictEqual(deduped.length, 1, `Expected 1 canonical track, got ${deduped.length}`);
    assert.strictEqual(deduped[0].isrc, 'INXYZ2400001', 'Merged track should preserve ISRC across providers');
    assert.strictEqual(deduped[0].source, 'saavn', 'Playable studio Saavn base should be preserved');
    assert.ok(deduped[0].album !== 'Single', 'Verified album name should replace generic Single');
  });

  // -------------------------------------------------------------------------
  // TEST B: Genuine Alternate Versions Preserved
  // -------------------------------------------------------------------------
  test('Test B: Preserves Original, Remix, Acoustic, Live versions distinctly', () => {
    const raw = [
      { id: '1', title: 'Kesariya', artist: 'Arijit Singh, Pritam', duration: 268, source: 'saavn', audioUrl: 'https://a/1.mp4' },
      { id: '2', title: 'Kesariya (Remix)', artist: 'Arijit Singh, Pritam', duration: 230, source: 'saavn', audioUrl: 'https://a/2.mp4' },
      { id: '3', title: 'Kesariya (Acoustic Version)', artist: 'Arijit Singh', duration: 195, source: 'saavn', audioUrl: 'https://a/3.mp4' },
      { id: '4', title: 'Kesariya (Live in Concert)', artist: 'Arijit Singh', duration: 300, source: 'saavn', audioUrl: 'https://a/4.mp4' },
      // Duplicate of #1 should merge:
      { id: '5', title: 'Kesariya (From "Brahmastra")', artist: 'Pritam, Arijit Singh', duration: 269, source: 'saavn', audioUrl: 'https://a/5.mp4' }
    ];

    const deduped = searchEngine.deduplicateAndMergeTracks(raw);
    assert.strictEqual(deduped.length, 4, `Expected 4 distinct versions, got ${deduped.length}`);
    const versions = deduped.map(t => canonical.extractVersionTag(t.title));
    assert.ok(versions.includes('standard'));
    assert.ok(versions.includes('remix'));
    assert.ok(versions.includes('acoustic'));
    assert.ok(versions.includes('live'));
  });

  // -------------------------------------------------------------------------
  // TEST C: Related Songs Weighted Recommendation & Live Search Endpoint
  // -------------------------------------------------------------------------
  test('Test C1: rankRelatedSongs excludes Best Match and ranks relevant tracks', () => {
    const bestMatch = {
      id: 'saavn_best',
      title: 'Dooron Dooron',
      artist: 'Paresh Pahuja',
      language: 'hindi',
      genre: 'indie pop',
      playCount: 10000000
    };
    const pool = [
      // Duplicate of bestMatch -> MUST BE EXCLUDED
      { id: 'saavn_best_copy', title: 'Dooron Dooron (Official Audio)', artist: 'Paresh Pahuja', duration: 215, language: 'hindi' },
      // Same artist -> High rank
      { id: 'saavn_rel1', title: 'Mascara', artist: 'Paresh Pahuja', language: 'hindi', genre: 'indie pop', hasDirectAudio: true },
      // Similar artist from ListenBrainz/Deezer
      { id: 'saavn_rel2', title: 'Husn', artist: 'Anuv Jain', language: 'hindi', genre: 'indie pop', hasDirectAudio: true },
      // Featured collaborator
      { id: 'saavn_rel3', title: 'Shaam', artist: 'Paresh Pahuja, Meghdeep Bose', language: 'hindi', hasDirectAudio: true },
      // Unrelated English song
      { id: 'saavn_rel4', title: 'Random Heavy Metal', artist: 'Metal Band', language: 'english', genre: 'metal' }
    ];

    const related = searchEngine.rankRelatedSongs(bestMatch, pool, {
      similarArtists: ['Anuv Jain'],
      userHistoryArtists: []
    });

    assert.ok(!related.some(t => t.id === 'saavn_best_copy'), 'Related songs must NEVER repeat Best Match');
    assert.strictEqual(related.length, 4);
    assert.strictEqual(related[0].id, 'saavn_rel1', 'Same artist song should rank first in Related Songs');
    assert.ok(related[related.length - 1].id === 'saavn_rel4', 'Irrelevant language/genre should rank last');
  });

  const app = require('../server');
  const server = await new Promise(resolve => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://localhost:${server.address().port}`;

  await asyncTest('Test C2: Live /api/search?q=Dooron%20Dooron returns bestMatch + deduplicated relatedSongs', async () => {
    const res = await fetchJson(`${baseUrl}/api/search?q=Dooron%20Dooron`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.bestMatch, 'bestMatch should be present');
    assert.ok(Array.isArray(res.body.relatedSongs), 'relatedSongs array should be present');

    const bestFp = canonical.getTrackFingerprint(res.body.bestMatch);
    const dupInRelated = res.body.relatedSongs.some(t => canonical.areTracksIdentical(t, res.body.bestMatch));
    assert.strictEqual(dupInRelated, false, `relatedSongs must NOT duplicate bestMatch (${bestFp})`);
  });

  // -------------------------------------------------------------------------
  // TEST D & E: Lyrics-Only Glass UI + Separate Album Section Rules
  // -------------------------------------------------------------------------
  test('Test D1: #lyricsView contains ONLY lyrics & exclusive glass panel (no album/artist clutter)', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const lyricsStart = html.indexOf('id="lyricsView"');
    const replayStart = html.indexOf('id="replayView"');
    assert.ok(lyricsStart > -1 && replayStart > lyricsStart);
    const lyricsSectionHtml = html.slice(lyricsStart, replayStart);

    assert.ok(lyricsSectionHtml.includes('class="lyrics-glass-panel"'), 'Lyrics view must use .lyrics-glass-panel');
    assert.ok(!lyricsSectionHtml.includes('id="lyricsAlbumCover"'), 'Lyrics section must NOT include album cover');
    assert.ok(!lyricsSectionHtml.includes('id="lyricsTrackTitle"'), 'Lyrics section must NOT include title metadata clutter');
    assert.ok(!lyricsSectionHtml.includes('id="lyricsTrackArtist"'), 'Lyrics section must NOT include artist metadata clutter');

    // Separate album sections exist outside #lyricsView
    assert.ok(html.includes('id="desktopAlbumSection"'), 'Separate desktop album section must exist');
    assert.ok(html.includes('id="mobTrackAlbumSection"'), 'Separate mobile album section must exist');
    assert.ok(html.includes('id="queueAlbumSection"'), 'Separate queue album section must exist');
    assert.ok(html.includes('Best Match'), 'Search UI must display Best Match');
    assert.ok(html.includes('Related Songs'), 'Search UI must display Related Songs');

    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');
    assert.ok(css.includes('#lyricsView .lyrics-glass-panel'), 'Glass background CSS must scope exclusively to #lyricsView .lyrics-glass-panel');
    assert.ok(css.includes('backdrop-filter: blur('), 'Glass panel must apply controlled backdrop blur');
  });

  await asyncTest('Test D2 & G: Musixmatch integration handles valid, instrumental, 401, 429 & timeouts gracefully', async () => {
    const origFetch = global.fetch;
    const prevKey = process.env.MUSIXMATCH_API_KEY;
    process.env.MUSIXMATCH_API_KEY = 'unit_test_dummy_value_only';

    try {
      // 1. Valid Musixmatch response
      global.fetch = async (url) => {
        if (String(url).includes('matcher.track.get')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              message: {
                header: { status_code: 200 },
                body: {
                  track: {
                    track_id: 9991,
                    commontrack_id: 8881,
                    track_name: 'Mock Verified Song',
                    artist_name: 'Mock Artist',
                    album_name: 'Mock Official Album',
                    track_length: 200,
                    instrumental: 0,
                    restricted: 0,
                    has_lyrics: 1,
                    has_subtitles: 0
                  }
                }
              }
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            message: {
              header: { status_code: 200 },
              body: {
                lyrics: {
                  lyrics_body: 'Line one verified\nLine two verified\nLine three verified',
                  lyrics_copyright: 'Lyrics powered by Musixmatch',
                  restrictions: { allowed: ['XW'], blocked: [] }
                }
              }
            }
          })
        };
      };

      const okRes = await musixmatchProvider.findLyrics({
        title: 'Mock Verified Song',
        artist: 'Mock Artist',
        duration: 200
      });
      assert.strictEqual(okRes.found, true);
      assert.strictEqual(okRes.albumName, 'Mock Official Album');
      assert.strictEqual(okRes.attribution, 'Lyrics powered by Musixmatch');

      // 2. Instrumental response -> must reject cleanly
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          message: {
            header: { status_code: 200 },
            body: {
              track: {
                track_id: 9992,
                track_name: 'Mock Instrumental Song',
                artist_name: 'Mock Artist',
                track_length: 180,
                instrumental: 1,
                has_lyrics: 0
              }
            }
          }
        })
      });
      const instRes = await musixmatchProvider.findLyrics({
        title: 'Mock Instrumental Song',
        artist: 'Mock Artist',
        duration: 180
      });
      assert.strictEqual(instRes.found, false);
      assert.strictEqual(instRes.isInstrumental, true);

      // 3. Invalid Credentials (401)
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({ message: { header: { status_code: 401 }, body: null } })
      });
      const authErr = await musixmatchProvider.findLyrics({ title: 'Fail Auth Song', artist: 'Artist' });
      assert.strictEqual(authErr.found, false);
      assert.strictEqual(authErr.errorCode, 'INVALID_CREDENTIALS');

      // 4. Rate Limit (429)
      global.fetch = async () => ({ ok: false, status: 429 });
      const rlErr = await musixmatchProvider.findLyrics({ title: 'Rate Limit Song', artist: 'Artist' });
      assert.strictEqual(rlErr.found, false);
      assert.strictEqual(rlErr.errorCode, 'RATE_LIMITED');

      // 5. Network Failure / Timeout
      global.fetch = async () => { throw new Error('ETIMEDOUT'); };
      const netErr = await musixmatchProvider.findLyrics({ title: 'Timeout Song', artist: 'Artist' });
      assert.strictEqual(netErr.found, false);
      assert.strictEqual(netErr.errorCode, 'NETWORK_ERROR');
    } finally {
      global.fetch = origFetch;
      if (prevKey === undefined) delete process.env.MUSIXMATCH_API_KEY;
      else process.env.MUSIXMATCH_API_KEY = prevKey;
    }
  });

  // -------------------------------------------------------------------------
  // TEST E & F: Track Switching State & Album Visibility Gate
  // -------------------------------------------------------------------------
  test('Test E & F: Album visibility requires confirmed lyrics and resists track-switch races', () => {
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('function resetSelectedTrackLyricsAndAlbumState'), 'State reset helper must exist');
    assert.ok(appJs.includes('function updateAlbumSectionsVisibility'), 'Album visibility controller must exist');
    assert.ok(appJs.includes('st.lyricsAvailable === true && !st.lyricsLoading && hasReliableAlbum'), 'Album visibility must strictly require lyricsAvailable && !lyricsLoading && hasReliableAlbum');
    assert.ok(appJs.includes('state.searchAbortController'), 'In-flight search request cancellation must exist');
  });

  // -------------------------------------------------------------------------
  // TEST H: Security Audit (No Keys in Frontend, APK Assets, or Endpoints)
  // -------------------------------------------------------------------------
  await asyncTest('Test H: Zero private API keys in frontend, APK assets, .gitignore, or /api/lyrics/status', async () => {
    const gitignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('.env'), '.gitignore must exclude .env');

    const envEx = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
    assert.ok(envEx.includes('MUSIXMATCH_API_KEY='), '.env.example must document MUSIXMATCH_API_KEY placeholder');

    // Frontend & APK files must NEVER reference MUSIXMATCH_API_KEY or secret credentials
    const clientFiles = [
      path.join(__dirname, '..', 'public', 'app.js'),
      path.join(__dirname, '..', 'public', 'index.html'),
      path.join(__dirname, '..', 'public', 'src', 'playback', 'MusiSurfPlayback.js'),
      path.join(__dirname, '..', 'android', 'capacitor.config.json')
    ];
    for (const file of clientFiles) {
      if (fs.existsSync(file)) {
        const content = fs.readFileSync(file, 'utf8');
        assert.ok(!content.includes('MUSIXMATCH_API_KEY'), `Client file must never contain MUSIXMATCH_API_KEY: ${file}`);
        assert.ok(!content.includes('GOOGLE_CLIENT_SECRET'), `Client file must never contain GOOGLE_CLIENT_SECRET: ${file}`);
      }
    }

    const statusRes = await fetchJson(`${baseUrl}/api/lyrics/status`);
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(typeof statusRes.body.musixmatchConfigured, 'boolean');
    assert.ok(!JSON.stringify(statusRes.body).includes('apikey'), '/api/lyrics/status must never leak API keys');
  });

  server.close();
  console.log(`\n============================================================`);
  console.log(`🏁 PHASES 1-11 VERIFICATION RESULTS: ${passed}/${total} PASSED`);
  console.log(`============================================================\n`);
  if (passed !== total) process.exit(1);
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
