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
const FRAME_GAP_MS = 40;
const MAX_SCAN_WIDTH = 1280;

const zxing = /** @type {{ ZXingWASM: ZXing }} */ (/** @type {unknown} */ (window)).ZXingWASM;
zxing.prepareZXingModule({
  overrides: {
    locateFile: (/** @type {string} */ path, /** @type {string} */ prefix) => (path.endsWith(".wasm") ? `vendor/${path}` : prefix + path),
  },
});

const video = /** @type {HTMLVideoElement} */ ($("video"));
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
/** @type {(code: string) => void} */
let onScan = () => {};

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

async function readFrame() {
  // Decode exactly what the preview shows (object-fit: cover).
  const { videoWidth: vw, videoHeight: vh } = video;
  const boxRatio = video.clientWidth / Math.max(1, video.clientHeight);
  const sw = Math.min(vw, vh * boxRatio);
  const sh = Math.min(vh, vw / boxRatio);
  const scale = Math.min(1, MAX_SCAN_WIDTH / sw);
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const results = await zxing.readBarcodes(image, { formats: FORMATS, maxNumberOfSymbols: 1, tryHarder: true });
  return results.find((r) => r.isValid && r.text)?.text;
}

/** @param {MediaStreamTrack} mine */
async function loop(mine) {
  if (track !== mine) return;
  if (mine.readyState !== "live") {
    release();
    if (!document.hidden && isWanted) void start();
    return;
  }
  try {
    if (!isPaused && !document.hidden && video.videoWidth && video.clientHeight) {
      const text = await readFrame();
      if (!isPaused) handle(text, performance.now());
    }
  } catch (error) {
    stop();
    toast(`Lỗi bộ quét: ${messageOf(error)}`);
    return;
  }
  setTimeout(() => void loop(mine), FRAME_GAP_MS);
}

function release() {
  track?.stop();
  track = null;
  video.srcObject = null;
  $("camera").classList.remove("on");
}

function stop() {
  isWanted = false;
  release();
}

/** @param {string} id @param {(isOn: boolean) => object} constraint */
function bindToggle(id, constraint) {
  const button = $(id);
  button.hidden = false;
  button.setAttribute("aria-pressed", "false");
  button.onclick = async () => {
    const isOn = button.getAttribute("aria-pressed") !== "true";
    try {
      await track?.applyConstraints(/** @type {MediaTrackConstraints} */ ({ advanced: [constraint(isOn)] }));
      button.setAttribute("aria-pressed", String(isOn));
    } catch (error) {
      toast(`Không đổi được: ${messageOf(error)}`);
    }
  };
}

let isStarting = false;
async function start() {
  if (isStarting || track) return;
  isStarting = true;
  isWanted = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    const [mine] = stream.getVideoTracks();
    track = mine;
    video.srcObject = stream;
    await video.play();
    $("camera").classList.add("on");
    const caps = /** @type {{ zoom?: { max: number }, torch?: boolean }} */ (mine.getCapabilities?.() ?? {});
    if ((caps.zoom?.max ?? 0) >= 2) bindToggle("zoom", (isOn) => ({ zoom: isOn ? 2 : 1 }));
    if (caps.torch) bindToggle("torch", (isOn) => ({ torch: isOn }));
    void loop(mine);
  } catch (error) {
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
    // iOS only allows sound that was unlocked by a tap.
    audio ??= new AudioContext();
    void audio.resume();
    void start();
  };
  $("camera-stop").onclick = stop;
  // iOS keeps the old frame shape when the phone turns, leaving black bars; re-attaching the layout fixes it.
  video.addEventListener("resize", () => {
    video.style.display = "none";
    void video.offsetHeight;
    video.style.display = "";
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !isWanted) return;
    void audio?.resume();
    if (track?.readyState === "live") void video.play().catch(() => {});
    else if (!track) void start();
  });
}

/** @param {boolean} value */
export function setPaused(value) {
  isPaused = value;
  // The box just counted is usually still in view; do not read it again straight away.
  lastSeenAt = performance.now();
}
