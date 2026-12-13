// Detection core: one place for the model, the thresholds, the tile grid and
// the box maths, so the app and the test harnesses behave identically.
import { FilesetResolver, FaceDetector } from './vendor/wasm/vision_bundle.js';

export const WASM_DIR = './vendor/wasm';
export const MODEL_URL = './vendor/models/blaze_face_short_range.tflite';
export const MODEL_FULL_URL = './vendor/models/blaze_face_full_range.tflite';

// Anything above this confidence gets blocked. Deliberately low: the rule is
// "if it might be a face, block it", never "wait until we're sure".
export const MIN_CONF = 0.2;

// Tiles see each face much larger, so a weak score there is usually a pattern
// hallucination (a tie, a striped shirt) rather than a small real face.
export let TILE_CONF = 0.8;

// Lets a harness (or a future settings slider) sweep the threshold.
export function setTileConf(v) {
  TILE_CONF = v;
}

// How far past the raw face box the block extends, so chin, ears and hairline
// don't peek out. Fractions of the detected box size.
export const PAD_X = 0.18;
export const PAD_Y = 0.26;

export async function createDetector(modelUrl = MODEL_URL) {
  const fileset = await FilesetResolver.forVisionTasks(WASM_DIR);
  const base = { modelAssetPath: modelUrl };
  try {
    return await FaceDetector.createFromOptions(fileset, {
      baseOptions: { ...base, delegate: 'GPU' },
      runningMode: 'VIDEO',
      minDetectionConfidence: MIN_CONF,
    });
  } catch {
    // Safari and some Android builds refuse the WebGL delegate; CPU works
    // everywhere, just slower.
    return await FaceDetector.createFromOptions(fileset, {
      baseOptions: { ...base, delegate: 'CPU' },
      runningMode: 'VIDEO',
      minDetectionConfidence: MIN_CONF,
    });
  }
}

export function expandRect(box, vw, vh) {
  const px = box.width * PAD_X;
  const py = box.height * PAD_Y;
  const x0 = Math.max(0, box.x - px);
  const y0 = Math.max(0, box.y - py);
  const x1 = Math.min(vw, box.x + box.width + px);
  const y1 = Math.min(vh, box.y + box.height + py);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

// BlazeFace is a short-range detector: a face has to be a decent fraction of
// whatever you feed it. Feeding it the whole frame loses small/distant faces
// (a screen full of thumbnail faces detects as zero), so the frame is also
// scanned in overlapping tiles, where each face is much larger relative to
// the input.
export function grid(n, overlap) {
  const size = 1 / (1 + (n - 1) * (1 - overlap));
  const step = (1 - size) / (n - 1);
  const tiles = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) tiles.push({ x: i * step, y: j * step, w: size, h: size });
  }
  return tiles;
}

export const FULL_TILES = [{ x: 0, y: 0, w: 1, h: 1 }];
// A wall of repeated faces makes BlazeFace hallucinate one huge box covering
// several of them (the anchors fire at a coarse stride). Those blocks are ugly
// and cover bodies, so drop a box that swallows two or more clearly smaller
// boxes. A real big face has nothing smaller detected inside it.
export function pruneClusterFalses(boxes) {
  const within = (small, big) => {
    const cx = small.x + small.w / 2;
    const cy = small.y + small.h / 2;
    return cx > big.x && cx < big.x + big.w && cy > big.y && cy < big.y + big.h;
  };
  return boxes.filter((a) => {
    const aSize = Math.max(a.w, a.h);
    let swallowed = 0;
    for (const b of boxes) {
      if (b === a) continue;
      if (Math.max(b.w, b.h) < aSize * 0.6 && within(b, a)) swallowed++;
    }
    return swallowed < 2;
  });
}

// Overlap matters more than grid density: a face that lands on a tile seam is
// cut in half in both neighbouring tiles and missed, so seams need more overlap
// than the largest face you expect. 0.5 does that.
//
// Density is then the real lever on small faces. BlazeFace sees a 128x128
// input, so one pass over a whole frame throws away almost all detail; a 5x5
// grid gives it ~640px of effective resolution and an 8x8 grid ~1024px. On a
// deliberately softened screenshot of a monitor, 3x3 found 2 of 3 faces at 90%
// frame width and 5x5/8x8 found 3 of 3 down to 50%.
export const PREVIEW_TILES = [...FULL_TILES, ...grid(5, 0.5)];

// The preview may over-block slightly; the saved photo may not under-block, so
// capture holds tiles to a stricter score.
export const PREVIEW_CONF = 0.7;

// Capture escalates in tiers so the UI can report progress: coarse handles big
// close-up faces, mid handles faces of a fifth of the frame, fine handles
// distant or screen-sized faces that a single pass throws away entirely.
export const CAPTURE_TIERS = [
  ['coarse', FULL_TILES],
  ['mid', grid(6, 0.5)],
  ['fine', grid(10, 0.5)],
  ['finest', grid(14, 0.5)],
];
export const CAPTURE_TILES = CAPTURE_TIERS.flatMap(([, tiles]) => tiles);
// Tiles only: the full-frame pass at the low threshold was adding phantom blocks here.
export const VERIFY_TILES = grid(3, 0.5);

let lastTs = 0;
function nextTs() {
  lastTs = Math.max(lastTs + 1, performance.now());
  return lastTs;
}

const scratch = document.createElement('canvas');
const sctx = scratch.getContext('2d');

export function detectTile(detector, source, tile, vw, vh, tileConf = TILE_CONF) {
  const sx = Math.round(tile.x * vw);
  const sy = Math.round(tile.y * vh);
  const sw = Math.round(tile.w * vw);
  const sh = Math.round(tile.h * vh);
  if (sw < 48 || sh < 48) return [];
  scratch.width = sw;
  scratch.height = sh;
  sctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
  // The whole-frame pass is where big false positives come from (a hand or an
  // elbow close to the lens), so it follows the slider too — but capped low: a
  // real close-up face can score as little as 0.50, and anything stricter than
  // that silently dropped it.
  const isFullFrame = tile.w === 1 && tile.h === 1;
  const conf = isFullFrame ? Math.min(0.5, Math.max(MIN_CONF, tileConf * 0.6)) : tileConf;
  const res = detector.detectForVideo(scratch, nextTs());
  const boxes = [];
  for (const d of res.detections || []) {
    const score = d.categories?.[0]?.score ?? 1;
    if (score < conf) continue;
    const b = d.boundingBox;
    boxes.push(expandRect({
      x: sx + b.originX,
      y: sy + b.originY,
      width: b.width,
      height: b.height,
    }, vw, vh));
  }
  return boxes;
}

export function detectInTiles(detector, source, vw, vh, tiles, tileConf = TILE_CONF) {
  const boxes = [];
  for (const t of tiles) boxes.push(...detectTile(detector, source, t, vw, vh, tileConf));
  return pruneClusterFalses(boxes);
}

// Two boxes for the same face (found by different tiles) overlap heavily; this
// collapses them for the on-screen count without touching the blocks drawn.
export function countDistinct(boxes) {
  const kept = [];
  for (const b of boxes) {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const dup = kept.some((o) => {
      const ox = o.x + o.w / 2;
      const oy = o.y + o.h / 2;
      return Math.abs(cx - ox) < Math.max(o.w, b.w) * 0.5 && Math.abs(cy - oy) < Math.max(o.h, b.h) * 0.5;
    });
    if (!dup) kept.push(b);
  }
  return kept.length;
}

// The preview sweeps these in the background, cheapest tier first so blocks
// appear after ~36 tiles instead of after the whole sweep. The 10x10 tier is
// capture-only: it doubled the sweep cost without adding a face the 6x6 and
// 14x14 passes missed.
export const SCAN_TILES = [...grid(6, 0.5), ...grid(14, 0.5)];
