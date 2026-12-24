# Lessons

- KiotViet import shows "Done" with 0 items or "Thiếu giá trị mã hàng" → the Excel table range did not match the data → always write the table `ref` and columns to fit the rows.
- `navigator.share` fails with NotAllowedError after a slow `confirm()` → the browser's tap permission expired → ask for a new tap, then share.
- The camera preview shrinks with black bars on iPhone → the video keeps its old frame shape after the stream changes size → relayout on the video's `resize` event (needs confirming on the phone).
- Scan fails in tests on file download → desktop Chrome supports sharing files, so no download happens → the e2e run stubs `navigator.canShare`.
- Real product codes and one real lot record ended up in test data → they were copied from scans and the real file → invent every field, and compare whole products (code, lots, units, stock) with the private file before committing.
