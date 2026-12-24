# Kiểm kê

Offline iPhone web app (plain JS modules, no build step) for counting a pharmacy's stock per lot and exporting KiotViet's stock-take file.

## Rules
- This repository is public. Never commit product files, stock, cost prices or backups. Tests use made-up data (`tests/sample.js`).
- No product data leaves the phone: no network calls except loading the app's own files.
- A blank quantity is not zero. A lot left out of the export is counted as missing by KiotViet.
- UI text is Vietnamese; code and commits are English.
- New files under `web/` that the app loads must be listed in `web/sw.js`.

## Commands
- install: `npm ci`
- lint: n/a (no linter configured)
- typecheck: `npm run typecheck`
- test: `npm test`
- build: n/a
- e2e: `npm run e2e` (needs Chrome)
- deploy-preview: n/a
- deploy-production: automatic on merge to main (`.github/workflows/pages.yml`)
- smoke-test: `npm run e2e -- https://nhatai1995.github.io/kiem-ke/`
- rollback: revert the merge commit through a PR
- migrate: n/a
