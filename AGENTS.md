# transponder-app

The Transponder: the Windows app on the pilot's PC that feeds MSFS positions to the ADS-B receiver and mirrors Discord rich presence.

Last reviewed: 2026-10-20

This repo is part of MyPreflight. The knowledge base lives in the product repo, [mypreflight/product](https://github.com/mypreflight/product). It is the primary source of truth for product decisions, standards and architecture. Read it by URL before working here:

- Start: https://raw.githubusercontent.com/mypreflight/product/main/CLAUDE.md
- Standards: https://raw.githubusercontent.com/mypreflight/product/main/technology/backend/standards.md
- Architecture: https://raw.githubusercontent.com/mypreflight/product/main/technology/backend/architecture.md
- Product: https://raw.githubusercontent.com/mypreflight/product/main/product/transponder.md

If this file or the code contradicts the knowledge base, the knowledge base takes precedence. Flag the conflict; don't silently change either side.

## Repo-specific notes

Keep this short. Anything shared between repos belongs in the knowledge base.

- Run locally: Node 26. `npm install`, then `npm start` with the environment from `.env.example`. `npx ts-node src/main.ts --print-frame` draws the dashboard without a simulator. Both local sockets are reachable from macOS.
- Test: `npm test` (unit and integration), `npm run lint`, `npm run typecheck`. `src/architecture.spec.ts` fails the suite if an import runs against the layer order.
- Versions: title every PR as a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) (`feat: …`, `fix(scope): …`, `feat!: …`) and never edit `version` in `package.json`. The `version` check sets it on the PR from `main` and the title: `feat` raises the minor version, a `!` before the colon the major version, and every other type (`build`, `chore`, `ci`, `docs`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`) the patch version. Any other title fails the check. It commits to the PR branch, and after each merge to `main` the `update-pull-requests` workflow merges `main` into every open PR, so pull before you push. PRs are squashed under their title.
- Deploy: merging to `main` tags the version, then builds the single Windows executable with Bun and smoke-tests it on a Windows runner before it's published to GitHub Releases.
- Layers: `domain/` → `application/` (ports) → `infrastructure/` and `presentation/`. Imports run downward only; `main.ts` wires everything.
- Pilots run old versions for a long time. Never change what the app sends in a way the API or the receiver can't still accept.

When your change alters product behaviour, also open a PR to the knowledge base updating the matching file. When it ships something a pilot will notice, also open a PR to [mypreflight/landing](https://github.com/mypreflight/landing) adding a changelog entry with before and after screenshots; that repo's `AGENTS.md`, under "Changelog", says how.
