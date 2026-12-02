# slicc-bios

README.md is the contract. It is long: find the sections a change touches with `grep -n '^#' README.md`, and change them with the code. Repo rules are in its "Rules" section; the reviewers' standards are the `review-prompt` in `.github/workflows/ci.yml`.

- No local browser. `npm run test:node` runs the integration files that launch none; the others run in CI.
- The pre-commit coverage hook links the browser-free integration tests you changed. Write a gitignored `test/unit/` test only for lines they don't run.
- Every wait is bounded, waits for one thing and says what it saw: `page.until`, `page.within`, and `eventually` or `shows` in `test/integration/bios.mjs`. No fixed sleeps.
- When a push changes the approach, rewrite the PR body to match the head.
