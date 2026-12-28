# Perilune development

- Stack: SvelteKit 3, Effect 4, Vite+, Node 24, SQLite via Effect SQL, Bits UI.
- Use pnpm scripts / local Vite+ commands. Keep all automated browser tests headless.
- Formatting uses tabs, Oxfmt for supported files, Prettier for Svelte.
- Validate with `pnpm validate`; CI also verifies the Docker image.
- Use the software before handing off UX work. Drive the task in the headless
  built app and inspect first-viewport and full-page images at desktop and phone
  widths, including 320px. Capture comparable before/after states, fix what you
  see and repeat. Exercise applicable rejection, uncertain and reconnect paths.
  Report what you observed and what still needs a real device or owner judgment.
- [Browser testing](docs/browser-testing.md) maps Vitest, Storybook scenarios,
  Playwright journeys and the remaining smoke checks. Use isolated synthetic
  fixtures. Do not add production routes to control or observe a test.
- Compose finite server operations with the narrowest named executor from
  `src/lib/server/scopes.ts`. Put capabilities in the Effect requirements and
  keep the process runtime private. Test denied roles and lost authority.
- Printer connections and workers belong to process-scoped Effect services,
  never browser lifetimes or finite request scopes. Close stream iterators on abort.
- Commands need explicit lifecycle, bounded queuing, idempotent submission,
  execution-time validation, expiry, and unknown-outcome handling. Never blindly
  retry physical commands after losing an acknowledgement.
- Preserve UI drafts through incoming state changes and reconnects.
- The initial app is a simulator. Real printer movement, heating, firmware/config
  writes, and destructive actions require coordinated testing with the owner.
- Keep private hostnames, network addresses, credentials, printer configuration,
  and captured private media out of the public repository.
- Docs/architecture.md records the implemented scope and outstanding milestones.

- For substantial features, backend/lifecycle changes, or large batches, request
  an independent agent code review before merging. The reviewer should inspect
  correctness, regressions, tests, and deployment assumptions; resolve actionable
  findings and record the review result in the PR. Small cosmetic edits need not
  trigger a separate review.
- Visual direction: serif headings are chosen. Preserve the original warm neutrals and teal.
  Lunar identity comes from a midnight-blue rail, subtle static stars, a crescent
  mark, pale lavender accents, and the camera orbit. Avoid tinting the entire UI
  green or replacing the established palette with a single hue.
- User-facing changes must update the relevant versioned guides/examples and mark
  new behavior unreleased until its first tag. Keep README concise and use synthetic
  screenshots. Release changes must verify install, backup, upgrade and rollback.
