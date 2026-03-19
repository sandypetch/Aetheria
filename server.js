const express = require('express');
const cors    = require('cors');
const ytdl    = require('ytdl-core');
const fetch   = require('node-fetch');

const app  = express();
const PORT = process.env.PORT || 3001;

// Allow requests from any origin (your Aetheria app)
app.use(cors());
app.use(express.json());

// ── Health check ──
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Aetheria Proxy' });
});

// ── Route 1: Get video info + audio stream URL ──
// GET /youtube/info?videoId=XXXXXXXXXXX
app.get('/youtube/info', async (req, res) => {
  const { videoId } = req.query;
  if (!videoId) return res.status(400).json({ error: 'videoId required' });

  try {
    const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);

    // Get audio-only formats, sorted by lowest bitrate (smallest file = cheaper transcription)
    const audioFormats = ytdl.filterFormats(info.formats, 'audioonly')
      .sort((a, b) => (a.audioBitrate || 0) - (b.audioBitrate || 0));

    const bestAudio = audioFormats[0];

    // Also try to get captions
    const captionTracks = info.player_response?.captions
      ?.playerCaptionsTracklistRenderer?.captionTracks || [];

    const englishCaption = captionTracks.find(t =>
      t.languageCode === 'en' || t.languageCode?.startsWith('en')
    ) || captionTracks[0];

    res.json({
      videoId,
      title:       info.videoDetails.title,
      duration:    info.videoDetails.lengthSeconds,
      audioUrl:    bestAudio?.url || null,
      audioType:   bestAudio?.mimeType || null,
      captionUrl:  englishCaption?.baseUrl || null,
      hasCaptions: captionTracks.length > 0,
    });
  } catch (err) {
    console.error('[info] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Route 2: Fetch and stream captions as plain text ──
// GET /youtube/captions?url=<captionUrl>
app.get('/youtube/captions', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'url required' });

  try {
    const r = await fetch(decodeURIComponent(url) + '&fmt=json3');
    if (!r.ok) return res.status(r.status).json({ error: 'Caption fetch failed' });

    const data = await r.json();
    const text = (data.events || [])
      .map(ev => (ev.segs || []).map(s => s.utf8 || '').join(''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    res.json({ text });
  } catch (err) {
    console.error('[captions] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Route 3: Proxy audio stream (for ElevenLabs/Whisper upload) ──
// GET /youtube/audio?videoId=XXXXXXXXXXX
// Streams the audio directly — client can pipe it to FormData
app.get('/youtube/audio', async (req, res) => {
  const { videoId } = req.query;
  if (!videoId) return res.status(400).json({ error: 'videoId required' });

  try {
    const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);
    const format = ytdl.chooseFormat(info.formats, {
      quality: 'lowestaudio',
      filter: 'audioonly'
    });

    if (!format) return res.status(404).json({ error: 'No audio format found' });

    // Check size — ElevenLabs limit is 1GB, Whisper is 25MB
    const contentLength = parseInt(format.contentLength || '0');
    if (contentLength > 25 * 1024 * 1024) {
      return res.status(413).json({
        error: 'Audio too large for Whisper (max 25MB). Use ElevenLabs instead.',
        audioUrl: format.url,
        mimeType: format.mimeType
      });
    }

    res.setHeader('Content-Type', format.mimeType || 'audio/webm');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    ytdl(`https://www.youtube.com/watch?v=${videoId}`, {
      format,
      requestOptions: {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }
    }).pipe(res);

  } catch (err) {
    console.error('[audio] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Aetheria proxy running on port ${PORT}`);
});
