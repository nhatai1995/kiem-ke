# Lessons

- KiotViet import shows "Done" with 0 items or "Thiếu giá trị mã hàng" → the Excel table range did not match the data → always write the table `ref` and columns to fit the rows.
- `navigator.share` fails with NotAllowedError after a slow `confirm()` → the browser's tap permission expired → ask for a new tap, then share.
- The camera preview shows black bars on iPhone even with `object-fit: cover`, and relayout on `resize` did not help → draw the video to a canvas and show that (needs confirming on the phone).
- The camera picture freezes on iPhone after the counting form covered it → watch for new frames, call `play()` on return and reopen the camera when none arrive, again if the new stream stays silent (simulated in e2e; needs confirming on the phone).
- The iPhone gets hot while counting → the camera ran behind the form and frames were read and drawn as fast as possible → turn the camera off behind forms and after 30 idle seconds, read about 8 times and draw about 30 times a second (needs confirming on the phone).
- Scan fails in tests on file download → desktop Chrome supports sharing files, so no download happens → the e2e run stubs `navigator.canShare`.
- Real product codes and one real lot record ended up in test data → they were copied from scans and the real file → invent every field, and compare whole products (code, lots, units, stock) with the private file before committing.
- Confirming an old count after a product update could export without a lot that had just appeared, which KiotViet counts as missing → every path that settles a count (confirm, add, convert to a total, export) must check that all lots in stock were counted, not only the counting form, and a blank lot while adding must stay uncounted.
