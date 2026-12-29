// Made-up products in the shape of KiotViet's export. Never put real pharmacy data here: the repo is public.
import { strToU8, zipSync } from "../web/vendor/fflate.js";
import { columnLetters } from "../web/js/xlsx.js";

const HEAD = ["Mã hàng", "Mã vạch", "Tên hàng", "Giá vốn", "Tồn kho", "ĐVT", "Mã ĐVT Cơ bản", "Quy đổi"];
for (let i = 1; i <= 6; i++) HEAD.push(`Lô ${i}`, `Hạn sử dụng ${i}`, `Tồn ${i}`);

export function sampleRows() {
  const six = [0, 1, 1, 1, 1, 1].flatMap((stock, i) => [`L${i + 1}`, 47000 + i, stock]);
  return [
    HEAD,
    ["P1", "2000000000015", "Thuốc Ho Mẫu", 500, 192, "Viên", "", 1, "MAU1", 47500, 192],
    ["P1-1", "", "Thuốc Ho Mẫu", 0, 16, "Vỉ", "P1", 12, "MAU1", 47500, 16],
    ["P1-2", "", "Thuốc Ho Mẫu", 0, 4, "Hộp", "P1", 48, "MAU1", 47500, 4],
    ["P2", "0123456789012", "Siro Mẫu", 2000, 7, "Chai", "", 1, "B", 47200, 4, "A", 47100, 0, "C", 47300, 3],
    ["SP3", "", "Băng Dính Đỏ", 1000, 7, "Cuộn", "", 1],
    ["SP9", "SP9", "Gạc Mẫu", 1000, 0, "Gói", "", 1],
    ["P7", "", "Sáu Lô", 100, 5, "Hộp", "", 1, ...six],
  ];
}

/** Writes rows as a plain workbook so tests exercise the real reader. */
export function sampleFile(rows = sampleRows()) {
  const cell = (v, x, y) => {
    const r = `${columnLetters(x)}${y}`;
    return typeof v === "number" ? `<c r="${r}"><v>${v}</v></c>` : `<c r="${r}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  const data = rows.map((row, i) => `<row r="${i + 1}">${row.map((v, x) => cell(v, x, i + 1)).join("")}</row>`).join("");
  return zipSync({ "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${data}</sheetData></worksheet>`) });
}
