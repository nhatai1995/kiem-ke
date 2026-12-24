"use strict";

const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d", { willReadFrequently: true });

const FORMATS = ["EAN13", "EAN8", "UPCA", "UPCE", "Code128", "Code39", "ITF", "DataMatrix", "QRCode"];
const REPEAT_GAP_MS = 1500;
const MAX_SCAN_WIDTH = 1280;

let audio = null;
let track = null;
let candidate = "";
let current = "";
let lastSeenAt = 0;
let searchingSince = 0;
const times = [];

ZXingWASM.prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) => (path.endsWith(".wasm") ? `vendor/${path}` : prefix + path),
  },
});

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").className = isError ? "error" : "";
}

function beep() {
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 1500;
  gain.gain.value = 0.25;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.1);
}

function record(result, now) {
  const seconds = (now - searchingSince) / 1000;
  times.push(seconds);
  $("last").textContent = result.text;
  const item = document.createElement("li");
  item.textContent = `${result.text} (${result.format}, ${seconds.toFixed(1)} giây)`;
  $("list").prepend(item);
  const average = times.reduce((a, b) => a + b, 0) / times.length;
  $("summary").textContent = `Đã quét ${times.length} lần, trung bình ${average.toFixed(1)} giây`;
  beep();
  $("view").classList.add("hit");
  setTimeout(() => $("view").classList.remove("hit"), 350);
}

function handle(result, now) {
  if (!result) {
    if (current && now - lastSeenAt > REPEAT_GAP_MS) {
      current = "";
      searchingSince = now;
    }
    return;
  }
  // Two matching reads in a row guard against a misread of a blurred code.
  const isConfirmed = result.text === candidate;
  candidate = result.text;
  if (result.text === current) {
    lastSeenAt = now;
    return;
  }
  if (!isConfirmed) return;
  record(result, now);
  current = result.text;
  lastSeenAt = now;
  searchingSince = now;
}

async function readFrame() {
  const sw = video.videoWidth;
  const sh = video.videoHeight * 0.7;
  const scale = Math.min(1, MAX_SCAN_WIDTH / sw);
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  ctx.drawImage(video, 0, video.videoHeight * 0.15, sw, sh, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const results = await ZXingWASM.readBarcodes(image, { formats: FORMATS, maxNumberOfSymbols: 1, tryHarder: true });
  return results.find((r) => r.isValid && r.text);
}

async function loop() {
  if (!track || track.readyState !== "live") {
    stop("Camera đã dừng. Bấm Bật camera để tiếp tục.");
    return;
  }
  try {
    if (video.videoWidth && !document.hidden) handle(await readFrame(), performance.now());
  } catch (error) {
    stop(`Lỗi bộ quét: ${error.message}`, true);
    return;
  }
  setTimeout(loop, 40);
}

function stop(message, isError = false) {
  if (track) track.stop();
  track = null;
  $("start").hidden = false;
  $("zoom").hidden = true;
  $("torch").hidden = true;
  setStatus(message, isError);
}

function bindToggle(button, constraint) {
  button.hidden = false;
  button.setAttribute("aria-pressed", "false");
  button.onclick = async () => {
    const isOn = button.getAttribute("aria-pressed") !== "true";
    try {
      await track.applyConstraints({ advanced: [constraint(isOn)] });
      button.setAttribute("aria-pressed", String(isOn));
    } catch (error) {
      setStatus(`Không đổi được: ${error.message}`, true);
    }
  };
}

function cameraErrorText(error) {
  if (error.name === "NotAllowedError") return "Camera bị chặn. Vào Cài đặt > Safari > Camera, chọn Cho phép, rồi tải lại trang.";
  return `Không mở được camera: ${error.message}`;
}

$("start").onclick = async () => {
  // iOS only allows sound that was unlocked by a tap.
  audio ??= new AudioContext();
  audio.resume();
  $("start").hidden = true;
  setStatus("Đang mở camera...");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    [track] = stream.getVideoTracks();
    video.srcObject = stream;
    await video.play();
  } catch (error) {
    stop(cameraErrorText(error), true);
    return;
  }
  const caps = track.getCapabilities?.() ?? {};
  if (caps.zoom?.max >= 2) bindToggle($("zoom"), (isOn) => ({ zoom: isOn ? 2 : 1 }));
  if (caps.torch) bindToggle($("torch"), (isOn) => ({ torch: isOn }));
  setStatus("Đưa mã vạch vào khung, cách khoảng 15 đến 20 cm.");
  searchingSince = performance.now();
  loop();
};
