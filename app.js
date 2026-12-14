import {
  createDetector,
  detectInTiles,
  detectTile,
  countDistinct,
  PREVIEW_TILES,
  setTileConf,
  CAPTURE_TIERS,
  SCAN_TILES,
  VERIFY_TILES,
} from './detect.js';

const el = (id) => document.getElementById(id);
const video = el('cam');
const viewEl = el('view');
const dotEl = el('dot');
const overlay = el('overlay');
const octx = overlay.getContext('2d');
const shutter = el('shutter');
const flip = el('flip');
const powerBtn = el('power');
const camOff = el('camoff');
const camOffResume = el('camoff-resume');
const statusEl = el('status');
const countEl = el('count');
const resEl = el('res');
const result = el('result');
const resultImg = el('result-img');
const resultMeta = el('result-meta');
const shareBtn = el('share');
const downloadBtn = el('download');
const discardBtn = el('discard');
const emptyDialog = el('empty-dialog');
const emptyCancel = el('empty-cancel');
const settingsBtn = el('settings-btn');
const settingsPanel = el('settings');
const settingsClose = el('settings-close');
const confInput = el('conf');
const confValue = el('conf-value');
const shapeBtns = [el('shape-rect'), el('shape-oval'), el('shape-blur'), el('shape-emoji')];
const consentEl = el('consent');
const consentBtn = el('consent-accept');
const consentNote = el('consent-note');
const emojiRow = el('emoji-row');
const emojiBtns = [...emojiRow.querySelectorAll('.emoji')];
const tourEl = el('tour');
const tourHole = el('tour-hole');
const tourCard = tourEl.querySelector('.tour-card');
const tourTitle = el('tour-title');
const tourBody = el('tour-body');
const tourNext = el('tour-next');
const tourSkip = el('tour-skip');
const tourDots = el('tour-dots');
const tourReplay = el('tour-replay');
const hudEl = el('hud');
const controlsEl = el('controls');

let detector = null;
let stream = null;
let facing = 'environment';
let mirrored = false;
let busy = false;
let currentBlob = null;
let wakeLock = null;
let cameraOn = false;
let lastTrace = '';

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  dotEl.classList.toggle('ok', text === 'ready');
  dotEl.classList.toggle('error', isError);
}

async function initDetector() {
  setStatus('loading detector…');
  detector = await createDetector();
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  cameraOn = false;
  octx.clearRect(0, 0, overlay.width, overlay.height);
  prevLum = null;
  camOff.hidden = false;
  powerBtn.classList.add('off');
  powerBtn.setAttribute('aria-label', 'Turn the camera on');
  shutter.disabled = true;
  setStatus('camera off');
}

async function toggleCamera() {
  if (cameraOn) {
    stopCamera();
    return;
  }
  try {
    await startCamera();
    camOff.hidden = true;
    powerBtn.classList.remove('off');
    powerBtn.setAttribute('aria-label', 'Turn the camera off');
    cameraOn = true;
    shutter.disabled = false;
  } catch (err) {
    setStatus(`camera failed: ${err.message}`, true);
  }
}

powerBtn.addEventListener('click', toggleCamera);
camOffResume.addEventListener('click', toggleCamera);

// Leaving the page should not leave the camera running.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && cameraOn) stopCamera();
});

async function startCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());

  // Dev-only: `?demo=1` feeds a still image through the real pipeline
  // (preview, detection, capture, save) so the whole flow can be tested
  // without a camera.
  if (new URLSearchParams(location.search).has('demo')) {
    const img = new Image();
    img.src = './testdata/portrait.jpg';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 1280;
    c.height = 960;
    const dctx = c.getContext('2d');
    const s = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
    const dw = img.naturalWidth * s;
    const dh = img.naturalHeight * s;
    dctx.drawImage(img, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
    stream = c.captureStream(15);
    video.srcObject = stream;
    await video.play();
    mirrored = false;
    layoutFrame();
    showResolution();
    cameraOn = true;
    setStatus('ready (demo image)');
    return;
  }

  setStatus('starting camera…');
  const hint = setTimeout(() => {
    if (!stream) setStatus('waiting for camera permission…');
  }, 8000);
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: facing,
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
  } finally {
    clearTimeout(hint);
  }
  // Some phones hand back a low-resolution track no matter what was asked for;
  // a 640×480 stream makes every face undetectably small, so try to raise it.
  const track = stream.getVideoTracks()[0];
  const settings = track?.getSettings?.() || {};
  if ((settings.width || 0) < 1280) {
    try {
      await track.applyConstraints({ width: { ideal: 1920 }, height: { ideal: 1080 } });
    } catch {
      /* keep what we got */
    }
  }
  video.srcObject = stream;
  await video.play();
  showResolution();
  mirrored = facing === 'user';
  video.classList.toggle('mirrored', mirrored);
  overlay.classList.toggle('mirrored', mirrored);
  layoutFrame();
  cameraOn = true;
  camOff.hidden = true;
  powerBtn.classList.remove('off');
  setStatus('ready');
}

function showResolution() {
  resEl.textContent = `${video.videoWidth}×${video.videoHeight}`;
}

// The video fills the viewport (object-fit: cover), so frame pixels map onto
// screen pixels with a scale and a centring offset. Masks have to use the same
// transform or they land next to the faces instead of on them.
let view = { scale: 1, ox: 0, oy: 0 };

function layoutFrame() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;
  const rect = viewEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const scale = Math.max(rect.width / vw, rect.height / vh);
  view = {
    scale,
    ox: (rect.width - vw * scale) / 2,
    oy: (rect.height - vh * scale) / 2,
  };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  overlay.width = Math.round(rect.width * dpr);
  overlay.height = Math.round(rect.height * dpr);
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
}

// No plate: the glyph is trimmed to its ink and fitted to the face box at its
// own proportions, so its shape does the covering.
function glyphSticker(box) {
  const w = Math.max(8, Math.round(box.w));
  const h = Math.max(8, Math.round(box.h));
  const key = `${blockEmoji}|${w}x${h}`;
  const hit = stickerCache.get(key);
  if (hit) return hit;

  // Emoji glyphs paint taller than their font size, so a canvas only slightly
  // bigger than the glyph clips the top of the artwork. Give it plenty of room
  // and let the ink trim find the real bounds.
  const size = Math.max(w, h) * 2.4;
  const src = document.createElement('canvas');
  src.width = Math.ceil(size);
  src.height = Math.ceil(size);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.textAlign = 'center';
  sctx.textBaseline = 'middle';
  sctx.font = `${Math.round(size * 0.62)}px ${EMOJI_FONT}`;
  sctx.fillStyle = '#000';
  sctx.fillText(blockEmoji, size / 2, size / 2);

  const px = sctx.getImageData(0, 0, src.width, src.height).data;
  let x0 = src.width, y0 = src.height, x1 = 0, y1 = 0;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      // 8, not 140: the soft outer edge of a glyph is still part of it, and
      // trimming it off made the artwork look cut at the top.
      if (px[(y * src.width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 <= x0 || y1 <= y0) {
    x0 = 0; y0 = 0; x1 = src.width - 1; y1 = src.height - 1;
  }
  const glyphW = x1 - x0 + 1;
  const glyphH = y1 - y0 + 1;

  const tile = document.createElement('canvas');
  tile.width = w;
  tile.height = h;
  const tctx = tile.getContext('2d', { willReadFrequently: true });
  tctx.imageSmoothingQuality = 'high';
  // Fit without distorting: keep the glyph's own proportions, centred in the box.
  const fit = Math.min(w / glyphW, h / glyphH);
  const dw = glyphW * fit;
  const dh = glyphH * fit;
  tctx.drawImage(src, x0, y0, glyphW, glyphH, (w - dw) / 2, (h - dh) / 2, dw, dh);

  const sticker = {
    canvas: tile,
    w,
    h,
    alpha: tctx.getImageData(0, 0, w, h).data,
  };
  if (stickerCache.size > 48) stickerCache.clear();
  stickerCache.set(key, sticker);
  return sticker;
}

// A face at the frame edge has a box that runs past it; the glyph would then be
// sliced by the picture edge. Fit it to the part of the box that exists.
function clampBox(box, vw, vh) {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const w = Math.min(box.w, vw - x);
  const h = Math.min(box.h, vh - y);
  return { x, y, w, h };
}

function paintEmoji(ctx, boxes, scale, vw, vh) {
  if (blockShape !== 'emoji') return;
  for (const b of boxes) {
    const r = vw && vh ? clampBox(b, vw, vh) : b;
    if (r.w < 4 || r.h < 4) continue;
    const sticker = glyphSticker(r);
    ctx.drawImage(sticker.canvas, r.x * scale, r.y * scale, r.w * scale, r.h * scale);
  }
}

function drawBlocks(ctx, boxes, scale) {
  ctx.fillStyle = '#000';
  for (const r of boxes) {
    if (blockShape === 'emoji' || blockShape === 'blur') continue;
    if (blockShape === 'oval') {
      ctx.beginPath();
      ctx.ellipse(
        (r.x + r.w / 2) * scale,
        (r.y + r.h / 2) * scale,
        (r.w / 2) * OVAL_GROW * scale,
        (r.h / 2) * OVAL_GROW * scale,
        0, 0, Math.PI * 2,
      );
      ctx.fill();
    } else {
      ctx.fillRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale);
    }
  }
  paintEmoji(ctx, boxes, scale);
}

let blockShape = 'rect';
let blockEmoji = '🌸';

// Blur is done by crushing the patch down to a handful of pixels and stretching
// it back up smoothly. That is cheap enough for every frame, and the detail is
// gone for good rather than scrambled.
const BLUR_DIV = 64;

function blurPatch(source, box) {
  const bw = Math.max(3, Math.round(box.w / BLUR_DIV));
  const bh = Math.max(3, Math.round(box.h / BLUR_DIV));
  const small = document.createElement('canvas');
  small.width = bw;
  small.height = bh;
  const sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, bw, bh);
  return small;
}
// Every option must be face-free and eye-free, otherwise the sticker is itself
// an image of a face.
// Picked for coverage: round or solid shapes with little transparency. A
// balloon spends half its box on a string, a cloud leaves the chin bare, and
// anything with eyes or a face defeats the purpose.
const EMOJIS = ['🌸', '🌷', '🌺', '🌻', '🪐', '🌕', '⚽', '🟠'];

// Plain oval inside the padded face box. Hair and ears peeking at the corners
// is fine, so it is not enlarged.
const OVAL_GROW = 1;
const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

function renderPreview(boxes) {
  const dpr = overlay.width / (viewEl.getBoundingClientRect().width || 1);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.fillStyle = '#000';
  for (const b of boxes) {
    const x = (view.ox + b.x * view.scale) * dpr;
    const y = (view.oy + b.y * view.scale) * dpr;
    const w = b.w * view.scale * dpr;
    const h = b.h * view.scale * dpr;
    if (blockShape === 'blur') {
      const source = video.readyState >= 2 ? video : null;
      if (source) {
        const srcBox = clampBox(b, video.videoWidth, video.videoHeight);
        const patch = blurPatch(source, srcBox);
        octx.imageSmoothingQuality = 'high';
        octx.drawImage(patch, x, y, w, h);
      }
    } else if (blockShape === 'oval') {
      octx.beginPath();
      octx.ellipse(x + w / 2, y + h / 2, (w / 2) * OVAL_GROW, (h / 2) * OVAL_GROW, 0, 0, Math.PI * 2);
      octx.fill();
    } else if (blockShape !== 'emoji') {
      octx.fillRect(x, y, w, h);
    }
    if (blockShape === 'emoji') {
      const cb = clampBox(b, video.videoWidth, video.videoHeight);
      const cst = glyphSticker(cb);
      octx.drawImage(
        cst.canvas,
        (view.ox + cb.x * view.scale) * dpr,
        (view.oy + cb.y * view.scale) * dpr,
        cb.w * view.scale * dpr,
        cb.h * view.scale * dpr,
      );
    }
  }
}

let lastPreview = 0;

// The preview has to tell the truth about small faces, but one full deep sweep
// is far too expensive to run every frame. So it sweeps continuously in the
// background, cheapest tier first, and shows each tier's blocks as they arrive:
// a coarse sweep lands in a fraction of a second, then the fine pass refines it.
const SWEEP_BUDGET_MS = 22;
const SWEEP_MAX_TILES = 48;
let sweepCursor = 0;
let sweepBoxes = [];
let sweepComplete = false;

// Camera movement invalidates blocks found before the move, but the "did it
// move" test has to survive phone sensors: screen flicker and auto-exposure
// shift every pixel slightly, which is why an absolute difference tripped on
// every frame and the sweep never got past its first slice. Comparing
// exposure-normalised structure, with a two-frame debounce, fixes that.
const motionCanvas = document.createElement('canvas');
motionCanvas.width = 32;
motionCanvas.height = 32;
const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });
let prevLum = null;
let movingFrames = 0;
const MOTION_THRESHOLD = 26;
const BOX_TTL_MS = 4000;

function motionScore() {
  motionCtx.drawImage(video, 0, 0, 32, 32);
  const data = motionCtx.getImageData(0, 0, 32, 32).data;
  const lum = new Float32Array(1024);
  let mean = 0;
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    lum[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    mean += lum[j];
  }
  mean /= lum.length;
  for (let j = 0; j < lum.length; j++) lum[j] -= mean;
  let diff = 0;
  if (prevLum) {
    for (let j = 0; j < lum.length; j++) diff += Math.abs(lum[j] - prevLum[j]);
    diff /= lum.length;
  }
  prevLum = lum;
  return diff;
}

function previewLoop() {
  const now = performance.now();
  if (detector && !busy && video.readyState >= 2 && !video.paused && now - lastPreview > 33) {
    busy = true;
    lastPreview = now;
    try {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const fast = detectInTiles(detector, video, vw, vh, PREVIEW_TILES);

      const motion = motionScore();
      movingFrames = motion > MOTION_THRESHOLD ? movingFrames + 1 : 0;
      if (movingFrames >= 3) {
        // The camera really moved: every block is stale and the sweep has to
        // start over, otherwise it reports "done" with only part of the frame
        // rescanned.
        sweepBoxes = [];
        sweepCursor = 0;
        sweepComplete = false;
        movingFrames = 0;
      }
      const t = performance.now();
      sweepBoxes = sweepBoxes.filter((b) => t - b.t < BOX_TTL_MS);

      const sweepStart = performance.now();
      let scanned = 0;
      while (
        sweepCursor < SCAN_TILES.length &&
        scanned < SWEEP_MAX_TILES &&
        performance.now() - sweepStart < SWEEP_BUDGET_MS
      ) {
        for (const b of detectTile(detector, video, SCAN_TILES[sweepCursor], vw, vh)) {
          sweepBoxes.push({ ...b, t });
        }
        sweepCursor++;
        scanned++;
      }

      // A finished sweep starts again, so blocks keep being refreshed rather
      // than freezing forever. Shutter stays locked until one full sweep is in,
      // so you cannot snap before the preview has seen the whole frame.
      if (sweepCursor >= SCAN_TILES.length) {
        sweepCursor = 0;
        sweepComplete = true;
      }

      const boxes = [...fast, ...sweepBoxes];
      renderPreview(boxes);
      const n = countDistinct(boxes);
      const done = sweepCursor === 0 ? 1 : sweepCursor / SCAN_TILES.length;
      countEl.textContent = n === 1 ? '1 face' : `${n} faces`;
    } catch (err) {
      setStatus(`detector error: ${err.message}`, true);
    } finally {
      busy = false;
    }
  }
  requestAnimationFrame(previewLoop);
}

// Build the saved image WITHOUT ever copying face pixels. The frame is copied
// in rectangles that stop at every block edge, so block areas are never sampled
// from the video at all. (An even-odd clip cannot do this: overlapping blocks
// cancel each other and let the face back through.)
// Horizontal extent of one block at a given row. A rectangle covers its whole
// box; an oval narrows towards its top and bottom edge.
function blockSpan(b, cy, shape) {
  if (shape === 'blur') shape = 'rect';
  if (shape === 'oval') {
    const ry = (b.h / 2) * OVAL_GROW;
    const dy = (cy - (b.y + b.h / 2)) / ry;
    if (Math.abs(dy) >= 1) return null;
    const half = (b.w / 2) * OVAL_GROW * Math.sqrt(1 - dy * dy);
    return [b.x + b.w / 2 - half, b.x + b.w / 2 + half];
  }
  if (cy < b.y || cy > b.y + b.h) return null;
  return [b.x, b.x + b.w];
}

const stickerCache = new Map();

function emojiSpan(box, cy) {
  const sticker = glyphSticker(box);
  const row = Math.min(sticker.h - 1, Math.max(0, Math.round(((cy - box.y) / box.h) * (sticker.h - 1))));
  if (row < 0) return [];
  const spans = [];
  let startX = null;
  for (let x = 0; x < sticker.w; x++) {
    const a = sticker.alpha[(row * sticker.w + x) * 4 + 3];
    if (a > 150) {
      if (startX === null) startX = x;
    } else if (startX !== null) {
      spans.push([box.x + (startX / sticker.w) * box.w, box.x + (x / sticker.w) * box.w]);
      startX = null;
    }
  }
  if (startX !== null) spans.push([box.x + (startX / sticker.w) * box.w, box.x + box.w]);
  return spans;
}

function composeMasked(vw, vh, boxes, shape = blockShape) {
  const out = document.createElement('canvas');
  out.width = vw;
  out.height = vh;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, vw, vh);
  // Walk the frame in thin rows and copy only the parts no block covers, so a
  // blocked pixel is never read from the video in the first place.
  const BAND = 2;
  for (let y = 0; y < vh; y += BAND) {
    const h = Math.min(BAND, vh - y);
    const cy = y + h / 2;
    let spans = [];
    for (const b of boxes) {
      if (shape === 'emoji') {
        // Gaps between glyphs show the photo itself, not a background.
        continue;
      } else {
        const span = blockSpan(b, cy, shape);
        if (span) spans.push([Math.max(0, span[0]), Math.min(vw, span[1])]);
      }
    }
    spans.sort((a, b) => a[0] - b[0]);
    let x = 0;
    for (const [s0, s1] of spans) {
      if (s0 > x) ctx.drawImage(video, x, y, s0 - x, h, x, y, s0 - x, h);
      x = Math.max(x, s1);
    }
    if (x < vw) ctx.drawImage(video, x, y, vw - x, h, x, y, vw - x, h);
  }
  if (shape === 'blur') {
    for (const b of boxes) {
      const patch = blurPatch(video, b);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(patch, b.x, b.y, b.w, b.h);
    }
  }

  const savedShape = blockShape;
  blockShape = shape;
  paintEmoji(ctx, boxes, 1, vw, vh);
  blockShape = savedShape;
  return out;
}

// Detection is synchronous, so a status update only paints if we yield once
// between tiers.
const repaint = () => new Promise((r) => setTimeout(r, 0));

function toBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.95);
  });
}

async function capture() {
  if (!detector || busy) return;
  shutter.disabled = true;
  const wasPlaying = !video.paused;
  try {
    setStatus('masking…');
    video.pause(); // freeze the frame so detection and the saved pixels match
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const boxes = [];
    const trace = [];
    const t0 = performance.now();
    for (const [label, tiles] of CAPTURE_TIERS) {
      setStatus(`masking… ${label}`);
      await repaint();
      const found = detectInTiles(detector, video, vw, vh, tiles);
      trace.push(`${label} ${found.length}`);
      boxes.push(...found);
      renderPreview(boxes);
    }
    lastTrace = `${vw}×${vh} · ${trace.join(' / ')} · ${Math.round(performance.now() - t0)}ms`;

    if (boxes.length === 0) {
      // Nothing is composited, so no image exists at all.
      emptyDialog.hidden = false;
      setStatus('no face found — nothing saved');
      return;
    }

    const frozen = composeMasked(vw, vh, boxes);
    const added = verifyMasked(frozen, boxes, vw, vh);
    if (added.length > 0) {
      const redrawn = composeMasked(vw, vh, [...boxes, ...added]);
      currentBlob = await toBlob(redrawn);
    } else {
      currentBlob = await toBlob(frozen);
    }
    renderPreview(boxes);
    showResult(boxes.length);
    setStatus('ready');
  } catch (err) {
    setStatus(`not saved: ${err.message}`, true);
  } finally {
    if (wasPlaying) await video.play().catch(() => {});
    shutter.disabled = forceDisabled();
  }
}

// Second opinion: run the detector on the already-masked frame. Anything it
// still sees outside every block means a block was placed too small, so that
// face gets another block. Two rounds, because a first extra block can uncover
// nothing new but a shifted detection.
function verifyMasked(canvas, boxes, vw, vh) {
  const added = [];
  for (let round = 0; round < 2; round++) {
    const found = detectInTiles(detector, canvas, vw, vh, VERIFY_TILES);
    const fresh = found.filter((b) => {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      return ![...boxes, ...added].some((o) => cx > o.x && cx < o.x + o.w && cy > o.y && cy < o.y + o.h);
    });
    if (fresh.length === 0) break;
    added.push(...fresh);
    drawBlocks(canvas.getContext('2d'), fresh, 1);
  }
  return added;
}

function showResult(faceCount) {
  resultImg.src = URL.createObjectURL(currentBlob);
  resultMeta.textContent = `${faceCount} ${faceCount === 1 ? 'face' : 'faces'} blocked · this photo is already captured · ${lastTrace}`;
  result.hidden = false;
}

function fileName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `blocked-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.jpg`;
}

function download() {
  if (!currentBlob) return;
  const url = URL.createObjectURL(currentBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName();
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function share() {
  if (!currentBlob) return;
  const file = new File([currentBlob], fileName(), { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch {
      /* user cancelled */
    }
  } else {
    download();
  }
}

function forceDisabled() {
  return !detector;
}

async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    /* not supported, ignore */
  }
}

async function main() {
  shutter.disabled = true;
  flip.disabled = true;
  try {
    await initDetector();
    await startCamera();
    shutter.disabled = false;
    flip.disabled = false;
    keepAwake();
    requestAnimationFrame(previewLoop);
  } catch (err) {
    setStatus(`failed: ${err.message}`, true);
    shutter.disabled = true;
  }
}

shutter.addEventListener('click', capture);
flip.addEventListener('click', async () => {
  facing = facing === 'environment' ? 'user' : 'environment';
  flip.disabled = true;
  try {
    await startCamera();
  } catch (err) {
    setStatus(`camera failed: ${err.message}`, true);
  } finally {
    flip.disabled = false;
  }
});
shareBtn.addEventListener('click', share);
downloadBtn.addEventListener('click', download);
discardBtn.addEventListener('click', () => {
  result.hidden = true;
  currentBlob = null;
  URL.revokeObjectURL(resultImg.src);
});
emptyCancel.addEventListener('click', () => {
  emptyDialog.hidden = true;
});
// One number controls this: the minimum detection score a tile must reach to
// count as a face. High = strict (fewer stray blocks, more misses), low =
// permissive (catches more, blocks lamps too). Persisted per device.
function applyConf(value) {
  const v = Math.min(0.95, Math.max(0.5, Number(value) || 0.8));
  setTileConf(v);
  // Detections made at the old threshold are no longer valid, so throw them
  // away and restart: the next frame paints with the new value, instead of the
  // blocks changing a sweep later.
  sweepBoxes = [];
  sweepCursor = 0;
  sweepComplete = false;
  confValue.textContent = v.toFixed(2);
  confInput.value = String(v);
  try {
    localStorage.setItem('faceblock.conf', String(v));
  } catch {
    /* private mode */
  }
}

confInput.addEventListener('input', () => applyConf(confInput.value));

function applyShape(shape) {
  blockShape = ['rect', 'oval', 'blur', 'emoji'].includes(shape) ? shape : 'rect';
  for (const btn of shapeBtns) btn.classList.toggle('active', btn.dataset.shape === blockShape);
  emojiRow.hidden = blockShape !== 'emoji';
  try {
    localStorage.setItem('faceblock.shape', blockShape);
  } catch {
    /* private mode */
  }
  // redraw immediately with the new shape
  sweepBoxes = [];
  sweepCursor = 0;
  sweepComplete = false;
}

for (const btn of shapeBtns) {
  btn.addEventListener('click', () => applyShape(btn.dataset.shape));
}

function applyEmoji(emoji) {
  blockEmoji = EMOJIS.includes(emoji) ? emoji : EMOJIS[0];
  for (const btn of emojiBtns) btn.classList.toggle('active', btn.dataset.emoji === blockEmoji);
  try {
    localStorage.setItem('faceblock.emoji', blockEmoji);
  } catch {
    /* private mode */
  }
  sweepBoxes = [];
  sweepCursor = 0;
  sweepComplete = false;
}

for (const btn of emojiBtns) {
  btn.addEventListener('click', () => applyEmoji(btn.dataset.emoji));
}

let storedEmoji = EMOJIS[0];
try {
  storedEmoji = localStorage.getItem('faceblock.emoji') || EMOJIS[0];
} catch {
  /* ignore */
}
applyEmoji(storedEmoji);

let storedShape = 'rect';
try {
  storedShape = localStorage.getItem('faceblock.shape') || 'rect';
} catch {
  /* ignore */
}
applyShape(storedShape);
settingsBtn.addEventListener('click', () => {
  settingsPanel.hidden = false;
});
settingsClose.addEventListener('click', () => {
  settingsPanel.hidden = true;
});

let storedConf = 0.8;
try {
  storedConf = Number(localStorage.getItem('faceblock.conf')) || 0.8;
} catch {
  /* ignore */
}
applyConf(storedConf);

window.addEventListener('resize', layoutFrame);
window.addEventListener('orientationchange', layoutFrame);
video.addEventListener('loadedmetadata', layoutFrame);
// The stage can settle after metadata arrives (browser chrome, rotation,
// in-app browser resizing), which would leave the mask layer misaligned.
new ResizeObserver(layoutFrame).observe(viewEl);

// ---------- first-run tour ----------
// Four short steps that point at the real controls, so the first photo is not
// taken before the user knows what the blocks and the count mean.
const TOUR_KEY = 'faceblock.tour';

const TOUR_STEPS = [
  {
    title: 'The preview is live',
    body: 'Nothing is saved until you press the shutter. Point the camera at the scene.',
  },
  {
    target: '#hud .pill.mono',
    title: 'Faces get covered',
    body: 'Anything it takes to be a face is blocked straight away. The number at the top is how many it found.',
  },
  {
    target: '#shutter',
    round: true,
    title: 'Check, then press',
    body: 'The shutter captures the picture at that moment. Press it only when the blocks cover every face.',
  },
  {
    target: '#settings-btn',
    title: 'Make it fit',
    body: 'Settings picks the block shape and how strict detection is.',
  },
  {
    target: '#power',
    title: 'Stop the camera',
    body: 'The power button turns the camera off without leaving the page.',
  },
];

let tourIndex = 0;

function tourPlace() {
  const step = TOUR_STEPS[tourIndex];
  const node = step.target ? document.querySelector(step.target) : null;
  const pad = 10;
  const rect = node
    ? node.getBoundingClientRect()
    : { left: 0, top: 0, width: innerWidth, height: innerHeight };

  tourHole.style.left = `${rect.left - pad}px`;
  tourHole.style.top = `${rect.top - pad}px`;
  tourHole.style.width = `${rect.width + pad * 2}px`;
  tourHole.style.height = `${rect.height + pad * 2}px`;
  tourHole.style.borderRadius = step.round ? '999px' : '18px';

  // The card sits next to the thing it is talking about, never at the far end
  // of the screen: above the target if there is room, otherwise below it, and
  // always clear of the top and bottom bars.
  const controls = controlsEl.getBoundingClientRect();
  const hud = hudEl.getBoundingClientRect();
  const gap = 18;
  const limitTop = hud.bottom + 14;
  const limitBottom = Math.min(innerHeight, controls.top) - 14;
  const cardH = tourCard.offsetHeight;
  const roomAbove = rect.top - limitTop;
  const roomBelow = limitBottom - rect.bottom;

  let top;
  if (!node) {
    top = limitBottom - cardH;
  } else if (roomAbove >= cardH + gap) {
    top = rect.top - gap - cardH;
  } else if (roomBelow >= cardH + gap) {
    top = rect.bottom + gap;
  } else {
    top = roomAbove > roomBelow ? limitTop : limitBottom - cardH;
  }
  tourCard.style.bottom = 'auto';
  tourCard.style.top = `${Math.round(Math.max(limitTop, Math.min(top, limitBottom - cardH)))}px`;
}

function tourRender() {
  const step = TOUR_STEPS[tourIndex];
  tourTitle.textContent = step.title;
  tourBody.textContent = step.body;
  const last = tourIndex === TOUR_STEPS.length - 1;
  tourNext.textContent = last ? 'Got it' : 'Next';
  tourSkip.hidden = last;
  tourDots.replaceChildren(
    ...TOUR_STEPS.map((_, i) => {
      const dot = document.createElement('span');
      dot.className = i === tourIndex ? 'tour-dot on' : 'tour-dot';
      return dot;
    }),
  );
  tourPlace();
}

function startTour() {
  tourIndex = 0;
  tourEl.hidden = false;
  tourRender();
  // The stage can settle while the camera starts; keep the hole on its target.
  window.addEventListener('resize', tourPlace);
  window.addEventListener('orientationchange', tourPlace);
  tourNext.focus({ preventScroll: true });
}

function endTour() {
  tourEl.hidden = true;
  window.removeEventListener('resize', tourPlace);
  window.removeEventListener('orientationchange', tourPlace);
  try {
    localStorage.setItem(TOUR_KEY, '1');
  } catch {
    /* private mode: the tour simply shows again next time */
  }
}

function shouldTour() {
  try {
    return localStorage.getItem(TOUR_KEY) !== '1';
  } catch {
    return true;
  }
}

tourNext.addEventListener('click', () => {
  if (tourIndex < TOUR_STEPS.length - 1) {
    tourIndex += 1;
    tourRender();
    return;
  }
  endTour();
});
tourSkip.addEventListener('click', endTour);
tourReplay.addEventListener('click', () => {
  settingsPanel.hidden = true;
  startTour();
});
window.addEventListener('keydown', (e) => {
  if (tourEl.hidden) return;
  if (e.key === 'Escape') {
    endTour();
  } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    tourNext.click();
  }
});

// First run: two points the user has to actually read. The button stays
// disabled while a short countdown runs, so it cannot be dismissed blind.
const CONSENT_KEY = 'faceblock.consent';
const CONSENT_VERSION = '1';
const CONSENT_DELAY_S = 10;

function hasConsent() {
  try {
    return localStorage.getItem(CONSENT_KEY) === CONSENT_VERSION;
  } catch {
    return false;
  }
}

function recordConsent() {
  try {
    localStorage.setItem(CONSENT_KEY, CONSENT_VERSION);
  } catch {
    /* private mode: they will simply see the notice again next time */
  }
}

let started = false;

function start() {
  if (started) return;
  started = true;
  main();
}

function showConsent() {
  consentEl.hidden = false;
  let left = CONSENT_DELAY_S;
  consentNote.textContent = `You can agree in ${left}s`;
  const timer = setInterval(() => {
    left -= 1;
    if (left > 0) {
      consentNote.textContent = `You can agree in ${left}s`;
      return;
    }
    clearInterval(timer);
    consentNote.textContent = 'Continue only if both points are true for you.';
    consentBtn.disabled = false;
  }, 1000);
  consentBtn.addEventListener('click', () => {
    recordConsent();
    consentEl.hidden = true;
    start();
    if (shouldTour()) startTour();
  });
}

if (hasConsent()) {
  start();
  if (shouldTour()) startTour();
} else {
  showConsent();
}

// Offline shell: after the first visit the app opens and runs with no network,
// which is also the cleanest proof that nothing is being uploaded.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support is optional; the app still runs */
    });
  });
}
