# faceblock

A camera page that black-blocks faces **live in the preview**, and saves only the blocked frame.
Nothing is uploaded: no backend, no analytics, no external requests (the CSP in `index.html`
pins `connect-src` to `'self'`, so the browser refuses any outbound call).

## Why it works this way

- **Live preview blocks** are head-confidence detections, drawn every animation frame.
- **On shutter** the video is frozen (`video.pause()`), so the frame used for detection is
  byte-identical to the frame that gets saved — no drift between what you saw and what you keep.
- Detection scans the frame in **overlapping tiles**. BlazeFace's input is 128×128, so a single pass over a
  1080p frame throws almost all detail away; a 5×5 grid is ~640px of effective resolution, an 8×8 grid ~1024px.
- **Overlap beats density.** A face landing on a tile seam is cut in half in both neighbouring tiles, so at
  0.25 overlap a 4×4 grid scored *worse* than 3×3 (2/3 vs 3/3). All grids now use 0.5 overlap.
- Measured on a real YouTube shelf (3 faces) placed in a 1080×1920 frame and deliberately softened to mimic a
  phone pointed at a monitor: one pass 0/3 at every distance; 3×3 2/3; 5×5 3/3 with the screen at 90% and 70%
  of frame width; **8×8 3/3 even with the screen at 50%**.
- So capture escalates: `coarse` (full frame) → `mid` (6×6) → `fine` (10×10) → `finest` (14×14). Unioned, the
  stack covers all 3 faces down to a screen filling half the frame width, in ~0.8–1.0s of masking on a laptop
  (a phone measured 4.6ms per pass, so ~1.5s there). Preview stays at 5×5 for a live count, with a slightly
  looser threshold, since only the saved photo has to be strict.
- The result sheet prints the resolution, what each tier found, and the time
  (`1080×1920 · coarse 0 / mid 3 / fine 12 / finest 4 · 986ms`), so a bad result says why.
- Tiles use a stricter score threshold (`0.8`) than the full-frame pass (`0.2`): at tile scale a weak score is
  a tie or a wristwatch, not a face. At 0.4 the extra blocks were false; at 0.8 a single-face close-up yields
  exactly one block.
- After masking, capture runs the detector **again on the already-blocked frame**; anything it still sees
  outside a block means a block was placed too small, so that face gets a second block.
- Overlapping detections are filled as-is. Merging them into a union let one oversized false detection swallow
  its neighbours into a block spanning several faces, so unions were dropped.
- The saved sheet states the face count and asks you to confirm it matches what you see. The app's
  detector is not exhaustive; the human check is the last line of defence, not decoration.
- **No face-bearing still is ever created.** The saved image is composited through an even-odd clip that
  excludes every block, so face pixels are never copied into a canvas, never encoded, never in memory as a
  still. Zero faces detected means no image is composited at all and nothing is saved — there is no
  "save anyway". The live preview is a camera view, not an image the app makes.
- **Zero faces → no silent save.** It asks first, defaulting to cancel.
- Detection threshold is deliberately low (`0.2`): if it might be a face, it gets blocked.

## UI

The camera fills the viewport (`object-fit: cover`), and masks are drawn through the same scale/crop
transform, so a block always sits on its face at any screen shape. Top pills show scan state and
resolution/face count; the shutter ring fills while the deep sweep runs and the button stays locked
until it completes. Results open in a bottom sheet with Save / Download / Retake, and all chrome
respects the iPhone safe areas.

## Run it

```sh
python3 serve.py            # http://localhost:8788
```

Camera needs a secure origin:

- **Mac/browser:** `http://localhost` counts as secure — works.
- **iPhone/Android on your LAN:** plain `http://192.168.x.x` is *not* secure, camera is blocked.
  Use the tunnel:

```sh
opentunnel route add 8788   # prints https://<random>.opentunnel.xyz -> 127.0.0.1:8788
```

Open that URL on the phone. The random subdomain means it isn't discoverable, and the URL only
works while `serve.py` is running.

## Test without a camera

Two harnesses, both served by the same script:

- `http://localhost:8788/?demo=1` — feeds a still portrait through the **real** pipeline
  (preview loop, freeze, double-pass detection, masking, result UI). Use it to check block
  placement and the save/share flow on any device.
- `http://localhost:8788/test.html` — detector smoke test: load time, per-frame cost, box
  coordinates, and a rendered masked image.

## Saving on iPhone

Tap **Share / save to Photos** → the share sheet → *Save Image*. Safari cannot write to
Photos directly. On Android the same button opens the share sheet, and **Download** drops the
JPEG in Downloads.

## Files

```
index.html   UI shell
manifest.webmanifest, sw.js, icons/   installable-app bits
app.js       camera, capture, save
detect.js    model load, tile grid, thresholds, box maths
styles.css   layout
serve.py     static dev server (correct MIME for .wasm)
vendor/      MediaPipe vision bundle + BlazeFace short-range model (local, ~19 MB)
test.html    close-up regression test
tiles.html   small-face stress test (12-thumbnail grid)
testdata/    portraits used by demo mode and the harnesses
```

## Installing it as an app

It is a PWA: `manifest.webmanifest` plus a service worker (`sw.js`) that caches the shell, the
runtime and the model on first load. After one visit it opens from the home screen and runs with no
network at all — which doubles as the only real proof nothing is uploaded.

- **iPhone:** open the HTTPS URL in Safari → Share → *Add to Home Screen*.
- **Android:** open it in Chrome → menu → *Install app*.

The service worker only handles same-origin GETs under its own scope, and the dev harnesses are
deliberately not precached, so they are never served from a stale cache.

## Publishing on GitHub Pages

The app is entirely static: no backend, no build step, no external requests. Everything it needs
lives in this folder, and all paths are relative, so it works from `https://user.github.io/repo/`.

1. Free accounts need the repository to be **public** (private Pages needs a paid plan). Publishing
   means handing the people who take the photos a code-readable proof, which is a feature here.
2. Keep the `.nojekyll` file — it stops GitHub from processing the folder.
3. Files are `.js`, not `.mjs`, on purpose: Pages does not reliably serve `.mjs` as JavaScript.
4. `serve.py`, `test.html`, `tiles.html`, `screen.html`, `scores.html`, `light.html` and `testdata/`
   are development only and can be left out of the published copy. `vendor/` and `index.html`,
   `app.js`, `detect.js`, `styles.css` are what must be uploaded. Total payload is about 20 MB
   (`vendor/wasm` holds both the SIMD and the non-SIMD build of the runtime).

## Known limits

- Browser capture is the video stream (~1080p), not a full sensor still: no HDR, worse in low light.
- **Still not a guarantee.** Tiling closes the small-face gap a lot, but a face of a few dozen pixels that
  is also blurred, motion-smeared or half behind something will be missed by any detector of this class.
  The face count on the save sheet is the last check: if it says 2 and you can see five, retake.
- Capture is roughly 0.8–1.0s of masking on a laptop, ~1.5s on a phone. Preview is one 5×5 pass, so it
  updates around 10fps and can under-count small distant faces that the capture tiers then find.
- Expect the odd extra block on striped shirts, ties and busy patterns. Over-blocking is the safe
  direction.
- Profile/back-of-head shots are not faces and are not blocked. That's the point of the count display.
- GPU delegate falls back to CPU automatically; on older Android phones the preview drops frames.
