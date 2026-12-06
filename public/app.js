(() => {
  const STORAGE_KEY = 'quick_cut_studio_v1';
  const MIN_CLIP_DURATION = 0.1;
  const CLIP_PALETTE_VIDEO = ['#263a7a', '#2d3273', '#1f4478', '#333b82', '#234b70'];
  const CLIP_PALETTE_AUDIO = ['#164a3e', '#1a5248', '#15444d', '#1e543a', '#164d44'];

  const el = {
    videoSelect: document.getElementById('videoSelect'),
    musicSelect: document.getElementById('musicSelect'),
    addVideoBtn: document.getElementById('addVideoBtn'),
    addMusicBtn: document.getElementById('addMusicBtn'),
    uploadVideoBtn: document.getElementById('uploadVideoBtn'),
    uploadVideoInput: document.getElementById('uploadVideoInput'),
    uploadMusicBtn: document.getElementById('uploadMusicBtn'),
    uploadMusicInput: document.getElementById('uploadMusicInput'),
    addFolderBtn: document.getElementById('addFolderBtn'),
    refreshFilesBtn: document.getElementById('refreshFilesBtn'),
    undoBtn: document.getElementById('undoBtn'),
    redoBtn: document.getElementById('redoBtn'),
    resetBtn: document.getElementById('resetBtn'),
    openExportBtn: document.getElementById('openExportBtn'),

    videoPlayer: document.getElementById('videoPlayer'),
    audioPlayer: document.getElementById('audioPlayer'),
    previewOverlay: document.getElementById('previewOverlay'),
    previewOverlayText: document.getElementById('previewOverlayText'),
    videoClipBadge: document.getElementById('videoClipBadge'),
    musicClipBadge: document.getElementById('musicClipBadge'),

    jumpStartBtn: document.getElementById('jumpStartBtn'),
    stepBackBigBtn: document.getElementById('stepBackBigBtn'),
    stepBackSmallBtn: document.getElementById('stepBackSmallBtn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    stepFwdSmallBtn: document.getElementById('stepFwdSmallBtn'),
    stepFwdBigBtn: document.getElementById('stepFwdBigBtn'),
    timecodeDisplay: document.getElementById('timecodeDisplay'),

    cutVideoBtn: document.getElementById('cutVideoBtn'),
    cutMusicBtn: document.getElementById('cutMusicBtn'),
    cutBothBtn: document.getElementById('cutBothBtn'),
    muteVideoAudioBtn: document.getElementById('muteVideoAudioBtn'),
    trackMuteVideoBtn: document.getElementById('trackMuteVideoBtn'),
    muteMusicBtn: document.getElementById('muteMusicBtn'),
    musicVolumeSlider: document.getElementById('musicVolumeSlider'),
    zoomSlider: document.getElementById('zoomSlider'),

    videoTrackDuration: document.getElementById('videoTrackDuration'),
    musicTrackDuration: document.getElementById('musicTrackDuration'),
    timelineScroll: document.getElementById('timelineScroll'),
    timelineCanvas: document.getElementById('timelineCanvas'),
    timelineRuler: document.getElementById('timelineRuler'),
    rulerCanvas: document.getElementById('rulerCanvas'),
    videoTrackLane: document.getElementById('videoTrackLane'),
    musicTrackLane: document.getElementById('musicTrackLane'),
    videoEmptyHint: document.getElementById('videoEmptyHint'),
    musicEmptyHint: document.getElementById('musicEmptyHint'),
    playhead: document.getElementById('playhead'),
    dropIndicator: document.getElementById('dropIndicator'),

    laterDropzone: document.getElementById('laterDropzone'),
    laterEmpty: document.getElementById('laterEmpty'),
    laterCount: document.getElementById('laterCount'),
    laterTabs: document.querySelectorAll('.later-tab'),

    exportModal: document.getElementById('exportModal'),
    closeExportBtn: document.getElementById('closeExportBtn'),
    cancelExportBtn: document.getElementById('cancelExportBtn'),
    startExportBtn: document.getElementById('startExportBtn'),
    exportFilenameInput: document.getElementById('exportFilenameInput'),
    exportSummary: document.getElementById('exportSummary'),
    trimMusicCheckbox: document.getElementById('trimMusicCheckbox'),
    fadeOutCheckbox: document.getElementById('fadeOutCheckbox'),
    exportProgressWrap: document.getElementById('exportProgressWrap'),
    exportProgressFill: document.getElementById('exportProgressFill'),
    exportProgressText: document.getElementById('exportProgressText'),
    exportResult: document.getElementById('exportResult'),
    fileDropOverlay: document.getElementById('fileDropOverlay'),
    toast: document.getElementById('toast'),
  };

  let mediaFiles = [];
  let undoStack = [];
  let redoStack = [];
  let laterFilter = 'all';
  let selectedClipId = null;
  let dragState = null; // { clipId, from: 'video' | 'audio' | 'later', type: 'video' | 'audio' }
  let dropTarget = null; // { zone: 'video' | 'audio' | 'later', index: number }

  let isPlaying = false;
  let playhead = 0;
  let lastRafTime = 0;
  let rafId = null;
  let activeVideoSrc = '';
  let activeAudioSrc = '';
  let rulerScrubbing = false;
  let exportPollTimer = null;
  let externalDragDepth = 0;

  const waveformCache = new Map(); // relPath -> Float32Array peaks
  const waveformPending = new Set();

  let state = {
    videoTrack: [],
    audioTrack: [],
    laterBin: [],
    muteVideoAudio: true,
    musicMuted: false,
    musicVolume: 0.85,
    pxPerSec: 14,
  };

  function uid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'clip_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, 2600);
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
  }

  function cloneProjectState() {
    return JSON.parse(JSON.stringify({
      videoTrack: state.videoTrack,
      audioTrack: state.audioTrack,
      laterBin: state.laterBin,
      muteVideoAudio: state.muteVideoAudio,
      musicMuted: state.musicMuted,
      musicVolume: state.musicVolume,
    }));
  }

  function pushUndoSnapshot() {
    undoStack.push(cloneProjectState());
    if (undoStack.length > 50) undoStack.shift();
    redoStack = [];
    updateUndoRedoButtons();
  }

  function updateUndoRedoButtons() {
    el.undoBtn.disabled = undoStack.length === 0;
    el.redoBtn.disabled = redoStack.length === 0;
  }

  let saveBackupTimer = null;

  function syncBackupToDisk() {
    clearTimeout(saveBackupTimer);
    saveBackupTimer = setTimeout(() => {
      fetch('/api/project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
      }).catch(() => {});
    }, 300);
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
    syncBackupToDisk();
  }

  function applyLoadedState(parsed) {
    if (parsed && Array.isArray(parsed.videoTrack)) {
      state = {
        videoTrack: parsed.videoTrack || [],
        audioTrack: parsed.audioTrack || [],
        laterBin: parsed.laterBin || [],
        muteVideoAudio: parsed.muteVideoAudio !== undefined ? Boolean(parsed.muteVideoAudio) : true,
        musicMuted: Boolean(parsed.musicMuted),
        musicVolume: Number.isFinite(parsed.musicVolume) ? parsed.musicVolume : 0.85,
        pxPerSec: Number.isFinite(parsed.pxPerSec) ? parsed.pxPerSec : 14,
      };
      return true;
    }
    return false;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      return applyLoadedState(JSON.parse(raw));
    } catch {
      // ignore parse errors
    }
    return false;
  }

  function getTrackDuration(track) {
    return track.reduce((acc, c) => acc + Math.max(0, c.end - c.start), 0);
  }

  function getTotalTimelineDuration() {
    return Math.max(getTrackDuration(state.videoTrack), getTrackDuration(state.audioTrack));
  }

  function findClipAtTime(track, t) {
    let cursor = 0;
    for (let i = 0; i < track.length; i++) {
      const clip = track[i];
      const dur = clip.end - clip.start;
      if (t >= cursor && t < cursor + dur) {
        return { clip, index: i, trackStart: cursor, localOffset: t - cursor };
      }
      cursor += dur;
    }
    return null;
  }

  function findFileMeta(relPath) {
    return mediaFiles.find((f) => f.relPath === relPath) || null;
  }

  function makeClipFromFile(fileMeta, indexHint = 0) {
    const type = fileMeta.kind === 'video' ? 'video' : 'audio';
    const palette = type === 'video' ? CLIP_PALETTE_VIDEO : CLIP_PALETTE_AUDIO;
    return {
      id: uid(),
      type,
      file: fileMeta.relPath,
      fileDuration: fileMeta.duration || 0,
      start: 0,
      end: Math.max(0.2, fileMeta.duration || 1),
      label: fileMeta.name.replace(/\.[^.]+$/, ''),
      color: palette[indexHint % palette.length],
    };
  }

  async function fetchMediaFiles() {
    const res = await fetch('/api/files');
    const data = await res.json();
    mediaFiles = Array.isArray(data.files) ? data.files : [];
    populateMediaSelectors();
  }

  function formatFileOptionLabel(meta) {
    let display = meta.relPath;
    if (meta.relPath.startsWith('ext/')) {
      const parts = meta.relPath.split('/');
      const rest = parts.slice(2).join('/');
      display = `[${meta.folderLabel || 'Folder'}]/${rest}`;
    }
    return `${display} (${formatTime(meta.duration)})`;
  }

  function populateMediaSelectors() {
    const videos = mediaFiles.filter((f) => f.kind === 'video');
    const audios = mediaFiles.filter((f) => f.kind === 'audio');

    const prevVideo = el.videoSelect.value;
    const prevMusic = el.musicSelect.value;

    el.videoSelect.innerHTML = '';
    if (videos.length === 0) {
      el.videoSelect.innerHTML = '<option value="">No videos found</option>';
    } else {
      for (const v of videos) {
        const opt = document.createElement('option');
        opt.value = v.relPath;
        opt.textContent = formatFileOptionLabel(v);
        el.videoSelect.appendChild(opt);
      }
      if (prevVideo && videos.some((v) => v.relPath === prevVideo)) {
        el.videoSelect.value = prevVideo;
      } else {
        const preferred = videos[0];
        el.videoSelect.value = preferred.relPath;
      }
    }

    el.musicSelect.innerHTML = '';
    if (audios.length === 0) {
      el.musicSelect.innerHTML = '<option value="">No music found</option>';
    } else {
      for (const a of audios) {
        const opt = document.createElement('option');
        opt.value = a.relPath;
        opt.textContent = formatFileOptionLabel(a);
        el.musicSelect.appendChild(opt);
      }
      if (prevMusic && audios.some((a) => a.relPath === prevMusic)) {
        el.musicSelect.value = prevMusic;
      }
    }
  }

  // Waveform decoding & drawing
  async function ensureWaveform(relPath) {
    if (waveformCache.has(relPath) || waveformPending.has(relPath)) return;
    waveformPending.add(relPath);
    try {
      const resp = await fetch(`/api/media?file=${encodeURIComponent(relPath)}`);
      const arrBuf = await resp.arrayBuffer();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(arrBuf);
      const chan = decoded.getChannelData(0);
      const bucketCount = 1200;
      const step = Math.max(1, Math.floor(chan.length / bucketCount));
      const peaks = new Float32Array(bucketCount);
      for (let i = 0; i < bucketCount; i++) {
        let max = 0;
        const offset = i * step;
        const limit = Math.min(chan.length, offset + step);
        for (let j = offset; j < limit; j += Math.max(1, Math.floor(step / 16))) {
          const val = Math.abs(chan[j]);
          if (val > max) max = val;
        }
        peaks[i] = max;
      }
      waveformCache.set(relPath, peaks);
      ctx.close().catch(() => {});
      drawAllWaveforms();
    } catch {
      // waveform is decorative; ignore decode error
    } finally {
      waveformPending.delete(relPath);
    }
  }

  function drawAllWaveforms() {
    const canvases = document.querySelectorAll('canvas.clip-waveform');
    for (const canvas of canvases) {
      const file = canvas.dataset.file;
      const start = Number(canvas.dataset.start);
      const end = Number(canvas.dataset.end);
      const fileDur = Number(canvas.dataset.filedur) || 1;
      const peaks = waveformCache.get(file);
      if (!peaks) continue;

      const width = canvas.clientWidth || 100;
      const height = canvas.clientHeight || 90;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = 'rgba(130, 247, 212, 0.55)';

      const startFrac = Math.max(0, Math.min(1, start / fileDur));
      const endFrac = Math.max(startFrac, Math.min(1, end / fileDur));
      const barWidth = 2;
      const gap = 1;
      const midY = height / 2;

      for (let x = 0; x < width; x += barWidth + gap) {
        const frac = startFrac + (x / Math.max(1, width)) * (endFrac - startFrac);
        const idx = Math.min(peaks.length - 1, Math.floor(frac * peaks.length));
        const amp = Math.max(0.06, peaks[idx]);
        const barH = amp * (height * 0.72);
        ctx.fillRect(x, midY - barH / 2, barWidth, barH);
      }
    }
  }

  // Ruler rendering
  function drawRuler(totalWidthPx, totalDuration) {
    const canvas = el.rulerCanvas;
    canvas.width = totalWidthPx;
    canvas.height = 28;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, totalWidthPx, 28);

    const pxPerSec = state.pxPerSec;
    let majorStep = 10;
    if (pxPerSec >= 50) majorStep = 1;
    else if (pxPerSec >= 25) majorStep = 2;
    else if (pxPerSec >= 12) majorStep = 5;
    else if (pxPerSec >= 6) majorStep = 10;
    else majorStep = 20;

    const minorStep = majorStep / 5;
    const maxSec = Math.ceil(totalDuration + 15);

    ctx.strokeStyle = '#3c455d';
    ctx.fillStyle = '#8f9bb3';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';

    for (let t = 0; t <= maxSec; t += minorStep) {
      const rounded = Math.round(t * 100) / 100;
      const x = 6 + rounded * pxPerSec;
      const isMajor = Math.abs(rounded % majorStep) < 0.01 || Math.abs((rounded % majorStep) - majorStep) < 0.01;
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? 10 : 19);
      ctx.lineTo(x, 28);
      ctx.stroke();

      if (isMajor) {
        const mins = Math.floor(rounded / 60);
        const secs = Math.floor(rounded % 60);
        const label = `${mins}:${String(secs).padStart(2, '0')}`;
        ctx.fillText(label, x + 3, 12);
      }
    }
  }

  function renderMuteAndAudioControls() {
    // Video audio mute
    if (state.muteVideoAudio) {
      el.muteVideoAudioBtn.classList.add('active');
      el.muteVideoAudioBtn.textContent = '🔇 Video Audio: Muted';
      el.trackMuteVideoBtn.classList.add('active');
      el.trackMuteVideoBtn.textContent = '🔇 Video Audio Muted';
    } else {
      el.muteVideoAudioBtn.classList.remove('active');
      el.muteVideoAudioBtn.textContent = '🔊 Video Audio: On';
      el.trackMuteVideoBtn.classList.remove('active');
      el.trackMuteVideoBtn.textContent = '🔊 Video Audio On';
    }

    // Music mute
    if (state.musicMuted) {
      el.muteMusicBtn.classList.add('active');
      el.muteMusicBtn.textContent = '🔇 Music Muted';
    } else {
      el.muteMusicBtn.classList.remove('active');
      el.muteMusicBtn.textContent = '🔊 Music On';
    }

    el.musicVolumeSlider.value = String(state.musicVolume);
    el.zoomSlider.value = String(state.pxPerSec);
    el.videoPlayer.muted = state.muteVideoAudio;
    el.audioPlayer.muted = state.musicMuted;
    el.audioPlayer.volume = Math.max(0, Math.min(1, state.musicVolume));
  }

  function createClipElement(clip, trackType) {
    const dur = Math.max(0.05, clip.end - clip.start);
    const widthPx = Math.max(36, dur * state.pxPerSec);

    const block = document.createElement('div');
    block.className = `clip-block ${trackType === 'video' ? 'clip-video' : 'clip-audio'}`;
    if (clip.id === selectedClipId) block.classList.add('selected');
    block.style.width = `${widthPx}px`;
    if (clip.color) {
      block.style.background = clip.color;
    }
    block.draggable = true;
    block.dataset.id = clip.id;
    block.dataset.track = trackType;

    // Background visual (thumbnails for video, waveform canvas for music)
    if (trackType === 'video') {
      const thumbs = document.createElement('div');
      thumbs.className = 'clip-thumbs';
      const thumbCount = Math.max(1, Math.min(6, Math.floor(widthPx / 64)));
      for (let i = 0; i < thumbCount; i++) {
        const t = clip.start + ((i + 0.5) / thumbCount) * dur;
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.src = `/api/thumb?file=${encodeURIComponent(clip.file)}&t=${t.toFixed(1)}`;
        img.alt = '';
        thumbs.appendChild(img);
      }
      block.appendChild(thumbs);
    } else {
      const wave = document.createElement('canvas');
      wave.className = 'clip-waveform';
      wave.dataset.file = clip.file;
      wave.dataset.start = String(clip.start);
      wave.dataset.end = String(clip.end);
      wave.dataset.filedur = String(clip.fileDuration || findFileMeta(clip.file)?.duration || dur);
      block.appendChild(wave);
      ensureWaveform(clip.file);
    }

    // Header
    const header = document.createElement('div');
    header.className = 'clip-header';

    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = clip.label || clip.file;
    label.title = 'Double-click to rename';
    label.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const next = prompt('Rename part:', clip.label);
      if (next !== null && next.trim()) {
        pushUndoSnapshot();
        clip.label = next.trim();
        renderAll();
      }
    });

    const actions = document.createElement('div');
    actions.className = 'clip-actions';

    const laterBtn = document.createElement('button');
    laterBtn.className = 'clip-btn';
    laterBtn.textContent = '→ Later';
    laterBtn.title = 'Move part to right-side For Later pane';
    laterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moveClipToLater(clip.id, trackType);
    });

    const dupBtn = document.createElement('button');
    dupBtn.className = 'clip-btn';
    dupBtn.textContent = '⧉';
    dupBtn.title = 'Duplicate part';
    dupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      duplicateClip(clip.id, trackType);
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'clip-btn clip-btn-danger';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete part';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteClip(clip.id, trackType);
    });

    actions.append(laterBtn, dupBtn, delBtn);
    header.append(label, actions);
    block.appendChild(header);

    // Footer
    const footer = document.createElement('div');
    footer.className = 'clip-footer';
    footer.innerHTML = `<span>${formatTime(dur)}</span><span>${formatTime(clip.start)}–${formatTime(clip.end)}</span>`;
    block.appendChild(footer);

    // Click to select & move playhead to clicked position on timeline
    block.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectedClipId = clip.id;
      const laneRect = (trackType === 'video' ? el.videoTrackLane : el.musicTrackLane).getBoundingClientRect();
      const x = e.clientX - laneRect.left - 6;
      seekTo(Math.max(0, x / state.pxPerSec));
      renderTimeline();
    });

    // Drag start
    block.addEventListener('dragstart', (e) => {
      dragState = { clipId: clip.id, from: trackType, type: clip.type };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', clip.id);
      requestAnimationFrame(() => block.classList.add('dragging'));
    });

    block.addEventListener('dragend', () => {
      block.classList.remove('dragging');
      clearDragVisuals();
      dragState = null;
      dropTarget = null;
    });

    return block;
  }

  function renderTimeline() {
    const videoDur = getTrackDuration(state.videoTrack);
    const audioDur = getTrackDuration(state.audioTrack);
    const totalDur = Math.max(videoDur, audioDur, 20);

    el.videoTrackDuration.textContent = formatTime(videoDur);
    el.musicTrackDuration.textContent = formatTime(audioDur);

    const viewWidth = el.timelineScroll.clientWidth || 800;
    const totalWidthPx = Math.max(viewWidth, Math.ceil((totalDur + 15) * state.pxPerSec) + 40);
    el.timelineCanvas.style.width = `${totalWidthPx}px`;

    drawRuler(totalWidthPx, totalDur);

    // Render Video Lane
    el.videoTrackLane.querySelectorAll('.clip-block').forEach((n) => n.remove());
    el.videoEmptyHint.classList.toggle('hidden', state.videoTrack.length > 0);
    for (const clip of state.videoTrack) {
      el.videoTrackLane.appendChild(createClipElement(clip, 'video'));
    }

    // Render Music Lane
    el.musicTrackLane.querySelectorAll('.clip-block').forEach((n) => n.remove());
    el.musicEmptyHint.classList.toggle('hidden', state.audioTrack.length > 0);
    for (const clip of state.audioTrack) {
      el.musicTrackLane.appendChild(createClipElement(clip, 'audio'));
    }

    requestAnimationFrame(drawAllWaveforms);
    updatePlayheadUI();
  }

  function renderLaterPane() {
    el.laterCount.textContent = String(state.laterBin.length);
    el.laterDropzone.querySelectorAll('.later-card').forEach((n) => n.remove());

    const visibleItems = state.laterBin.filter((item) => {
      if (laterFilter === 'all') return true;
      return item.type === laterFilter;
    });

    el.laterEmpty.classList.toggle('hidden', visibleItems.length > 0);

    for (const clip of visibleItems) {
      const dur = Math.max(0.05, clip.end - clip.start);
      const card = document.createElement('div');
      card.className = `later-card type-${clip.type}`;
      card.draggable = true;
      card.dataset.id = clip.id;

      if (clip.type === 'video') {
        const img = document.createElement('img');
        img.className = 'later-thumb';
        const mid = clip.start + dur / 2;
        img.src = `/api/thumb?file=${encodeURIComponent(clip.file)}&t=${mid.toFixed(1)}`;
        img.alt = clip.label;
        card.appendChild(img);
      } else {
        const icon = document.createElement('div');
        icon.className = 'later-thumb';
        icon.textContent = '🎵';
        card.appendChild(icon);
      }

      const info = document.createElement('div');
      info.className = 'later-card-info';

      const top = document.createElement('div');
      top.className = 'later-card-top';
      const badge = document.createElement('span');
      badge.className = `type-badge type-badge-${clip.type}`;
      badge.textContent = clip.type === 'video' ? 'VIDEO' : 'MUSIC';

      const label = document.createElement('span');
      label.className = 'later-card-label';
      label.textContent = clip.label;
      label.title = 'Double-click to rename';
      label.addEventListener('dblclick', () => {
        const next = prompt('Rename saved part:', clip.label);
        if (next !== null && next.trim()) {
          pushUndoSnapshot();
          clip.label = next.trim();
          renderAll();
        }
      });

      top.append(badge, label);

      const meta = document.createElement('div');
      meta.className = 'later-card-meta';
      meta.textContent = `${formatTime(dur)}  (${formatTime(clip.start)}–${formatTime(clip.end)})`;

      const actions = document.createElement('div');
      actions.className = 'later-card-actions';

      const restoreBtn = document.createElement('button');
      restoreBtn.textContent = '← Timeline';
      restoreBtn.title = 'Append back to matching track';
      restoreBtn.addEventListener('click', () => restoreFromLater(clip.id));

      const removeBtn = document.createElement('button');
      removeBtn.textContent = '✕ Remove';
      removeBtn.addEventListener('click', () => deleteFromLater(clip.id));

      actions.append(restoreBtn, removeBtn);
      info.append(top, meta, actions);
      card.appendChild(info);

      card.addEventListener('dragstart', (e) => {
        dragState = { clipId: clip.id, from: 'later', type: clip.type };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', clip.id);
      });

      card.addEventListener('dragend', () => {
        clearDragVisuals();
        dragState = null;
        dropTarget = null;
      });

      el.laterDropzone.appendChild(card);
    }
  }

  function updatePlayheadUI() {
    const totalDur = getTotalTimelineDuration();
    const clamped = Math.max(0, Math.min(playhead, totalDur || 0));
    const x = 6 + clamped * state.pxPerSec;
    el.playhead.style.left = `${x}px`;
    el.timecodeDisplay.textContent = `${formatTime(clamped)} / ${formatTime(totalDur)}`;

    const vHit = findClipAtTime(state.videoTrack, clamped);
    const aHit = findClipAtTime(state.audioTrack, clamped);
    el.videoClipBadge.textContent = vHit
      ? `Video: ${vHit.clip.label} (${formatTime(vHit.clip.start + vHit.localOffset)})`
      : state.videoTrack.length > 0 ? 'Video: End of track' : 'No video clip';
    el.musicClipBadge.textContent = aHit
      ? `Music: ${aHit.clip.label} (${formatTime(aHit.clip.start + aHit.localOffset)})`
      : state.audioTrack.length > 0 ? 'Music: End of track' : 'No music clip';
  }

  function renderAll() {
    renderMuteAndAudioControls();
    renderTimeline();
    renderLaterPane();
    syncMediaToPlayhead(true);
    saveState();
    updateUndoRedoButtons();
  }

  // Synchronized Preview Engine
  function syncMediaToPlayhead(forceSeek = false) {
    const vHit = findClipAtTime(state.videoTrack, playhead);
    if (!vHit) {
      el.videoPlayer.pause();
      el.previewOverlay.classList.remove('hidden');
      el.previewOverlayText.textContent =
        state.videoTrack.length === 0 ? 'Add a video clip to begin' : 'End of video timeline';
    } else {
      el.previewOverlay.classList.add('hidden');
      const desiredSrc = `/api/media?file=${encodeURIComponent(vHit.clip.file)}`;
      const desiredTime = vHit.clip.start + vHit.localOffset;

      if (activeVideoSrc !== desiredSrc) {
        activeVideoSrc = desiredSrc;
        el.videoPlayer.src = desiredSrc;
        el.videoPlayer.addEventListener(
          'loadedmetadata',
          () => {
            el.videoPlayer.currentTime = desiredTime;
            el.videoPlayer.muted = state.muteVideoAudio;
            if (isPlaying) el.videoPlayer.play().catch(() => {});
          },
          { once: true }
        );
      } else if (el.videoPlayer.readyState >= 1) {
        if (forceSeek || Math.abs(el.videoPlayer.currentTime - desiredTime) > 0.22) {
          el.videoPlayer.currentTime = desiredTime;
        }
        el.videoPlayer.muted = state.muteVideoAudio;
        if (isPlaying && el.videoPlayer.paused) {
          el.videoPlayer.play().catch(() => {});
        } else if (!isPlaying && !el.videoPlayer.paused) {
          el.videoPlayer.pause();
        }
      }
    }

    const aHit = findClipAtTime(state.audioTrack, playhead);
    if (!aHit) {
      el.audioPlayer.pause();
    } else {
      const desiredAudioSrc = `/api/media?file=${encodeURIComponent(aHit.clip.file)}`;
      const desiredAudioTime = aHit.clip.start + aHit.localOffset;

      if (activeAudioSrc !== desiredAudioSrc) {
        activeAudioSrc = desiredAudioSrc;
        el.audioPlayer.src = desiredAudioSrc;
        el.audioPlayer.addEventListener(
          'loadedmetadata',
          () => {
            el.audioPlayer.currentTime = desiredAudioTime;
            el.audioPlayer.muted = state.musicMuted;
            el.audioPlayer.volume = Math.max(0, Math.min(1, state.musicVolume));
            if (isPlaying) el.audioPlayer.play().catch(() => {});
          },
          { once: true }
        );
      } else if (el.audioPlayer.readyState >= 1) {
        if (forceSeek || Math.abs(el.audioPlayer.currentTime - desiredAudioTime) > 0.25) {
          el.audioPlayer.currentTime = desiredAudioTime;
        }
        el.audioPlayer.muted = state.musicMuted;
        el.audioPlayer.volume = Math.max(0, Math.min(1, state.musicVolume));
        if (isPlaying && el.audioPlayer.paused) {
          el.audioPlayer.play().catch(() => {});
        } else if (!isPlaying && !el.audioPlayer.paused) {
          el.audioPlayer.pause();
        }
      }
    }
  }

  function tickPlayback(now) {
    if (!isPlaying) return;
    const dt = Math.min(0.1, (now - lastRafTime) / 1000);
    lastRafTime = now;

    const totalDur = getTotalTimelineDuration();
    playhead += dt;
    if (playhead >= totalDur) {
      playhead = totalDur;
      pausePlayback();
      updatePlayheadUI();
      return;
    }

    syncMediaToPlayhead(false);
    updatePlayheadUI();

    // Auto-scroll timeline to keep playhead visible
    const playheadX = 6 + playhead * state.pxPerSec;
    const scrollLeft = el.timelineScroll.scrollLeft;
    const viewW = el.timelineScroll.clientWidth;
    if (playheadX > scrollLeft + viewW - 40) {
      el.timelineScroll.scrollLeft = playheadX - 80;
    }

    rafId = requestAnimationFrame(tickPlayback);
  }

  function startPlayback() {
    const totalDur = getTotalTimelineDuration();
    if (totalDur <= 0) {
      showToast('Add a video or music clip first');
      return;
    }
    if (playhead >= totalDur - 0.05) {
      playhead = 0;
    }
    isPlaying = true;
    el.playPauseBtn.textContent = '⏸ Pause';
    lastRafTime = performance.now();
    syncMediaToPlayhead(true);
    rafId = requestAnimationFrame(tickPlayback);
  }

  function pausePlayback() {
    isPlaying = false;
    el.playPauseBtn.textContent = '▶ Play';
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    el.videoPlayer.pause();
    el.audioPlayer.pause();
  }

  function togglePlayPause() {
    if (isPlaying) pausePlayback();
    else startPlayback();
  }

  function seekTo(t) {
    const totalDur = getTotalTimelineDuration();
    playhead = Math.max(0, Math.min(t, totalDur));
    syncMediaToPlayhead(true);
    updatePlayheadUI();
  }

  // Cutting / Splitting
  function cutTrackAtPlayhead(trackType) {
    const track = trackType === 'video' ? state.videoTrack : state.audioTrack;
    const hit = findClipAtTime(track, playhead);
    if (!hit) {
      showToast(`Move playhead inside a ${trackType === 'video' ? 'video' : 'music'} clip to cut`);
      return false;
    }

    const { clip, index, localOffset } = hit;
    const clipDur = clip.end - clip.start;
    if (localOffset < MIN_CLIP_DURATION || clipDur - localOffset < MIN_CLIP_DURATION) {
      showToast('Too close to clip edge (minimum part length is 0.1s)');
      return false;
    }

    pushUndoSnapshot();
    const splitPoint = clip.start + localOffset;
    const palette = trackType === 'video' ? CLIP_PALETTE_VIDEO : CLIP_PALETTE_AUDIO;

    const partA = {
      ...clip,
      id: uid(),
      end: splitPoint,
      label: `${clip.label} (A)`,
    };
    const partB = {
      ...clip,
      id: uid(),
      start: splitPoint,
      label: `${clip.label} (B)`,
      color: palette[(index + 1) % palette.length],
    };

    track.splice(index, 1, partA, partB);
    selectedClipId = partB.id;
    renderAll();
    showToast(`Cut ${trackType === 'video' ? 'video' : 'music'} at ${formatTime(playhead)}`);
    return true;
  }

  // Clip actions
  function moveClipToLater(clipId, fromTrack) {
    const track = fromTrack === 'video' ? state.videoTrack : state.audioTrack;
    const idx = track.findIndex((c) => c.id === clipId);
    if (idx === -1) return;
    pushUndoSnapshot();
    const [clip] = track.splice(idx, 1);
    state.laterBin.unshift(clip);
    if (selectedClipId === clipId) selectedClipId = null;
    playhead = Math.min(playhead, getTotalTimelineDuration());
    renderAll();
  }

  function restoreFromLater(clipId) {
    const idx = state.laterBin.findIndex((c) => c.id === clipId);
    if (idx === -1) return;
    pushUndoSnapshot();
    const [clip] = state.laterBin.splice(idx, 1);
    const targetTrack = clip.type === 'video' ? state.videoTrack : state.audioTrack;
    targetTrack.push(clip);
    selectedClipId = clip.id;
    renderAll();
  }

  function deleteFromLater(clipId) {
    const idx = state.laterBin.findIndex((c) => c.id === clipId);
    if (idx === -1) return;
    pushUndoSnapshot();
    state.laterBin.splice(idx, 1);
    renderAll();
  }

  function duplicateClip(clipId, trackType) {
    const track = trackType === 'video' ? state.videoTrack : state.audioTrack;
    const idx = track.findIndex((c) => c.id === clipId);
    if (idx === -1) return;
    pushUndoSnapshot();
    const orig = track[idx];
    const copy = {
      ...orig,
      id: uid(),
      label: `${orig.label} (copy)`,
    };
    track.splice(idx + 1, 0, copy);
    selectedClipId = copy.id;
    renderAll();
  }

  function deleteClip(clipId, trackType) {
    const track = trackType === 'video' ? state.videoTrack : state.audioTrack;
    const idx = track.findIndex((c) => c.id === clipId);
    if (idx === -1) return;
    pushUndoSnapshot();
    track.splice(idx, 1);
    if (selectedClipId === clipId) selectedClipId = null;
    playhead = Math.min(playhead, getTotalTimelineDuration());
    renderAll();
  }

  // Drag & Drop Helpers
  function clearDragVisuals() {
    el.videoTrackLane.classList.remove('drag-over', 'drag-invalid');
    el.musicTrackLane.classList.remove('drag-over', 'drag-invalid');
    el.laterDropzone.classList.remove('drag-over');
    el.dropIndicator.classList.add('hidden');
  }

  function computeTrackInsertIndex(laneEl, clientX) {
    const blocks = Array.from(laneEl.querySelectorAll('.clip-block'));
    const canvasRect = el.timelineCanvas.getBoundingClientRect();
    const laneRect = laneEl.getBoundingClientRect();

    let insertIdx = blocks.length;
    let indicatorLeft = 6;

    if (blocks.length > 0) {
      const lastRect = blocks[blocks.length - 1].getBoundingClientRect();
      indicatorLeft = lastRect.right - canvasRect.left + 1;
    }

    for (let i = 0; i < blocks.length; i++) {
      const rect = blocks[i].getBoundingClientRect();
      const mid = rect.left + rect.width / 2;
      if (clientX < mid) {
        insertIdx = i;
        indicatorLeft = rect.left - canvasRect.left - 2;
        break;
      }
    }

    return {
      insertIdx,
      indicatorLeft,
      indicatorTop: laneRect.top - canvasRect.top + 8,
      indicatorHeight: laneRect.height - 16,
    };
  }

  function isExternalFileDrag(e) {
    if (dragState) return false;
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }

  function setupTrackDropZone(laneEl, targetType) {
    laneEl.addEventListener('dragover', (e) => {
      if (isExternalFileDrag(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        laneEl.classList.remove('drag-invalid');
        laneEl.classList.add('drag-over');
        const pos = computeTrackInsertIndex(laneEl, e.clientX);
        el.dropIndicator.style.left = `${pos.indicatorLeft}px`;
        el.dropIndicator.style.top = `${pos.indicatorTop}px`;
        el.dropIndicator.style.height = `${pos.indicatorHeight}px`;
        el.dropIndicator.classList.remove('hidden');
        return;
      }
      if (!dragState) return;
      e.preventDefault();
      if (dragState.type !== targetType) {
        laneEl.classList.add('drag-invalid');
        e.dataTransfer.dropEffect = 'none';
        el.dropIndicator.classList.add('hidden');
        return;
      }
      e.dataTransfer.dropEffect = 'move';
      laneEl.classList.remove('drag-invalid');
      laneEl.classList.add('drag-over');

      const pos = computeTrackInsertIndex(laneEl, e.clientX);
      dropTarget = { zone: targetType, index: pos.insertIdx };
      el.dropIndicator.style.left = `${pos.indicatorLeft}px`;
      el.dropIndicator.style.top = `${pos.indicatorTop}px`;
      el.dropIndicator.style.height = `${pos.indicatorHeight}px`;
      el.dropIndicator.classList.remove('hidden');
    });

    laneEl.addEventListener('dragleave', (e) => {
      if (!laneEl.contains(e.relatedTarget)) {
        laneEl.classList.remove('drag-over', 'drag-invalid');
        el.dropIndicator.classList.add('hidden');
      }
    });

    laneEl.addEventListener('drop', (e) => {
      if (isExternalFileDrag(e)) {
        e.preventDefault();
        e.stopPropagation();
        externalDragDepth = 0;
        el.fileDropOverlay.classList.add('hidden');
        const pos = computeTrackInsertIndex(laneEl, e.clientX);
        clearDragVisuals();
        handleExternalFileDrop(e.dataTransfer.files, { targetZone: targetType, insertIdx: pos.insertIdx });
        return;
      }
      e.preventDefault();
      if (!dragState || dragState.type !== targetType) {
        clearDragVisuals();
        return;
      }
      const pos = computeTrackInsertIndex(laneEl, e.clientX);
      executeDrop(targetType, pos.insertIdx);
      clearDragVisuals();
    });
  }

  function computeLaterInsertIndex(clientY) {
    const cards = Array.from(el.laterDropzone.querySelectorAll('.later-card'));
    for (let i = 0; i < cards.length; i++) {
      const rect = cards[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        const cardId = cards[i].dataset.id;
        return state.laterBin.findIndex((c) => c.id === cardId);
      }
    }
    return state.laterBin.length;
  }

  function setupLaterDropZone() {
    el.laterDropzone.addEventListener('dragover', (e) => {
      if (isExternalFileDrag(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        el.laterDropzone.classList.add('drag-over');
        el.dropIndicator.classList.add('hidden');
        return;
      }
      if (!dragState) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.laterDropzone.classList.add('drag-over');
      el.dropIndicator.classList.add('hidden');
    });

    el.laterDropzone.addEventListener('dragleave', (e) => {
      if (!el.laterDropzone.contains(e.relatedTarget)) {
        el.laterDropzone.classList.remove('drag-over');
      }
    });

    el.laterDropzone.addEventListener('drop', (e) => {
      if (isExternalFileDrag(e)) {
        e.preventDefault();
        e.stopPropagation();
        externalDragDepth = 0;
        el.fileDropOverlay.classList.add('hidden');
        const insertIdx = computeLaterInsertIndex(e.clientY);
        clearDragVisuals();
        handleExternalFileDrop(e.dataTransfer.files, { targetZone: 'later', insertIdx });
        return;
      }
      e.preventDefault();
      if (!dragState) return;
      const insertIdx = computeLaterInsertIndex(e.clientY);
      executeDrop('later', insertIdx);
      clearDragVisuals();
    });
  }

  function setupGlobalFileDrop() {
    window.addEventListener('dragenter', (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      externalDragDepth += 1;
      el.fileDropOverlay.classList.remove('hidden');
    });

    window.addEventListener('dragover', (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', (e) => {
      if (!isExternalFileDrag(e)) return;
      externalDragDepth = Math.max(0, externalDragDepth - 1);
      if (externalDragDepth === 0) {
        el.fileDropOverlay.classList.add('hidden');
      }
    });

    window.addEventListener('drop', (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      externalDragDepth = 0;
      el.fileDropOverlay.classList.add('hidden');
      clearDragVisuals();
      handleExternalFileDrop(e.dataTransfer.files, { targetZone: 'auto', insertIdx: null });
    });
  }

  function executeDrop(targetZone, rawInsertIdx) {
    if (!dragState) return;
    const { clipId, from } = dragState;

    const sourceList =
      from === 'video' ? state.videoTrack : from === 'audio' ? state.audioTrack : state.laterBin;
    const destList =
      targetZone === 'video'
        ? state.videoTrack
        : targetZone === 'audio'
        ? state.audioTrack
        : state.laterBin;

    const srcIdx = sourceList.findIndex((c) => c.id === clipId);
    if (srcIdx === -1) return;

    pushUndoSnapshot();
    const [clip] = sourceList.splice(srcIdx, 1);
    let insertIdx = Math.max(0, Math.min(rawInsertIdx, destList.length));
    if (sourceList === destList && srcIdx < rawInsertIdx) {
      insertIdx = Math.max(0, rawInsertIdx - 1);
    }
    destList.splice(insertIdx, 0, clip);
    selectedClipId = clip.id;
    renderAll();
  }

  // File Uploads & External Folder Linking
  function uploadSingleFileWithProgress(fileObj, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/upload?name=${encodeURIComponent(fileObj.name)}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300 && data.file) {
            resolve(data.file);
          } else {
            reject(new Error(data.error || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send(fileObj);
    });
  }

  async function handleFileUpload(fileList, options = {}) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return;

    const targetZone = options.targetZone || 'auto';
    let insertIdx = Number.isInteger(options.insertIdx) ? options.insertIdx : null;
    const uploadedMetas = [];
    const errors = [];

    for (let i = 0; i < files.length; i++) {
      const fileObj = files[i];
      showToast(`Importing ${fileObj.name} (${i + 1}/${files.length})...`);
      try {
        const meta = await uploadSingleFileWithProgress(fileObj, (pct) => {
          showToast(`Importing ${fileObj.name} (${pct}%)...`);
        });
        uploadedMetas.push(meta);
      } catch (err) {
        errors.push(`${fileObj.name}: ${err.message}`);
      }
    }

    if (uploadedMetas.length > 0) {
      await fetchMediaFiles();
      pushUndoSnapshot();

      for (const meta of uploadedMetas) {
        const clip = makeClipFromFile(
          meta,
          meta.kind === 'video' ? state.videoTrack.length : state.audioTrack.length
        );
        if (meta.kind === 'video') {
          el.videoSelect.value = meta.relPath;
        } else {
          el.musicSelect.value = meta.relPath;
        }

        if (targetZone === 'later') {
          const idx = insertIdx !== null ? Math.max(0, Math.min(insertIdx, state.laterBin.length)) : 0;
          state.laterBin.splice(idx, 0, clip);
          if (insertIdx !== null) insertIdx += 1;
        } else if (targetZone === 'video' && meta.kind === 'video') {
          const idx = insertIdx !== null ? Math.max(0, Math.min(insertIdx, state.videoTrack.length)) : state.videoTrack.length;
          state.videoTrack.splice(idx, 0, clip);
          if (insertIdx !== null) insertIdx += 1;
        } else if (targetZone === 'audio' && meta.kind === 'audio') {
          const idx = insertIdx !== null ? Math.max(0, Math.min(insertIdx, state.audioTrack.length)) : state.audioTrack.length;
          state.audioTrack.splice(idx, 0, clip);
          if (insertIdx !== null) insertIdx += 1;
        } else if (meta.kind === 'video') {
          state.videoTrack.push(clip);
        } else {
          state.audioTrack.push(clip);
        }
        selectedClipId = clip.id;
      }

      renderAll();
    }

    if (errors.length > 0 && uploadedMetas.length === 0) {
      showToast(`Import failed: ${errors[0]}`);
    } else if (errors.length > 0) {
      showToast(`Imported ${uploadedMetas.length}, ${errors.length} failed (${errors[0]})`);
    } else {
      showToast(`Added ${uploadedMetas.length} file${uploadedMetas.length === 1 ? '' : 's'}`);
    }
  }

  async function handleExternalFileDrop(fileList, options) {
    await handleFileUpload(fileList, options);
  }

  async function linkExternalFolder() {
    const raw = prompt(
      'Enter the full path to a folder on your Mac (e.g. ~/Downloads or /Users/you/Movies):'
    );
    if (!raw || !raw.trim()) return;
    try {
      const resp = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: raw.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not add folder');
      }
      mediaFiles = Array.isArray(data.files) ? data.files : [];
      populateMediaSelectors();
      const countInFolder = mediaFiles.filter((f) => f.relPath.startsWith(`ext/${data.folder.id}/`)).length;
      showToast(`Linked "${data.folder.name}" (${countInFolder} media file${countInFolder === 1 ? '' : 's'})`);
    } catch (err) {
      showToast(`Folder error: ${err.message}`);
    }
  }

  function addSelectedVideoToTrack() {
    const rel = el.videoSelect.value;
    const meta = findFileMeta(rel);
    if (!meta) {
      showToast('Select a video file first');
      return;
    }
    pushUndoSnapshot();
    const clip = makeClipFromFile(meta, state.videoTrack.length);
    state.videoTrack.push(clip);
    selectedClipId = clip.id;
    renderAll();
    showToast(`Added ${meta.name} to Video Track`);
  }

  function addSelectedMusicToTrack() {
    const rel = el.musicSelect.value;
    const meta = findFileMeta(rel);
    if (!meta) {
      showToast('Select a music file first');
      return;
    }
    pushUndoSnapshot();
    const clip = makeClipFromFile(meta, state.audioTrack.length);
    state.audioTrack.push(clip);
    selectedClipId = clip.id;
    renderAll();
    showToast(`Added ${meta.name} to Music Track`);
  }

  // Undo / Redo / Reset
  function undo() {
    if (undoStack.length === 0) return;
    redoStack.push(cloneProjectState());
    const prev = undoStack.pop();
    Object.assign(state, prev);
    renderAll();
  }

  function redo() {
    if (redoStack.length === 0) return;
    undoStack.push(cloneProjectState());
    const next = redoStack.pop();
    Object.assign(state, next);
    renderAll();
  }

  function resetProject() {
    if (!confirm('Reset the timeline and "For Later" bin back to default?')) return;
    pausePlayback();
    pushUndoSnapshot();
    localStorage.removeItem(STORAGE_KEY);
    state.videoTrack = [];
    state.audioTrack = [];
    state.laterBin = [];
    state.muteVideoAudio = true;
    state.musicMuted = false;
    state.musicVolume = 0.85;
    playhead = 0;

    const videos = mediaFiles.filter((f) => f.kind === 'video');
    const preferred = videos[0];
    if (preferred) {
      state.videoTrack.push(makeClipFromFile(preferred, 0));
    }
    renderAll();
  }

  // Export Modal
  function openExportModal() {
    if (state.videoTrack.length === 0) {
      showToast('Add at least one video part to the Video Track before exporting');
      return;
    }
    pausePlayback();
    const vDur = getTrackDuration(state.videoTrack);
    const aDur = getTrackDuration(state.audioTrack);
    const audioLine =
      state.audioTrack.length === 0
        ? 'Music Track: None'
        : state.musicMuted
        ? `Music Track: ${state.audioTrack.length} part(s) (MUTED)`
        : `Music Track: ${state.audioTrack.length} part(s), ${formatTime(aDur)} total (Volume ${Math.round(
            state.musicVolume * 100
          )}%)`;

    el.exportSummary.innerHTML =
      `<div><strong>Video Track:</strong> ${state.videoTrack.length} part(s), ${formatTime(vDur)} total</div>` +
      `<div><strong>Original Video Audio:</strong> ${state.muteVideoAudio ? 'Muted (removed)' : 'Included'}</div>` +
      `<div><strong>${audioLine}</strong></div>`;

    el.exportProgressWrap.classList.add('hidden');
    el.exportResult.classList.add('hidden');
    el.exportResult.classList.remove('error');
    el.startExportBtn.disabled = false;
    el.exportModal.classList.remove('hidden');
  }

  function closeExportModal() {
    if (exportPollTimer) {
      clearInterval(exportPollTimer);
      exportPollTimer = null;
    }
    el.exportModal.classList.add('hidden');
  }

  async function startExport() {
    el.startExportBtn.disabled = true;
    el.exportProgressWrap.classList.remove('hidden');
    el.exportProgressFill.style.width = '2%';
    el.exportProgressText.textContent = 'Starting ffmpeg render...';
    el.exportResult.classList.add('hidden');
    el.exportResult.classList.remove('error');

    const payload = {
      videoTrack: state.videoTrack,
      audioTrack: state.audioTrack,
      muteVideoAudio: state.muteVideoAudio,
      musicMuted: state.musicMuted,
      musicVolume: state.musicVolume,
      videoVolume: 1,
      trimMusicToVideo: el.trimMusicCheckbox.checked,
      fadeOutMusic: el.fadeOutCheckbox.checked,
      outputName: el.exportFilenameInput.value.trim() || `edited_${Date.now()}.mp4`,
    };

    try {
      const resp = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to start export');
      }

      const jobId = data.jobId;
      exportPollTimer = setInterval(async () => {
        try {
          const poll = await fetch(`/api/export/${encodeURIComponent(jobId)}`);
          const job = await poll.json();
          el.exportProgressFill.style.width = `${job.progress || 0}%`;
          el.exportProgressText.textContent =
            job.status === 'running'
              ? `${job.stage || 'Rendering...'} (${job.progress || 0}%)`
              : `Status: ${job.status}`;

          if (job.status === 'done') {
            clearInterval(exportPollTimer);
            exportPollTimer = null;
            el.exportProgressFill.style.width = '100%';
            el.exportProgressText.textContent = 'Export complete!';
            el.exportResult.classList.remove('hidden');
            const dlUrl = `/api/media?file=${encodeURIComponent(job.outputRelPath)}`;
            const sizeMb = job.size ? `${(job.size / (1024 * 1024)).toFixed(1)} MB` : '';
            const durInfo = job.videoDuration
              ? `Video: ${formatTime(job.videoDuration)}${job.audioDuration ? ` · Audio: ${formatTime(job.audioDuration)}` : ''}${sizeMb ? ` · ${sizeMb}` : ''}`
              : '';
            el.exportResult.innerHTML =
              `<div>Saved to project folder as <strong>${job.outputRelPath}</strong></div>` +
              (durInfo ? `<div>${durInfo}</div>` : '') +
              `<div><a href="${dlUrl}" download="${job.outputRelPath}">Download ${job.outputRelPath}</a></div>`;
            el.startExportBtn.disabled = false;
            fetchMediaFiles();
          } else if (job.status === 'error') {
            clearInterval(exportPollTimer);
            exportPollTimer = null;
            el.exportResult.classList.remove('hidden');
            el.exportResult.classList.add('error');
            el.exportResult.textContent = `Export failed: ${job.error || 'Unknown error'}`;
            el.startExportBtn.disabled = false;
          }
        } catch (err) {
          clearInterval(exportPollTimer);
          exportPollTimer = null;
          el.exportResult.classList.remove('hidden');
          el.exportResult.classList.add('error');
          el.exportResult.textContent = `Polling error: ${err.message}`;
          el.startExportBtn.disabled = false;
        }
      }, 500);
    } catch (err) {
      el.exportResult.classList.remove('hidden');
      el.exportResult.classList.add('error');
      el.exportResult.textContent = `Export error: ${err.message}`;
      el.startExportBtn.disabled = false;
    }
  }

  // Ruler scrubbing
  function scrubFromClientX(clientX) {
    const rect = el.timelineRuler.getBoundingClientRect();
    const x = clientX - rect.left - 6;
    seekTo(Math.max(0, x / state.pxPerSec));
  }

  function wireEvents() {
    el.addVideoBtn.addEventListener('click', addSelectedVideoToTrack);
    el.addMusicBtn.addEventListener('click', addSelectedMusicToTrack);

    el.uploadVideoBtn.addEventListener('click', () => el.uploadVideoInput.click());
    el.uploadVideoInput.addEventListener('change', (e) => {
      handleFileUpload(e.target.files, { targetZone: 'video' });
      e.target.value = '';
    });

    el.uploadMusicBtn.addEventListener('click', () => el.uploadMusicInput.click());
    el.uploadMusicInput.addEventListener('change', (e) => {
      handleFileUpload(e.target.files, { targetZone: 'audio' });
      e.target.value = '';
    });

    el.addFolderBtn.addEventListener('click', linkExternalFolder);
    el.refreshFilesBtn.addEventListener('click', async () => {
      await fetchMediaFiles();
      showToast(`Refreshed (${mediaFiles.length} media files available)`);
    });

    el.undoBtn.addEventListener('click', undo);
    el.redoBtn.addEventListener('click', redo);
    el.resetBtn.addEventListener('click', resetProject);

    el.playPauseBtn.addEventListener('click', togglePlayPause);
    el.jumpStartBtn.addEventListener('click', () => seekTo(0));
    el.stepBackBigBtn.addEventListener('click', () => seekTo(playhead - 1));
    el.stepBackSmallBtn.addEventListener('click', () => seekTo(playhead - 0.1));
    el.stepFwdSmallBtn.addEventListener('click', () => seekTo(playhead + 0.1));
    el.stepFwdBigBtn.addEventListener('click', () => seekTo(playhead + 1));

    el.cutVideoBtn.addEventListener('click', () => cutTrackAtPlayhead('video'));
    el.cutMusicBtn.addEventListener('click', () => cutTrackAtPlayhead('audio'));
    el.cutBothBtn.addEventListener('click', () => {
      const vOk = cutTrackAtPlayhead('video');
      const aOk = cutTrackAtPlayhead('audio');
      if (!vOk && !aOk) {
        showToast('Move playhead inside a clip to cut');
      }
    });

    const toggleMuteVideo = () => {
      pushUndoSnapshot();
      state.muteVideoAudio = !state.muteVideoAudio;
      renderAll();
    };
    el.muteVideoAudioBtn.addEventListener('click', toggleMuteVideo);
    el.trackMuteVideoBtn.addEventListener('click', toggleMuteVideo);

    el.muteMusicBtn.addEventListener('click', () => {
      pushUndoSnapshot();
      state.musicMuted = !state.musicMuted;
      renderAll();
    });

    el.musicVolumeSlider.addEventListener('input', (e) => {
      state.musicVolume = Number(e.target.value);
      el.audioPlayer.volume = Math.max(0, Math.min(1, state.musicVolume));
      saveState();
    });

    el.zoomSlider.addEventListener('input', (e) => {
      state.pxPerSec = Number(e.target.value);
      saveState();
      renderTimeline();
    });

    // Ruler scrub
    el.timelineRuler.addEventListener('mousedown', (e) => {
      rulerScrubbing = true;
      scrubFromClientX(e.clientX);
    });
    window.addEventListener('mousemove', (e) => {
      if (rulerScrubbing) scrubFromClientX(e.clientX);
    });
    window.addEventListener('mouseup', () => {
      rulerScrubbing = false;
    });

    // For Later filter tabs
    el.laterTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        el.laterTabs.forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        laterFilter = tab.dataset.filter || 'all';
        renderLaterPane();
      });
    });

    // Export modal
    el.openExportBtn.addEventListener('click', openExportModal);
    el.closeExportBtn.addEventListener('click', closeExportModal);
    el.cancelExportBtn.addEventListener('click', closeExportModal);
    el.startExportBtn.addEventListener('click', startExport);

    // Drag & Drop zones
    setupTrackDropZone(el.videoTrackLane, 'video');
    setupTrackDropZone(el.musicTrackLane, 'audio');
    setupLaterDropZone();
    setupGlobalFileDrop();

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key.toLowerCase() === 's' && e.shiftKey) {
        e.preventDefault();
        cutTrackAtPlayhead('video');
        cutTrackAtPlayhead('audio');
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        cutTrackAtPlayhead('video');
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        cutTrackAtPlayhead('audio');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(playhead - (e.shiftKey ? 5 : 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo(playhead + (e.shiftKey ? 5 : 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        seekTo(0);
      } else if ((e.key === 'Backspace' || e.key === 'Delete') && selectedClipId) {
        e.preventDefault();
        if (state.videoTrack.some((c) => c.id === selectedClipId)) {
          deleteClip(selectedClipId, 'video');
        } else if (state.audioTrack.some((c) => c.id === selectedClipId)) {
          deleteClip(selectedClipId, 'audio');
        }
      }
    });

    window.addEventListener('resize', () => renderTimeline());
  }

  async function init() {
    wireEvents();
    await fetchMediaFiles();
    let loaded = loadState();
    if (!loaded) {
      try {
        const res = await fetch('/api/project');
        const data = await res.json();
        if (data?.project) {
          loaded = applyLoadedState(data.project);
        }
      } catch {
        // ignore backup load failure
      }
    }
    if (!loaded) {
      const videos = mediaFiles.filter((f) => f.kind === 'video');
      const preferred = videos[0];
      if (preferred) {
        state.videoTrack.push(makeClipFromFile(preferred, 0));
      }
      state.muteVideoAudio = true;
    }
    renderAll();
  }

  init();
})();
