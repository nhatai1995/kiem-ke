// Drives the real app in Chrome with a fake camera that shows generated barcodes, using made-up products.
// Usage: node tests/e2e/run.js [url]
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright-core";
import { prepareZXingModule, writeBarcode } from "zxing-wasm/full";
import { readSheet } from "../../web/js/xlsx.js";
import { sampleFile, sampleRows } from "../sample.js";

const root = join(import.meta.dirname, "../..");
const temp = mkdtempSync(join(tmpdir(), "kiem-ke-"));
const [W, H] = [1280, 960];

async function frame(text) {
  const luma = Buffer.alloc(W * H, 200);
  if (text) {
    const { symbol } = await writeBarcode(text, { format: "EAN13" });
    const s = Math.floor(600 / symbol.width);
    const left = Math.floor((W - symbol.width * s) / 2);
    const middle = Math.floor(symbol.height / 2) * symbol.width;
    for (let y = 380; y < 580; y++)
      for (let x = 0; x < symbol.width * s; x++) luma[y * W + left + x] = symbol.data[middle + Math.floor(x / s)] ? 235 : 16;
  }
  return Buffer.concat([Buffer.from("FRAME\n"), luma, Buffer.alloc((W * H) / 2, 128)]);
}

async function makeCamera() {
  prepareZXingModule({ overrides: { wasmBinary: readFileSync(join(root, "node_modules/zxing-wasm/dist/full/zxing_full.wasm")).buffer } });
  const parts = [Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)];
  // A known barcode, a gap, an unknown barcode, a gap.
  for (const text of ["2000000000015", null, "2000000000022", null]) {
    const image = await frame(text);
    for (let i = 0; i < 20; i++) parts.push(image);
  }
  const path = join(temp, "camera.y4m");
  writeFileSync(path, Buffer.concat(parts));
  return path;
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = createServer((req, res) => {
  const path = normalize(new URL(req.url, "http://x").pathname);
  try {
    const body = readFileSync(join(root, "web", path.endsWith("\\") || path.endsWith("/") ? "index.html" : path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "text/html" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const url = process.argv[2] ?? `http://localhost:${server.address().port}/`;

const camera = await makeCamera();
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${camera}`],
});
const problems = [];
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  // Downloads by default; with fakeShare on, acts like an iPhone whose first attempt came too long after the tap.
  await page.addInitScript(() => {
    window.tracks = [];
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (o) => {
      const stream = await open(o);
      window.tracks.push(stream.getVideoTracks()[0]);
      return stream;
    };
    navigator.canShare = () => Boolean(window.fakeShare);
    navigator.share = async ({ files }) => {
      window.shares = (window.shares ?? 0) + 1;
      if (window.shares === 1) throw new DOMException("late", "NotAllowedError");
      window.shared = await files[0].text();
    };
  });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(`${m.text()} ${m.location().url}`));
  page.on("request", (r) => /^https?:/.test(r.url()) && !r.url().startsWith(new URL(url).origin) && problems.push(`external ${r.url()}`));
  page.on("dialog", (d) => d.accept());
  const shot = (name) => page.screenshot({ path: join(temp, `${name}.png`) });
  const dialog = page.locator("#count-dialog");
  const save = () => dialog.locator(".sheet-foot button").click();
  const download = async (id) => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(id)]);
    return readFileSync(await file.path());
  };

  await page.goto(url);
  // The file input only works once the app has loaded its saved data.
  await page.waitForSelector("#welcome:not([hidden])");
  await page.setInputFiles("#welcome-file", { name: "san-pham.xlsx", mimeType: "", buffer: Buffer.from(sampleFile()) });
  await page.waitForSelector("#counting:not([hidden])");

  // Scan a known product, enter mixed units in the default quantity-only mode.
  await page.click("#camera-start");
  await dialog.getByRole("heading", { name: "Thuốc Ho Mẫu" }).waitFor({ timeout: 15000 });
  // The camera is off while the form is open, so the phone stays cooler.
  assert.deepEqual(await page.evaluate(() => [window.tracks.length, window.tracks[0].readyState]), [1, "ended"]);
  // The camera opened next never sends a picture, like a frozen iPhone camera, so the app has to try again.
  await page.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.opened = 0;
    navigator.mediaDevices.getUserMedia = async (o) => (++window.opened === 1 ? document.createElement("canvas").captureStream(0) : open(o));
  });
  await dialog.getByLabel("Số lượng, Hộp").fill("3");
  await dialog.getByLabel("Số lượng, Viên").fill("5");
  assert.match(await dialog.locator(".total").textContent(), /149 Viên.*lệch -43/);
  await shot("form");
  await save();

  // The saved count is on screen, and the picture fills the whole camera box.
  await page.getByText("Đã đếm 1/4").waitFor();
  await page.waitForFunction(() => {
    const { width, height } = document.getElementById("preview");
    return width > 0 && height > 0;
  });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.opened), 2);
  await shot("camera");
  const preview = await page.evaluate(() => {
    const canvas = document.getElementById("preview");
    const view = document.getElementById("view");
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const isFilled = [0, canvas.width - 1].every((x) => pixels[(Math.floor(canvas.height / 2) * canvas.width + x) * 4] > 100);
    return { isFilled, isFullSize: canvas.clientWidth === view.clientWidth && canvas.clientHeight === view.clientHeight };
  });
  assert.deepEqual(preview, { isFilled: true, isFullSize: true });

  // The unknown barcode asks for a product and is remembered; switch this product to lot mode.
  await page.locator("#assign-dialog[open]").waitFor({ timeout: 15000 });
  await page.fill("#assign-search", "siro");
  await page.locator("#assign-results button").click();
  await dialog.getByRole("heading", { name: "Siro Mẫu" }).waitFor();
  await dialog.getByRole("button", { name: "Theo lô" }).click();
  await dialog.getByLabel("Lô B, Chai").fill("4");
  await save();
  assert.match(await dialog.locator(".error").textContent(), /Chưa nhập lô C/);
  await dialog.getByLabel("Lô C, Chai").fill("1");
  await dialog.locator("summary").click();
  await dialog.getByLabel("Số lô").fill("moi1");
  await dialog.getByLabel("Hạn sử dụng").fill("1230");
  await save();
  assert.match(await dialog.locator(".error").textContent(), /Lô mới chưa được thêm/);
  await dialog.getByRole("button", { name: "Thêm lô này" }).click();
  await dialog.getByLabel("Lô moi1, Chai").fill("2");
  await shot("lots");
  await save();
  await dialog.waitFor({ state: "hidden" });

  // Counting from the summary tab must not reopen the camera behind it.
  await page.click("#nav-summary");
  const opened = await page.evaluate(() => window.opened);
  await page.getByRole("button", { name: /^Đã đếm/ }).click();
  await page.locator("#tab-summary .item").first().click();
  await dialog.getByRole("button", { name: "Đóng" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.opened), opened);
  await page.getByRole("button", { name: /^Chưa đếm/ }).click();
  await page.click("#nav-count");
  await page.click("#camera-stop");

  // Stopping while the camera is still opening must not leave it running.
  await page.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async (o) => {
      const stream = await open(o);
      await new Promise((resolve) => (window.finishOpening = resolve));
      window.lateTrack = stream.getVideoTracks()[0];
      return stream;
    };
  });
  await page.click("#camera-start");
  await page.waitForFunction(() => window.finishOpening);
  await page.click("#camera-stop");
  await page.evaluate(() => window.finishOpening());
  await page.waitForFunction(() => window.lateTrack?.readyState === "ended", null, { timeout: 5000 });
  assert.equal(await page.locator("#camera-start").isVisible(), true);

  // A camera left alone turns itself off.
  await page.evaluate(() => (navigator.mediaDevices.getUserMedia = async () => document.createElement("canvas").captureStream(0)));
  await page.click("#camera-start");
  await page.waitForFunction(() => document.getElementById("video").srcObject);
  await page.evaluate(() => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + 31000;
  });
  await page.getByText("Đã tắt camera cho đỡ nóng máy").waitFor({ timeout: 5000 });
  assert.equal(await page.locator("#camera-start").isVisible(), true);

  // Filter out zero-stock products.
  await page.fill("#search", "gac mau");
  await page.locator("#results button", { hasText: "Gạc Mẫu" }).waitFor();
  await page.check("#hide-zero-stock");
  await page.getByText("Không tìm thấy sản phẩm").waitFor();
  await page.click("#search-clear");

  // Search without accents, scan to assign a barcode right from the count form, then count a second time and add.
  const { symbol: sp3Symbol } = await writeBarcode("2000000000039", { format: "EAN13" });
  const sp3Row = Array.from(sp3Symbol.data.slice(Math.floor(sp3Symbol.height / 2) * sp3Symbol.width, (Math.floor(sp3Symbol.height / 2) + 1) * sp3Symbol.width));
  await page.evaluate(({ row }) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement("canvas");
      c.width = 1280;
      c.height = 960;
      const g = c.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      const s = Math.floor(600 / row.length);
      const left = Math.floor((c.width - row.length * s) / 2);
      g.fillStyle = "#000";
      row.forEach((v, i) => { if (!v) g.fillRect(left + i * s, 380, s, 200); });
      return c.captureStream(10);
    };
  }, { row: sp3Row });
  for (const [qty, before] of [["4", false], ["2", true]]) {
    await page.fill("#search", "bang dinh do");
    await page.locator("#results button").first().click();
    if (before) await dialog.getByRole("button", { name: /Cộng thêm/ }).click();
    await dialog.getByLabel("Số lượng, Cuộn").fill(qty);
    if (!before) {
      await dialog.getByText("Chưa có mã vạch").waitFor();
      await dialog.getByRole("button", { name: "Quét mã vạch" }).click();
      await page.locator("#barcode-dialog").waitFor({ state: "hidden", timeout: 10000 });
      await dialog.getByText("Mã vạch đã thêm: 2000000000039").waitFor();
      assert.equal(await dialog.getByLabel("Số lượng, Cuộn").inputValue(), "4");
    }
    await save();
    await dialog.waitFor({ state: "hidden" });
  }
  await shot("count");
  await page.click("#nav-summary");
  await page.getByRole("button", { name: "Hết hàng" }).click();
  await page.getByRole("button", { name: "Chưa đếm (0)" }).waitFor();
  await page.getByRole("button", { name: /^Lệch/ }).click();
  await shot("summary");

  // Toggle session-wide mode in File tab, then verify everything survives closing and going offline.
  await page.click("#nav-files");
  await page.locator('#tab-files [data-count-mode="lot"]').click();
  await page.waitForFunction(() => new Promise((resolve) => {
    const req = indexedDB.open("kiem-ke", 1);
    req.onsuccess = () => {
      const get = req.result.transaction("meta").objectStore("meta").get("countMode");
      get.onsuccess = () => { req.result.close(); resolve(get.result === "lot"); };
    };
  }));
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  assert.equal(await page.isChecked("#hide-zero-stock"), true);
  await page.click("#nav-files");
  assert.equal(await page.locator('#tab-files [data-count-mode="lot"]').getAttribute("aria-pressed"), "true");
  await shot("files");
  const rows = readSheet(await download("#export-button"));
  assert.equal(rows[0].at(-2), "Chênh lệch");
  assert.equal(rows[0].at(-1), "Mã vạch");
  assert.deepEqual(rows.slice(1).map((r) => [r[0], r[1], r.slice(2, -2).filter((v) => v !== ""), r.at(-2), r.at(-1)]), [
    ["P1", 149, [], -43, ""],
    ["P2", "", ["A", 47100, 0, "B", 47200, 4, "C", 47300, 1, "moi1", 47818, 2], 0, "2000000000022"],
    ["SP3", 6, [], -1, "2000000000039"],
    ["P7", 0, [], -5, ""],
  ]);

  // Backup restores counts, assigned barcodes, mode, and zero-stock filter after a new session wiped counts.
  await page.evaluate(() => (window.fakeShare = true));
  await page.click("#backup-button");
  await page.getByRole("button", { name: "Gửi hoặc lưu file" }).click();
  await page.getByText("Mọi thứ đã sao lưu").waitFor();
  const saved = Buffer.from(await page.evaluate(() => window.shared));
  assert.equal(JSON.parse(saved).countMode, "lot");
  assert.equal(JSON.parse(saved).hideZeroStock, true);
  await page.locator('#tab-files [data-count-mode="qty"]').click();
  await page.click("#nav-count");
  await page.uncheck("#hide-zero-stock");
  await page.click("#nav-files");
  await page.setInputFiles("#catalog-file", { name: "moi.xlsx", mimeType: "", buffer: Buffer.from(sampleFile()) });
  await page.getByText("Đã đếm 0/4").waitFor();
  await page.click("#nav-files");
  await page.getByText("Mọi thứ đã sao lưu").waitFor({ timeout: 5000 });
  await page.setInputFiles("#restore-file", { name: "b.json", mimeType: "", buffer: saved });
  await page.getByRole("button", { name: "Đã đếm (4)" }).waitFor();
  await page.click("#nav-files");
  assert.equal(await page.locator('#tab-files [data-count-mode="lot"]').getAttribute("aria-pressed"), "true");
  const convertBtn = page.locator("#convert-lots-button");
  await convertBtn.waitFor({ state: "visible" });
  assert.equal(await convertBtn.textContent(), "Chuyển 1 sản phẩm đã đếm theo lô sang chỉ theo số lượng");
  await convertBtn.click();
  await convertBtn.waitFor({ state: "hidden" });
  assert.equal(await page.locator('#tab-files [data-count-mode="qty"]').getAttribute("aria-pressed"), "true");
  await page.evaluate(() => (window.fakeShare = false));
  const convertedRows = readSheet(await download("#export-button"));
  assert.equal(convertedRows[0].length, 10);
  assert.equal(convertedRows[0][8], "Chênh lệch");
  assert.equal(convertedRows[0][9], "Mã vạch");
  assert.deepEqual(convertedRows.find((r) => r[0] === "P2"), ["P2", 7, "", "", "", "", "", "", 0, "2000000000022"]);
  assert.deepEqual(convertedRows.find((r) => r[0] === "SP3"), ["SP3", 6, "", "", "", "", "", "", -1, "2000000000039"]);
  await page.click("#nav-count");
  assert.equal(await page.isChecked("#hide-zero-stock"), true);
  assert.deepEqual(JSON.parse(saved).aliases, { 2000000000022: "P2", 2000000000039: "SP3" });

  // Updating the product list keeps the counts and points out the ones that need another look.
  const newer = sampleRows();
  newer.find((r) => r[0] === "SP3")[4] = 0;
  newer.push(["MOI", "", "Hàng Mới", 100, 3, "Hộp", "", 1]);
  await page.click("#nav-files");
  await page.setInputFiles("#update-file", { name: "cap-nhat.xlsx", mimeType: "", buffer: Buffer.from(sampleFile(newer)) });
  await page.getByRole("button", { name: "Cần xem lại (1)" }).waitFor();
  await page.getByRole("button", { name: "Đã đếm (4)" }).waitFor();
  await page.getByRole("button", { name: "Chưa đếm (1)" }).waitFor();
  await shot("recheck");
  await page.click("#nav-files");
  await shot("update");
  assert.equal(readSheet(await download("#export-button")).find((r) => r[0] === "SP3")[1], 6);
  await page.reload();
  await page.click("#nav-summary");
  await page.getByRole("button", { name: "Cần xem lại (1)" }).click();
  await page.getByRole("button", { name: "Vẫn đúng" }).click();
  await page.getByRole("button", { name: /^Cần xem lại/ }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Đã đếm (4)" }).waitFor();

  // A lot that appears after counting by lot must be counted before exporting.
  await page.click("#nav-files");
  await page.setInputFiles("#restore-file", { name: "b.json", mimeType: "", buffer: saved });
  await page.getByRole("button", { name: "Đã đếm (4)" }).waitFor();
  newer.find((r) => r[0] === "P2").splice(4, 1, 12);
  newer.find((r) => r[0] === "P2").push("D", 47400, 5);
  await page.click("#nav-files");
  await page.setInputFiles("#update-file", { name: "lo-moi.xlsx", mimeType: "", buffer: Buffer.from(sampleFile(newer)) });
  await page.getByRole("button", { name: "Cần xem lại (2)" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Vẫn đúng" }).count(), 1);
  await shot("recount");
  await page.click("#nav-files");
  // Converting to a total would hide the lot that was never counted.
  assert.equal(await convertBtn.isVisible(), false);
  const refusal = page.waitForEvent("dialog", { predicate: (d) => d.message().startsWith("Chưa xuất được") });
  await page.click("#export-button");
  assert.match((await refusal).message(), /Siro Mẫu/);
  // Adding stock found elsewhere does not settle the earlier count, even for a product whose stock is now 0.
  await page.click("#nav-count");
  await page.fill("#search", "bang dinh");
  await page.locator("#results button").first().click();
  await dialog.getByRole("button", { name: /^Cộng thêm/ }).click();
  await dialog.getByLabel("Số lượng, Cuộn").fill("1");
  await save();
  await dialog.waitFor({ state: "hidden" });
  await page.click("#nav-summary");
  await page.getByRole("button", { name: "Cần xem lại (2)" }).click();
  await page.locator("#summary-list").getByText("Đếm 7 / tồn 0").waitFor();
  await page.getByRole("button", { name: "Đếm lại", exact: true }).click();
  await dialog.getByRole("button", { name: "Đếm lại từ đầu" }).click();
  await dialog.getByRole("button", { name: "Chỉ theo số lượng" }).click();
  await dialog.getByLabel("Số lượng, Chai").fill("12");
  await save();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Cần xem lại (1)" }).waitFor();
  await page.click("#nav-files");
  assert.equal(readSheet(await download("#export-button")).find((r) => r[0] === "P2")[1], 12);

  // Assigned barcodes outlive a new product file, so the reminder must too.
  await page.click("#nav-count");
  await page.locator("#results button").first().click();
  await dialog.getByRole("button", { name: "Xóa kết quả đếm" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.setInputFiles("#catalog-file", { name: "moi.xlsx", mimeType: "", buffer: Buffer.from(sampleFile()) });
  await page.getByText("Đã đếm 0/4").waitFor();
  await page.click("#nav-files");
  await page.getByText("2 thay đổi chưa sao lưu").waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "Bỏ gán" }).first().click();
  await page.getByRole("button", { name: "Bỏ gán" }).first().click();
  await page.locator("#alias-section").waitFor({ state: "hidden" });
  await page.reload();
  await page.click("#nav-files");
  assert.equal(await page.locator("#alias-section").isVisible(), false);
  await page.getByText("4 thay đổi chưa sao lưu").waitFor();

  // Products missing from the list are saved from a search or a scan, and go to their own file.
  const unlisted = page.locator("#unlisted-dialog");
  await page.click("#nav-count");
  await page.fill("#search", "gac mau");
  await page.locator("#results").getByText("đang ẩn vì tồn = 0").waitFor();
  await page.fill("#search", "Dầu Gió Mẫu");
  await page.getByRole("button", { name: /Lưu "Dầu Gió Mẫu" để kiểm tra sau/ }).click();
  await page.fill("#unlisted-note", "3 chai");
  await shot("unlisted-form");
  await page.click("#unlisted-save");
  await unlisted.waitFor({ state: "hidden" });
  await page.click("#camera-start");
  await dialog.getByRole("heading", { name: "Thuốc Ho Mẫu" }).waitFor();
  await dialog.getByRole("button", { name: "Đóng" }).click();
  await page.locator("#assign-dialog[open]").waitFor();
  await shot("assign");
  await page.click("#assign-unlisted");
  await page.fill("#unlisted-name", "Kem Mẫu");
  await page.click("#unlisted-save");
  await unlisted.waitFor({ state: "hidden" });
  await page.reload();
  await page.click("#nav-files");
  await page.getByText("Hàng chưa có trong danh sách (2)").waitFor();
  await page.locator("#unlisted-section").scrollIntoViewIfNeeded();
  await shot("unlisted-list");
  const extra = await download("#unlisted-export");
  writeFileSync(join(temp, "hang-chua-co.xlsx"), extra);
  assert.deepEqual(readSheet(extra).slice(1).map((r) => r.slice(0, 3)), [["Dầu Gió Mẫu", "", "3 chai"], ["Kem Mẫu", "2000000000022", ""]]);
  await page.locator("#unlisted-list").getByRole("button", { name: "Xóa" }).first().click();
  await page.getByText("Hàng chưa có trong danh sách (1)").waitFor();

  // The list survives a backup, a delete and a restore.
  await page.evaluate(() => (window.fakeShare = true));
  await page.click("#backup-button");
  await page.getByRole("button", { name: "Gửi hoặc lưu file" }).click();
  await page.getByText("Mọi thứ đã sao lưu").waitFor();
  const withUnlisted = Buffer.from(await page.evaluate(() => window.shared));
  await page.locator("#unlisted-list").getByRole("button", { name: "Xóa" }).click();
  await page.locator("#unlisted-section").waitFor({ state: "hidden" });
  await page.setInputFiles("#restore-file", { name: "b.json", mimeType: "", buffer: withUnlisted });
  await page.getByRole("button", { name: /^Đã đếm/ }).waitFor();
  await page.reload();
  await page.click("#nav-files");
  await page.getByText("Hàng chưa có trong danh sách (1)").waitFor();

  // Its barcode later joins the product list: the entry says so and its note can still be changed.
  await page.click("#nav-count");
  await page.click("#camera-start");
  await dialog.getByRole("heading", { name: "Thuốc Ho Mẫu" }).waitFor();
  await dialog.getByRole("button", { name: "Đóng" }).click();
  await page.locator("#assign-dialog[open]").waitFor();
  await page.fill("#assign-search", "siro");
  await page.locator("#assign-results button").first().click();
  await dialog.getByRole("button", { name: "Đóng" }).click();
  await page.click("#nav-files");
  await page.locator("#unlisted-list").getByText("Nay đã có: Siro").click();
  await page.fill("#unlisted-note", "đã tạo mã");
  await page.click("#unlisted-save");
  await unlisted.waitFor({ state: "hidden" });
  await page.locator("#unlisted-list").getByText("đã tạo mã").waitFor();
  assert.deepEqual(problems, []);
  console.log("PASS");
} catch (error) {
  console.log("FAIL", error.message.slice(0, 1500), problems);
  process.exitCode = 1;
} finally {
  console.log("screenshots:", temp);
  await browser.close();
  server.close();
}
