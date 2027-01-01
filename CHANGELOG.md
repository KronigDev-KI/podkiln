# Changelog

All notable changes to this project are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.1] - 2027-01-01

### Fixed

- A pod is no longer charged with the memory of a neighbour. When a pod with a large model stopped, its memory was not free at once, and what was still taken was noted as the measured need of the pod that was left. A small program could end up with 40 GB that way, and Podkiln wanted to stop it to make room. Podkiln now measures only when a pod has been alone for 30 seconds.
- Measured values above the estimate are forgotten once with this update, because they may come from that mistake. They are measured again the next time the pod works alone. Values set by hand stay.

## [0.5.0] - 2026-12-31

### Added

- Images: a page that lists the images on the server and adds your own, built from a Git repository or from files you send, or loaded as a finished file from `docker save`. The log of a build can be followed while it runs.
- Sign-ins for registries, so pods and builds can use private images. The password is stored encrypted and only sent to its own registry.
- A console in the details of a pod that runs commands in it, and `POST /api/admin/pods/:id/exec` for programs. The activity notes that there was a command, but not which one.
- More containers in one pod, such as a database next to the program. They start first, share `127.0.0.1` with the program, and have their own image, variables, folders, volumes and logs.
- Opening the web page of a pod starts it. The browser shows a waiting page until the program answers. Requests of programs and pages that were left open do not start anything, and a visitor who is not signed in never stops a pod that works. The activity shows such a start as **Page opened**.
- Three settings per pod: whether opening its page starts it, whether its page works without the Podkiln login, and whether it starts again after a restart of the server.
- Two more ways to see that a pod works: requests it sends through Podkiln itself, for example to a language model, and a processor load you set in the template.
- `/api/admin/images` and `/api/admin/registries`. Pods accept `autoStart`, `wakeOnVisit` and `openAccess`, templates `sidecars` and `busyCpuPct`. The new error codes are `image_not_found`, `image_in_use`, `not_an_image`, `build_not_found`, `registry_not_found` and `registry_refused`.
- A wiki page about images and registries in English and German.
- Every push to `main` also publishes the image of Podkiln at `ghcr.io/kronigdev-ki/podkiln`, under its version and as `latest`.

### Changed

- Opening the page of a pod that is off now starts it, also for pods that exist already. Switch it off per pod if you do not want that.
- **Open** is also shown for pods that are off, if opening their page starts them.
- A browser that may not see the page of a pod, or finds it off, gets a readable page instead of JSON.

## [0.4.2] - 2026-12-31

### Changed

- Podkiln now lives at `KronigDev-KI/podkiln` on GitHub. The links in the dashboard, the wiki and the API description lead there. Old links are forwarded, but an existing installation should use the new address: `git remote set-url origin https://github.com/KronigDev-KI/podkiln.git`. A runner for automatic updates has to be registered again, and its guard script needs the new name.

## [0.4.1] - 2026-12-31

### Added

- A button in the list of pods and in the overview that opens the web page of a running pod. Until now it was only in the details.

## [0.4.0] - 2026-12-30

### Added

- Volumes: named folders on the server that you create in the dashboard or over the API and mount into a pod at any path. Their files stay when the pod stops, gets a new image or is deleted. Several pods can share one, and a volume can take the place of a folder from the template.
- The page **Volumes** with the size of each volume and the pods that use it, and a section for them in the form and the details of a pod.
- `/api/admin/volumes` and `PUT /api/admin/pods/:id/volumes`. New pods accept `volumes`, and pods answer with theirs. The new error codes are `volume_not_found`, `volume_in_use` and `path_taken`.
- A wiki page about volumes in English and German.

### Changed

- Pods also answer with the folders they took over from their template.

## [0.3.3] - 2026-12-30

### Security

- Links that contain `..` are followed exactly as the system does when Podkiln checks the folders of a pod.
- A download source in your own network can no longer turn into one on the internet by changing its address, or the other way round.

## [0.3.2] - 2026-12-30

### Changed

- Large downloads keep their connections for the next part of the file instead of opening new ones.

### Security

- A folder that is reached through a link inside a folder another pod may change is refused as well. The other pod could have changed where the link leads.
- A source in your own network that sends a download to the internet can no longer be sent back into your network from there.

## [0.3.1] - 2026-12-30

### Added

- The version of Podkiln at the bottom of the sidebar, on phones at the end of the settings.

### Fixed

- Large downloads really use eight connections now. In the container image, version 0.3.0 sent all parts over a single one.

### Security

- The internet name of a download source can no longer lead into your own network by changing its address between two connections.
- Two pods can no longer do together what a single template is not allowed to: change a folder in which another pod has mounted one.
- Changing the password ends all sessions and gives your browser a new one. Before, every session cookie your browser sent stayed valid.
- A pod can no longer set the session cookie by writing its name in an unusual way.

## [0.3.0] - 2026-12-30

### Added

- **Save as file** on the API page: one text file that explains the whole API, for another person or an AI. It can also cover a single app, and include its address and a new key if you want.

### Changed

- Large model files load over eight connections at the same time. Many servers limit the speed of each connection, so this is often several times faster. Downloads that an older version began are continued.
- The settings explain when a Hugging Face token is needed.
- A program that asks for the same pod again while its first request is open gets that request instead of a new one.

### Security

- Pods can no longer send raw network packets. A malicious image could have used them to read the traffic of the dashboard and of other pods, including the password when Podkiln runs without HTTPS.
- A template can no longer mount a folder inside another one it may change. Two pods of a malicious template could have reached any folder of the machine that way. Pods made from such a template do not start any more.
- With HTTPS, failed sign-ins are counted per device. Before, any device in the network could lock out all others.
- A page of a pod can no longer get in the way of signing in by planting a cookie.
- Deleting a key, replacing an address, signing out or taking a pod from an app also ends connections that are open already.
- A source on the internet can no longer redirect a download into your own network.
- Pods have a limit for processes, and very large answers and log lines of a pod no longer fill the memory of Podkiln.
- Removed an unused package and replaced an outdated one that is only used for development.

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

[0.5.0]: https://github.com/KronigDev-KI/podkiln/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/KronigDev-KI/podkiln/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/KronigDev-KI/podkiln/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/KronigDev-KI/podkiln/compare/v0.3.3...v0.4.0
[0.3.3]: https://github.com/KronigDev-KI/podkiln/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/KronigDev-KI/podkiln/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/KronigDev-KI/podkiln/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/KronigDev-KI/podkiln/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/KronigDev-KI/podkiln/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/KronigDev-KI/podkiln/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/KronigDev-KI/podkiln/releases/tag/v0.1.0
