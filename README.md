# Quick Cut Studio

A lightweight, zero-dependency local web-based video and music timeline editor powered by **Node.js** and **FFmpeg**.

## Features

- **Cut & Arrange Video Parts:** Scrub anywhere on the timeline and split video clips into parts, then drag and drop to reorder them.
- **Music Track with Matching Controls:** Add a music track, view its waveform, cut it into parts, drag and drop to rearrange, mute/unmute, and adjust volume.
- **"For Later" Holding Pane:** Right-side bin where you can drag cut video or music parts to save for later (with `All` / `Video` / `Music` filters), rename them, and drag them back onto the timeline at any slot.
- **Mute Original Video Audio:** One-click toggle to mute/remove the original audio inside video clips.
- **Finder Drag-and-Drop & Folder Linking:** Drag video or audio files straight from your file manager onto the timeline or "For Later" pane, import multiple files via picker, or link external folders on disk.
- **Reliable 3-Phase FFmpeg Export:** Normalizes mixed resolutions/frame rates per cut segment (`libx264` + `yuv420p` + `bt709`), mixes 48kHz stereo audio, trims/fades out music, verifies stream durations with `ffprobe`, and outputs a fast-start `.mp4`.
- **Undo / Redo & Auto-Backup:** 50-step Undo/Redo, `localStorage` persistence, and automatic on-disk project backup (`project_backup.json`).

## Prerequisites

- **Node.js** (v18+ recommended)
- **FFmpeg** & **FFprobe** available on `PATH` (or via `FFMPEG_PATH` / `FFPROBE_PATH`)

## Usage

Run the server from any folder containing your media files (or specify `MEDIA_DIR`):

```bash
node server.mjs
```

Then open **http://localhost:3456** in your browser.

### Environment Variables

- `PORT` — HTTP port (default: `3456`)
- `MEDIA_DIR` — Directory to scan for media files and save exported MP4s (default: current working directory)
- `FFMPEG_PATH` / `FFPROBE_PATH` — Optional explicit paths to `ffmpeg` and `ffprobe` binaries

## Keyboard Shortcuts

- `Space` — Play / Pause
- `S` — Cut Video clip at playhead
- `M` — Cut Music clip at playhead
- `Shift + S` — Cut both Video and Music clips at playhead
- `←` / `→` — Step backward / forward 1s (hold `Shift` for 5s)
- `Home` — Jump to start
- `Cmd/Ctrl + Z` — Undo (`Cmd/Ctrl + Shift + Z` for Redo)
- `Delete` / `Backspace` — Remove selected clip
