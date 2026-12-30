# Changelog

All notable changes to this project are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-30

### Security

- The guide for automatic updates now shows how the runner on your server refuses every job that is not a push to `main`.

## [0.2.0] - 2026-12-30

### Added

- A wiki inside the dashboard, in English and German, with a search. It covers every area from the first steps to troubleshooting, and the same pages can be read on GitHub.
- API documentation for every call: fields, answers, errors, and examples for curl, JavaScript and Python. Calls can be tried right on the page.
- `/api/openapi.json` now also describes answers, errors, event streams and the ways to sign in.
- `scripts/update.sh` updates an installation with one command.
- Automatic updates after a push to `main`, with a GitHub runner on the server and the repository variable `AUTO_DEPLOY`.

### Changed

- The documentation moved from `docs` to `docs/en` and `docs/de`.
- The menu has a new group "Help" with the wiki and the API documentation. The search with `Ctrl K` also finds pages of the wiki.

## [0.1.0] - 2026-12-29

First version. Not tested with real AI programs yet.

### Added

- Templates from any container image, pods, and apps with several models
- Memory planning with the rules "stop unused pods only", "always ask" and "always switch"
- Start on demand through app addresses, one port per pod, control API with keys
- Model downloads from Hugging Face and direct links
- Dashboard in English and German with a 3D view of the memory
- Demo mode without a GPU
- Optional HTTPS with Caddy

[0.2.1]: https://github.com/KronigDev/podkiln/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/KronigDev/podkiln/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/KronigDev/podkiln/releases/tag/v0.1.0
