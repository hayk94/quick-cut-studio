import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WORKSPACE_ROOT = process.env.MEDIA_DIR ? path.resolve(process.env.MEDIA_DIR) : process.cwd();
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(WORKSPACE_ROOT, 'uploads');
const FOLDERS_FILE = path.join(__dirname, 'folders.json');
const PROJECT_BACKUP_FILE = path.join(__dirname, 'project_backup.json');
const LAST_EXPORT_FILE = path.join(__dirname, 'last_export_project.json');
const PORT = Number(process.env.PORT) || 3456;

const FFMPEG_BIN = process.env.FFMPEG_PATH || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const FFPROBE_BIN = process.env.FFPROBE_PATH || (fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe');

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi', '.ts', '.mts', '.mpg', '.mpeg', '.3gp', '.ogv']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.aiff', '.aif', '.opus']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.3gp': 'video/3gpp',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.opus': 'audio/opus',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const probeCache = new Map();
const thumbCache = new Map();
const exportJobs = new Map();
const MAX_THUMB_CACHE = 200;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function loadLinkedFolders() {
  try {
    const raw = fs.readFileSync(FOLDERS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveLinkedFolders(folders) {
  await fsp.writeFile(FOLDERS_FILE, JSON.stringify(folders, null, 2), 'utf8');
}

function isInsideRoot(rootDir, targetPath) {
  const relative = path.relative(rootDir, targetPath);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveSafePath(relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const cleaned = relPath.replace(/^\/+/, '');
  if (cleaned.startsWith('ext/')) {
    const rest = cleaned.slice(4);
    const slashIdx = rest.indexOf('/');
    if (slashIdx <= 0) return null;
    const folderId = rest.slice(0, slashIdx);
    const subPath = rest.slice(slashIdx + 1);
    const folder = loadLinkedFolders().find((f) => f.id === folderId);
    if (!folder) return null;
    const resolved = path.resolve(folder.path, subPath);
    if (!isInsideRoot(folder.path, resolved)) return null;
    return resolved;
  }
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (!isInsideRoot(WORKSPACE_ROOT, resolved)) {
    return null;
  }
  return resolved;
}

function parseFps(rawFps) {
  if (!rawFps || rawFps === '0/0') return 30;
  const parts = String(rawFps).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const val = Number(rawFps);
  return Number.isFinite(val) && val > 0 ? val : 30;
}

async function probeMedia(absPath, relPathOverride = null, folderLabel = null) {
  const stat = await fsp.stat(absPath);
  const relPath = relPathOverride || path.relative(WORKSPACE_ROOT, absPath).split(path.sep).join('/');
  const cacheKey = `${absPath}:${stat.mtimeMs}:${relPath}`;
  if (probeCache.has(cacheKey)) {
    return probeCache.get(cacheKey);
  }

  const { stdout } = await execFileAsync(FFPROBE_BIN, [
    '-v', 'error',
    '-show_format',
    '-show_streams',
    '-of', 'json',
    absPath,
  ]);

  const data = JSON.parse(stdout);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const format = data.format || {};

  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const ext = path.extname(absPath).toLowerCase();
  const kind = VIDEO_EXTS.has(ext) ? 'video' : 'audio';

  const duration = Number(format.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  let width = videoStream ? Number(videoStream.width) || 0 : 0;
  let height = videoStream ? Number(videoStream.height) || 0 : 0;

  // Account for rotation metadata if present
  const rotationSideData = videoStream?.side_data_list?.find((sd) => sd.rotation !== undefined);
  const rotation = Number(videoStream?.tags?.rotate ?? rotationSideData?.rotation ?? 0);
  if (Math.abs(rotation) === 90 || Math.abs(rotation) === 270) {
    [width, height] = [height, width];
  }

  const info = {
    name: path.basename(absPath),
    relPath,
    folderLabel,
    kind,
    size: stat.size,
    duration,
    width,
    height,
    fps: videoStream ? parseFps(videoStream.r_frame_rate || videoStream.avg_frame_rate) : 0,
    hasAudio: Boolean(audioStream),
  };

  probeCache.set(cacheKey, info);
  return info;
}

async function walkMediaDir(rootDir, { relPrefix = '', folderLabel = null, skipDirs = new Set(), maxDepth = 4 } = {}) {
  const results = [];

  async function walk(currentDir, depth) {
    if (depth > maxDepth) return;
    let dirItems;
    try {
      dirItems = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const item of dirItems) {
      if (item.name.startsWith('.')) continue;
      const absPath = path.join(currentDir, item.name);
      if (item.isDirectory()) {
        if (item.name === 'node_modules' || skipDirs.has(absPath)) continue;
        await walk(absPath, depth + 1);
        continue;
      }
      if (!item.isFile()) continue;
      const ext = path.extname(item.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext)) continue;
      const subRel = path.relative(rootDir, absPath).split(path.sep).join('/');
      const relPath = relPrefix ? `${relPrefix}${subRel}` : subRel;
      try {
        const meta = await probeMedia(absPath, relPath, folderLabel);
        results.push(meta);
      } catch {
        // Ignore unreadable/corrupt media files
      }
    }
  }

  await walk(rootDir, 0);
  return results;
}

async function listMediaFiles() {
  const entries = [];
  const skipDirs = new Set([PUBLIC_DIR]);
  entries.push(...(await walkMediaDir(WORKSPACE_ROOT, { skipDirs })));

  const linkedFolders = loadLinkedFolders();
  for (const folder of linkedFolders) {
    entries.push(
      ...(await walkMediaDir(folder.path, {
        relPrefix: `ext/${folder.id}/`,
        folderLabel: folder.name,
      }))
    );
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'video' ? -1 : 1;
    return a.relPath.localeCompare(b.relPath);
  });

  return entries;
}

async function handleMediaStream(req, res, absPath) {
  let stat;
  try {
    stat = await fsp.stat(absPath);
  } catch {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(absPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const fileSize = stat.size;
  const range = req.headers.range;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }

    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : fileSize - 1;

    if (!match[1] && match[2]) {
      const suffix = Number(match[2]);
      start = Math.max(0, fileSize - suffix);
      end = fileSize - 1;
    }

    if (start >= fileSize || end >= fileSize || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(absPath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(absPath).pipe(res);
}

async function handleThumb(res, absPath, rawTime) {
  const sec = Math.max(0, Math.round((Number(rawTime) || 0) * 2) / 2);
  const cacheKey = `${absPath}@${sec.toFixed(1)}`;

  if (thumbCache.has(cacheKey)) {
    const buf = thumbCache.get(cacheKey);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(buf);
    return;
  }

  try {
    const { stdout } = await execFileAsync(
      FFMPEG_BIN,
      [
        '-ss', sec.toFixed(2),
        '-i', absPath,
        '-frames:v', '1',
        '-vf', 'scale=160:-1',
        '-q:v', '5',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 5 * 1024 * 1024 }
    );

    if (thumbCache.size >= MAX_THUMB_CACHE) {
      const oldestKey = thumbCache.keys().next().value;
      thumbCache.delete(oldestKey);
    }
    thumbCache.set(cacheKey, stdout);

    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': stdout.length,
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(stdout);
  } catch (err) {
    sendJson(res, 500, { error: 'Failed to extract thumbnail', detail: err.message });
  }
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(text || '{}');
}

function sanitizeFilename(name, fallback) {
  const base = path.basename(String(name || fallback)).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || fallback;
}

async function handleUpload(req, res, urlObj) {
  const rawName = urlObj.searchParams.get('name') || `upload_${Date.now()}.mp4`;
  let safeName = sanitizeFilename(rawName, `upload_${Date.now()}.mp4`);
  const ext = path.extname(safeName).toLowerCase();

  if (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext)) {
    sendJson(res, 400, { error: `Unsupported file extension: ${ext || '(none)'}` });
    return;
  }

  await fsp.mkdir(UPLOADS_DIR, { recursive: true });
  let destPath = path.join(UPLOADS_DIR, safeName);
  if (fs.existsSync(destPath)) {
    const stem = path.basename(safeName, ext);
    safeName = `${stem}_${Date.now()}${ext}`;
    destPath = path.join(UPLOADS_DIR, safeName);
  }

  try {
    const writeStream = fs.createWriteStream(destPath);
    await new Promise((resolve, reject) => {
      req.pipe(writeStream);
      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
      req.on('error', reject);
    });
    const meta = await probeMedia(destPath);
    sendJson(res, 200, { file: meta });
  } catch (err) {
    try {
      await fsp.unlink(destPath);
    } catch {
      // ignore cleanup error
    }
    sendJson(res, 500, { error: `Upload failed: ${err.message}` });
  }
}

function sanitizeClip(clip) {
  const start = Number(clip.start);
  const end = Number(clip.end);
  if (!clip || typeof clip.file !== 'string' || !Number.isFinite(start) || !Number.isFinite(end)) {
    return null;
  }
  if (start < 0 || end <= start + 0.02) {
    return null;
  }
  const absPath = resolveSafePath(clip.file);
  if (!absPath || !fs.existsSync(absPath)) {
    return null;
  }
  return {
    file: clip.file,
    absPath,
    start,
    end,
    duration: end - start,
  };
}

function runFfmpeg(args, onProgressUs = null) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrBuf = '';
    let stdoutBuf = '';

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      if (typeof onProgressUs === 'function') {
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('out_time_us=')) {
            const us = Number(trimmed.slice('out_time_us='.length));
            if (Number.isFinite(us) && us >= 0) {
              onProgressUs(us);
            }
          }
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 8000) {
        stderrBuf = stderrBuf.slice(-8000);
      }
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const tail = stderrBuf.trim().split('\n').slice(-8).join('\n');
        reject(new Error(tail || `ffmpeg exited with code ${code}`));
      }
    });

    proc.on('error', reject);
  });
}

function quoteConcatPath(filePath) {
  return `file '${String(filePath).replace(/'/g, "'\\''")}'`;
}

async function runExportPipeline(job, config) {
  const {
    videoClips,
    audioClips,
    metaByAbs,
    targetW,
    targetH,
    targetFps,
    muteVideoAudio,
    musicMuted,
    videoVolume,
    musicVolume,
    trimMusicToVideo,
    fadeOutMusic,
    outputAbsPath,
  } = config;

  const tmpDir = path.join(__dirname, `.tmp_export_${job.id}`);
  await fsp.mkdir(tmpDir, { recursive: true });

  try {
    // Phase 1: Render each video clip into an independent, normalized H.264 segment (0% -> 75%)
    const videoSegPaths = [];
    const videoSegDurs = [];
    const totalExpectedVideoDur = videoClips.reduce((s, c) => s + c.duration, 0);
    let completedExpectedDur = 0;

    for (let i = 0; i < videoClips.length; i++) {
      const clip = videoClips[i];
      const segPath = path.join(tmpDir, `seg_v_${String(i).padStart(4, '0')}.mp4`);
      job.stage = `Rendering video part ${i + 1}/${videoClips.length}...`;

      const vf =
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
        `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,` +
        `fps=${targetFps},format=yuv420p,` +
        `setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709`;

      const args = [
        '-y',
        '-progress', 'pipe:1',
        '-nostats',
        '-ss', clip.start.toFixed(4),
        '-i', clip.absPath,
        '-t', clip.duration.toFixed(4),
        '-map', '0:v:0',
        '-an',
        '-vf', vf,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '22',
        '-profile:v', 'high',
        '-level', '4.0',
        '-bf', '0',
        '-g', String(targetFps),
        '-r', String(targetFps),
        '-video_track_timescale', '30000',
        '-colorspace', 'bt709',
        '-color_primaries', 'bt709',
        '-color_trc', 'bt709',
        '-avoid_negative_ts', 'make_zero',
        segPath,
      ];

      await runFfmpeg(args, (us) => {
        if (totalExpectedVideoDur > 0) {
          const doneSec = completedExpectedDur + Math.min(clip.duration, us / 1_000_000);
          job.progress = Math.min(75, Math.max(1, Math.round((doneSec / totalExpectedVideoDur) * 75)));
        }
      });

      const segMeta = await probeMedia(segPath);
      if (!segMeta || !(segMeta.duration > 0)) {
        throw new Error(`Rendered video part ${i + 1} (${path.basename(clip.absPath)}) produced an empty segment.`);
      }

      videoSegPaths.push(segPath);
      videoSegDurs.push(segMeta.duration);
      completedExpectedDur += clip.duration;
      job.progress = Math.min(75, Math.round((completedExpectedDur / Math.max(0.01, totalExpectedVideoDur)) * 75));
    }

    const actualVideoDur = videoSegDurs.reduce((s, d) => s + d, 0);
    const videoListPath = path.join(tmpDir, 'video_list.txt');
    await fsp.writeFile(videoListPath, videoSegPaths.map(quoteConcatPath).join('\n') + '\n', 'utf8');

    // Phase 2: Render & mix uncompressed 48kHz stereo PCM audio segments (75% -> 90%)
    const hasAnyVideoAudio = !muteVideoAudio && videoClips.some((c) => metaByAbs.get(c.absPath)?.hasAudio);
    const hasMusicAudio = !musicMuted && audioClips.length > 0;

    let vaudioFinalPath = null;
    let musicFinalPath = null;
    let finalAudioPath = null;

    if (hasAnyVideoAudio) {
      job.stage = 'Preparing video audio...';
      const vaSegPaths = [];
      for (let i = 0; i < videoClips.length; i++) {
        const clip = videoClips[i];
        const meta = metaByAbs.get(clip.absPath);
        const segDur = videoSegDurs[i];
        const vaSegPath = path.join(tmpDir, `seg_va_${String(i).padStart(4, '0')}.wav`);
        if (meta?.hasAudio) {
          await runFfmpeg([
            '-y',
            '-ss', clip.start.toFixed(4),
            '-i', clip.absPath,
            '-t', segDur.toFixed(4),
            '-vn',
            '-ar', '48000',
            '-ac', '2',
            '-c:a', 'pcm_s16le',
            vaSegPath,
          ]);
        } else {
          await runFfmpeg([
            '-y',
            '-f', 'lavfi',
            '-i', 'anullsrc=r=48000:cl=stereo',
            '-t', segDur.toFixed(4),
            '-c:a', 'pcm_s16le',
            vaSegPath,
          ]);
        }
        vaSegPaths.push(vaSegPath);
      }

      const vaListPath = path.join(tmpDir, 'vaudio_list.txt');
      await fsp.writeFile(vaListPath, vaSegPaths.map(quoteConcatPath).join('\n') + '\n', 'utf8');
      vaudioFinalPath = path.join(tmpDir, 'vaudio_final.wav');
      await runFfmpeg([
        '-y',
        '-f', 'concat',
        '-safe', '0',
        '-i', vaListPath,
        '-af', `volume=${videoVolume.toFixed(3)}`,
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        vaudioFinalPath,
      ]);
      job.progress = 82;
    }

    if (hasMusicAudio) {
      job.stage = 'Rendering music track...';
      const mSegPaths = [];
      let totalMusicDur = 0;

      for (let j = 0; j < audioClips.length; j++) {
        const clip = audioClips[j];
        const mSegPath = path.join(tmpDir, `seg_m_${String(j).padStart(4, '0')}.wav`);
        await runFfmpeg([
          '-y',
          '-ss', clip.start.toFixed(4),
          '-i', clip.absPath,
          '-t', clip.duration.toFixed(4),
          '-vn',
          '-ar', '48000',
          '-ac', '2',
          '-c:a', 'pcm_s16le',
          mSegPath,
        ]);
        const mMeta = await probeMedia(mSegPath);
        totalMusicDur += mMeta?.duration || clip.duration;
        mSegPaths.push(mSegPath);
      }

      const mListPath = path.join(tmpDir, 'music_list.txt');
      await fsp.writeFile(mListPath, mSegPaths.map(quoteConcatPath).join('\n') + '\n', 'utf8');
      musicFinalPath = path.join(tmpDir, 'music_final.wav');

      const filters = [`volume=${musicVolume.toFixed(3)}`];
      if (trimMusicToVideo) {
        filters.push(`atrim=0:${actualVideoDur.toFixed(4)}`, 'asetpts=PTS-STARTPTS');
      }
      const effectiveMusicDur = trimMusicToVideo ? Math.min(totalMusicDur, actualVideoDur) : totalMusicDur;
      if (fadeOutMusic && effectiveMusicDur > 2.5) {
        const fadeStart = Math.max(0, effectiveMusicDur - 2).toFixed(4);
        filters.push(`afade=t=out:st=${fadeStart}:d=2`);
      }

      await runFfmpeg([
        '-y',
        '-f', 'concat',
        '-safe', '0',
        '-i', mListPath,
        '-af', filters.join(','),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        musicFinalPath,
      ]);
      job.progress = 90;
    }

    if (vaudioFinalPath && musicFinalPath) {
      job.stage = 'Mixing audio tracks...';
      finalAudioPath = path.join(tmpDir, 'audio_final.wav');
      await runFfmpeg([
        '-y',
        '-i', vaudioFinalPath,
        '-i', musicFinalPath,
        '-filter_complex', '[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=0:normalize=0',
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        finalAudioPath,
      ]);
    } else if (musicFinalPath) {
      finalAudioPath = musicFinalPath;
    } else if (vaudioFinalPath) {
      finalAudioPath = vaudioFinalPath;
    }

    // Phase 3: Final concat mux + faststart + stream duration verification (90% -> 100%)
    job.stage = 'Finalizing MP4...';
    const muxArgs = [
      '-y',
      '-progress', 'pipe:1',
      '-nostats',
      '-f', 'concat',
      '-safe', '0',
      '-i', videoListPath,
    ];
    if (finalAudioPath) {
      muxArgs.push('-i', finalAudioPath, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k');
    } else {
      muxArgs.push('-map', '0:v:0', '-an');
    }
    muxArgs.push('-c:v', 'copy', '-movflags', '+faststart', outputAbsPath);

    await runFfmpeg(muxArgs, (us) => {
      if (actualVideoDur > 0) {
        const pct = Math.min(99, 90 + Math.round((us / (actualVideoDur * 1_000_000)) * 9));
        job.progress = Math.max(job.progress, pct);
      }
    });

    // Verify exported file stream durations
    const { stdout: verifyOut } = await execFileAsync(FFPROBE_BIN, [
      '-v', 'error',
      '-show_format',
      '-show_streams',
      '-of', 'json',
      outputAbsPath,
    ]);
    const verifyData = JSON.parse(verifyOut);
    const outStreams = Array.isArray(verifyData.streams) ? verifyData.streams : [];
    const outVideo = outStreams.find((s) => s.codec_type === 'video');
    const outAudio = outStreams.find((s) => s.codec_type === 'audio');
    const outStat = await fsp.stat(outputAbsPath);

    const outVideoDur = Number(outVideo?.duration) || 0;
    const outAudioDur = Number(outAudio?.duration) || 0;
    const allowedDrop = Math.max(1.5, actualVideoDur * 0.05);
    if (!outVideo || outVideoDur < actualVideoDur - allowedDrop) {
      throw new Error(
        `Export verification failed: expected ~${actualVideoDur.toFixed(1)}s of video, got ${outVideoDur.toFixed(1)}s.`
      );
    }

    job.videoDuration = outVideoDur;
    job.audioDuration = outAudioDur;
    job.size = outStat.size;
    job.stage = 'Export complete!';
    job.progress = 100;
    job.status = 'done';
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function startExportJob(payload) {
  const rawVideoTrack = Array.isArray(payload.videoTrack) ? payload.videoTrack : [];
  const rawAudioTrack = Array.isArray(payload.audioTrack) ? payload.audioTrack : [];

  if (rawVideoTrack.length === 0) {
    throw new Error('Video timeline is empty. Add at least one video clip before exporting.');
  }

  // Save incoming export snapshot immediately on disk so user's arrangement is preserved
  await fsp.writeFile(LAST_EXPORT_FILE, JSON.stringify(payload, null, 2), 'utf8').catch(() => {});

  const videoClips = rawVideoTrack.map(sanitizeClip);
  if (videoClips.some((c) => !c)) {
    throw new Error('One or more video clips are invalid or missing.');
  }

  const audioClips = rawAudioTrack.map(sanitizeClip);
  if (audioClips.some((c) => !c)) {
    throw new Error('One or more music clips are invalid or missing.');
  }

  const muteVideoAudio = Boolean(payload.muteVideoAudio);
  const musicMuted = Boolean(payload.musicMuted);
  const videoVolume = Math.max(0, Math.min(2, Number(payload.videoVolume ?? 1)));
  const musicVolume = Math.max(0, Math.min(2, Number(payload.musicVolume ?? 0.85)));
  const trimMusicToVideo = payload.trimMusicToVideo !== false;
  const fadeOutMusic = payload.fadeOutMusic !== false;

  let outName = sanitizeFilename(payload.outputName || `edited_export_${Date.now()}.mp4`, `edited_export_${Date.now()}.mp4`);
  if (!outName.toLowerCase().endsWith('.mp4')) {
    outName = `${outName}.mp4`;
  }
  const outputAbsPath = path.join(WORKSPACE_ROOT, outName);
  const outputRelPath = path.relative(WORKSPACE_ROOT, outputAbsPath).split(path.sep).join('/');

  const metaByAbs = new Map();
  for (const clip of [...videoClips, ...audioClips]) {
    if (!metaByAbs.has(clip.absPath)) {
      metaByAbs.set(clip.absPath, await probeMedia(clip.absPath));
    }
  }

  const firstMeta = metaByAbs.get(videoClips[0].absPath);
  const firstW = firstMeta?.width || 1080;
  const firstH = firstMeta?.height || 1920;
  const isPortrait = firstH >= firstW;

  let maxW = 0;
  let maxH = 0;
  for (const clip of videoClips) {
    const m = metaByAbs.get(clip.absPath);
    if (m?.width > maxW) maxW = m.width;
    if (m?.height > maxH) maxH = m.height;
  }

  const rawW = Math.min(isPortrait ? 1080 : 1920, maxW || firstW);
  const rawH = Math.min(isPortrait ? 1920 : 1080, maxH || firstH);
  const targetW = rawW % 2 === 0 ? rawW : rawW - 1;
  const targetH = rawH % 2 === 0 ? rawH : rawH - 1;
  const targetFps = 30;

  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    status: 'running',
    progress: 0,
    stage: 'Preparing export...',
    outputRelPath,
    videoDuration: 0,
    audioDuration: 0,
    size: 0,
    error: null,
  };
  exportJobs.set(jobId, job);

  runExportPipeline(job, {
    videoClips,
    audioClips,
    metaByAbs,
    targetW,
    targetH,
    targetFps,
    muteVideoAudio,
    musicMuted,
    videoVolume,
    musicVolume,
    trimMusicToVideo,
    fadeOutMusic,
    outputAbsPath,
  }).catch((err) => {
    job.status = 'error';
    job.error = err.message || 'Unknown export error';
  });

  return job;
}

async function serveStatic(res, reqPath) {
  const target = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, target);
  const rel = path.relative(PUBLIC_DIR, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const data = await fsp.readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/api/files') {
      const files = await listMediaFiles();
      sendJson(res, 200, { files });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/project') {
      try {
        const raw = await fsp.readFile(PROJECT_BACKUP_FILE, 'utf8');
        sendJson(res, 200, { project: JSON.parse(raw) });
      } catch {
        sendJson(res, 200, { project: null });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/project') {
      const body = await readJsonBody(req);
      await fsp.writeFile(PROJECT_BACKUP_FILE, JSON.stringify(body, null, 2), 'utf8');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/folders') {
      sendJson(res, 200, { folders: loadLinkedFolders() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/folders') {
      const body = await readJsonBody(req);
      let rawPath = String(body.path || '').trim();
      if (!rawPath) {
        sendJson(res, 400, { error: 'Folder path is required' });
        return;
      }
      if (rawPath === '~' || rawPath.startsWith('~/')) {
        rawPath = path.join(os.homedir(), rawPath.slice(1));
      }
      const resolvedDir = path.resolve(rawPath);
      let stat;
      try {
        stat = await fsp.stat(resolvedDir);
      } catch {
        sendJson(res, 400, { error: `Folder not found: ${resolvedDir}` });
        return;
      }
      if (!stat.isDirectory()) {
        sendJson(res, 400, { error: `Path is not a folder: ${resolvedDir}` });
        return;
      }

      const folders = loadLinkedFolders();
      let folder = folders.find((f) => f.path === resolvedDir);
      if (!folder) {
        folder = {
          id: crypto.randomUUID().slice(0, 8),
          path: resolvedDir,
          name: path.basename(resolvedDir) || resolvedDir,
        };
        folders.push(folder);
        await saveLinkedFolders(folders);
      }
      const files = await listMediaFiles();
      sendJson(res, 200, { folder, files });
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/media') {
      const rel = urlObj.searchParams.get('file');
      const absPath = resolveSafePath(rel);
      if (!absPath) {
        sendJson(res, 400, { error: 'Invalid file parameter' });
        return;
      }
      await handleMediaStream(req, res, absPath);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/thumb') {
      const rel = urlObj.searchParams.get('file');
      const t = urlObj.searchParams.get('t') || '0';
      const absPath = resolveSafePath(rel);
      if (!absPath) {
        sendJson(res, 400, { error: 'Invalid file parameter' });
        return;
      }
      await handleThumb(res, absPath, t);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/upload') {
      await handleUpload(req, res, urlObj);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/export') {
      const body = await readJsonBody(req);
      const job = await startExportJob(body);
      sendJson(res, 202, { jobId: job.id, status: job.status, outputRelPath: job.outputRelPath });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/export/')) {
      const jobId = pathname.slice('/api/export/'.length);
      const job = exportJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'Export job not found' });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    if (req.method === 'GET') {
      await serveStatic(res, pathname);
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.requestTimeout = 0;

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Video Editor running at http://localhost:${PORT}`);
});
