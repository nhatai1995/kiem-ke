// Camera barcode scanning. Decoding runs on the phone; no image leaves it.
import { $, messageOf, toast } from "./dom.js";

/** @typedef {{ text: string, isValid: boolean }} ReadResult */
/**
 * @typedef {{
 *   prepareZXingModule(o: object): void,
 *   readBarcodes(i: ImageData, o: object): Promise<ReadResult[]>,
 * }} ZXing
 */

// 1D codes only: medicine boxes also carry QR codes that are web links.
const FORMATS = ["EAN13", "EAN8", "UPCA", "UPCE", "Code128", "Code39"];
const REPEAT_GAP_MS = 1500;
// Reading and drawing less often keeps the phone cooler.
const READ_GAP_MS = 100;
const DRAW_GAP_MS = 30;
const IDLE_MS = 30000;
const MAX_SCAN_WIDTH = 1280;
const STALL_MS = 1500;
// Extra time for a camera that was just opened to send its first picture.
const OPENING_MS = 1500;
const MAX_RESTARTS = 3;

const zxing = /** @type {{ ZXingWASM: ZXing }} */ (/** @type {unknown} */ (window)).ZXingWASM;
zxing.prepareZXingModule({
  overrides: {
    locateFile: (/** @type {string} */ path, /** @type {string} */ prefix) => (path.endsWith(".wasm") ? `vendor/${path}` : prefix + path),
  },
});

const video = /** @type {HTMLVideoElement} */ ($("video"));
// The picture is drawn here because iPhones can show the video element itself letterboxed.
const preview = /** @type {HTMLCanvasElement} */ ($("preview"));
const previewCtx = /** @type {CanvasRenderingContext2D} */ (preview.getContext("2d"));
const canvas = document.createElement("canvas");
const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d", { willReadFrequently: true }));

/** @type {AudioContext | null} */
let audio = null;
/** @type {MediaStreamTrack | null} */
let track = null;
let isWanted = false;
let isPaused = false;
let candidate = "";
let current = "";
let lastSeenAt = 0;
let lastFrameAt = 0;
let lastUsedAt = 0;
/** Whether this browser has ever reported a frame; without that, silence proves nothing. */
let hasFrameReports = false;
let restarts = 0;
/** Zoom and light choices, kept when the camera restarts. */
const isOnById = new Map();
/** @type {(code: string) => void} */
let onScan = () => {};

export function unlockAudio() {
  // iOS only allows sound that was unlocked by a tap.
  audio ??= new AudioContext();
  void audio.resume();
}

function beep() {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 1500;
  gain.gain.value = 0.25;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.1);
}

/** @param {string | undefined} text @param {number} now */
function handle(text, now) {
  if (!text) {
    if (current && now - lastSeenAt > REPEAT_GAP_MS) current = "";
    return;
  }
  // Two matching reads in a row guard against a misread of a blurred code.
  const isConfirmed = text === candidate;
  candidate = text;
  if (text === current) {
    lastSeenAt = now;
    return;
  }
  if (!isConfirmed) return;
  current = text;
  lastSeenAt = now;
  beep();
  onScan(text);
}

/** Draws the middle of the camera picture so that it fills the box. @param {HTMLVideoElement} source @param {HTMLCanvasElement} box @param {CanvasRenderingContext2D} target @param {number} maxWidth */
function drawFrame(source, box, target, maxWidth) {
  const { videoWidth: vw, videoHeight: vh } = source;
  const boxRatio = box.clientWidth / Math.max(1, box.clientHeight);
  const sw = Math.min(vw, vh * boxRatio);
  const sh = Math.min(vh, vw / boxRatio);
  const width = Math.round(Math.min(sw, maxWidth));
  const height = Math.round(width / boxRatio);
  if (target.canvas.width !== width) target.canvas.width = width;
  if (target.canvas.height !== height) target.canvas.height = height;
  target.drawImage(source, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, width, height);
}

const isOnScreen = () => !isPaused && !document.hidden && preview.clientHeight > 0;
const canDraw = () => isOnScreen() && video.videoWidth > 0;

/** @param {MediaStreamTrack} mine @param {number} drawnAt */
function showFrames(mine, drawnAt) {
  requestAnimationFrame((now) => {
    if (track !== mine) return;
    const isDue = now - drawnAt >= DRAW_GAP_MS && canDraw();
    if (isDue) drawFrame(video, preview, previewCtx, preview.clientWidth * Math.min(2, devicePixelRatio));
    showFrames(mine, isDue ? now : drawnAt);
  });
}

/** Notes when each new camera picture arrives, to notice a frozen camera. @param {MediaStreamTrack} mine */
function watchFrames(mine) {
  video.requestVideoFrameCallback?.(() => {
    if (track !== mine) return;
    hasFrameReports = true;
    lastFrameAt = performance.now();
    watchFrames(mine);
  });
}

function isStalled() {
  if (!isOnScreen()) {
    lastFrameAt = performance.now();
    return false;
  }
  return hasFrameReports && restarts < MAX_RESTARTS && performance.now() - lastFrameAt > STALL_MS;
}

function restart() {
  restarts++;
  release();
  void start();
  if (restarts === MAX_RESTARTS) toast("Nếu camera vẫn đứng, bấm Tắt camera rồi quét lại.");
}

/** @param {HTMLVideoElement} source @param {HTMLCanvasElement} box */
async function readFrameFrom(source, box) {
  drawFrame(source, box, ctx, MAX_SCAN_WIDTH);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const results = await zxing.readBarcodes(image, { formats: FORMATS, maxNumberOfSymbols: 1, tryHarder: true });
  return results.find((r) => r.isValid && r.text)?.text;
}

const readFrame = () => readFrameFrom(video, preview);

/** @param {MediaStreamTrack} mine */
async function loop(mine) {
  if (track !== mine) return;
  if (mine.readyState !== "live") {
    release();
    if (!document.hidden && isWanted) void start();
    return;
  }
  if (performance.now() - lastUsedAt > IDLE_MS) {
    stop();
    toast("Đã tắt camera cho đỡ nóng máy. Bấm Quét mã vạch để mở lại.");
    return;
  }
  if (isStalled()) {
    restart();
    return;
  }
  try {
    if (canDraw()) {
      const text = await readFrame();
      if (track === mine) handle(text, performance.now());
    } else {
      // No picture yet, so the box just counted may still be in view.
      lastSeenAt = performance.now();
    }
  } catch (error) {
    stop();
    toast(`Lỗi bộ quét: ${messageOf(error)}`);
    return;
  }
  setTimeout(() => void loop(mine), READ_GAP_MS);
}

function release() {
  track?.stop();
  track = null;
  video.srcObject = null;
  // Clears the last picture so that it is not mistaken for a frozen camera.
  preview.width = 0;
}

function stop() {
  isWanted = false;
  restarts = 0;
  isOnById.clear();
  $("camera").classList.remove("on");
  release();
}

/** @param {string} id @param {(isOn: boolean) => object} constraint */
function bindToggle(id, constraint) {
  const button = $(id);
  button.hidden = false;
  button.setAttribute("aria-pressed", "false");
  const set = async (/** @type {boolean} */ isOn) => {
    try {
      await track?.applyConstraints(/** @type {MediaTrackConstraints} */ ({ advanced: [constraint(isOn)] }));
      button.setAttribute("aria-pressed", String(isOn));
      isOnById.set(id, isOn);
    } catch (error) {
      toast(`Không đổi được: ${messageOf(error)}`);
    }
  };
  button.onclick = () => {
    lastUsedAt = performance.now();
    void set(button.getAttribute("aria-pressed") !== "true");
  };
  if (isOnById.get(id)) void set(true);
}

let isStarting = false;
async function start() {
  isWanted = true;
  // Shown from the start so that "Tắt camera" works even if opening hangs.
  $("camera").classList.add("on");
  if (isStarting || track || isPaused) return;
  isStarting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    const [mine] = stream.getVideoTracks();
    if (!isWanted || isPaused) {
      mine.stop();
      return;
    }
    track = mine;
    video.srcObject = stream;
    // Not awaited: on a frozen camera it may never settle.
    video.play().catch((error) => {
      if (track === mine && error.name !== "AbortError") toast(`Camera chưa chạy: ${messageOf(error)}`);
    });
    const caps = /** @type {{ zoom?: { max: number }, torch?: boolean }} */ (mine.getCapabilities?.() ?? {});
    if ((caps.zoom?.max ?? 0) >= 2) bindToggle("zoom", (isOn) => ({ zoom: isOn ? 2 : 1 }));
    if (caps.torch) bindToggle("torch", (isOn) => ({ torch: isOn }));
    lastUsedAt = performance.now();
    lastFrameAt = lastUsedAt + OPENING_MS;
    watchFrames(mine);
    showFrames(mine, 0);
    void loop(mine);
  } catch (error) {
    if (!isWanted) return;
    stop();
    const isBlocked = error instanceof DOMException && error.name === "NotAllowedError";
    alert(isBlocked ? "Camera đang bị chặn. Mở lại app và chọn Cho phép khi được hỏi." : `Không mở được camera: ${messageOf(error)}`);
  } finally {
    isStarting = false;
  }
}

/** @param {(code: string) => void} callback */
export function setupScanner(callback) {
  onScan = callback;
  $("camera-start").onclick = () => {
    unlockAudio();
    void start();
  };
  $("camera-stop").onclick = stop;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !isWanted) return;
    lastFrameAt = performance.now();
    lastUsedAt = lastFrameAt;
    void audio?.resume();
    if (track?.readyState === "live") void video.play().catch(() => {});
    else if (!track) void start();
  });
}

/**
 * Opens the camera to read a single barcode, then stops automatically. Returns a stop function.
 * @param {{ video: HTMLVideoElement, preview: HTMLCanvasElement, onCode: (code: string) => void, onError: (error: unknown) => void }} options
 */
export function startOneShotScan({ video: scanVideo, preview: scanPreview, onCode, onError }) {
  const scanPreviewCtx = /** @type {CanvasRenderingContext2D} */ (scanPreview.getContext("2d"));
  /** @type {MediaStreamTrack | null} */
  let scanTrack = null;
  let isActive = true;
  let seen = "";

  const stopScan = () => {
    if (!isActive) return;
    isActive = false;
    scanTrack?.stop();
    scanTrack = null;
    scanVideo.srcObject = null;
    scanPreview.width = 0;
  };

  /** @param {MediaStreamTrack} mine @param {number} drawnAt */
  const drawLoop = (mine, drawnAt) => {
    requestAnimationFrame((now) => {
      if (!isActive || scanTrack !== mine) return;
      const isDue = now - drawnAt >= DRAW_GAP_MS && !document.hidden && scanPreview.clientHeight > 0 && scanVideo.videoWidth > 0;
      if (isDue) drawFrame(scanVideo, scanPreview, scanPreviewCtx, scanPreview.clientWidth * Math.min(2, devicePixelRatio));
      drawLoop(mine, isDue ? now : drawnAt);
    });
  };

  /** @param {MediaStreamTrack} mine */
  const readLoop = async (mine) => {
    if (!isActive || scanTrack !== mine) return;
    if (mine.readyState !== "live") {
      stopScan();
      return;
    }
    try {
      if (!document.hidden && scanPreview.clientHeight > 0 && scanVideo.videoWidth > 0) {
        const text = await readFrameFrom(scanVideo, scanPreview);
        if (!isActive || scanTrack !== mine) return;
        if (text) {
          if (text === seen) {
            beep();
            stopScan();
            onCode(text);
            return;
          }
          seen = text;
        }
      }
    } catch (error) {
      stopScan();
      onError(error);
      return;
    }
    setTimeout(() => void readLoop(mine), READ_GAP_MS);
  };

  navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
  }).then((stream) => {
    const [mine] = stream.getVideoTracks();
    if (!isActive) {
      mine.stop();
      return;
    }
    scanTrack = mine;
    scanVideo.srcObject = stream;
    scanVideo.play().catch((error) => {
      if (isActive && scanTrack === mine && error.name !== "AbortError") toast(`Camera chưa chạy: ${messageOf(error)}`);
    });
    drawLoop(mine, 0);
    void readLoop(mine);
  }).catch((error) => {
    if (!isActive) return;
    stopScan();
    onError(error);
  });

  return stopScan;
}

/** Turns the camera off while something covers it, and back on afterwards. @param {boolean} value */
export function setPaused(value) {
  isPaused = value;
  // The box just counted is usually still in view; do not read it again straight away.
  lastSeenAt = performance.now();
  restarts = 0;
  if (value) {
    release();
  } else if (isWanted) {
    void audio?.resume();
    void start();
  }
}
