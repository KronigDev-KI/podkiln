# Podkiln

Run AI programs on your own GPU machine the way you would on a GPU cloud. Podkiln turns templates into pods, starts them when an app needs them, and keeps track of who uses the memory.

![Overview: every cell of the chip is 1 GB of memory, coloured by the pod that uses it](docs/images/overview.webp)

One machine rarely has room for a large language model, an image generator and a code model at once. Podkiln knows how much each of them needs. When a start does not fit, it says which pods would have to stop, and either asks you or follows your rule.

![A start that does not fit: Podkiln proposes which pods stop](docs/images/ask.webp)

## What it does

- **Templates and pods.** A template holds the image, variables, folders and memory of a program. KoboldCpp and ComfyUI are included; any other container image works too. Export and import templates as files.
- **Apps with several models.** Give an app its own list of pods and switch between them in the dashboard or over the API. The address of the app stays the same.
- **Start on demand.** A request to a sleeping app starts its pod and is held until the pod is ready.
- **Memory rules.** Stop unused pods only, always ask, or always switch. Set it for everything or per app, and protect pods that apps must never stop.
- **Models.** Download from Hugging Face or any direct link, with resume and checksum. All pods share one folder.
- **Monitoring.** GPU, memory, CPU, temperature, power and disk, with 30 days of history and a log of who started what.
- **English and German**, usable on a phone.

## Try it without a GPU

The demo simulates a machine with 128 GB. It never touches your Docker containers.

```bash
docker compose -f compose.demo.yml up --build
```

Open http://localhost:7070 and enter the setup code from the log.

## Install

You need Linux with Docker Engine and the Compose plugin.

```bash
git clone https://github.com/KronigDev/podkiln.git && cd podkiln
sudo mkdir -p /srv/podkiln && sudo chown 1000:1000 /srv/podkiln
./scripts/install.sh
docker compose up -d --build
docker compose logs podkiln | grep "Setup code"
```

Open `http://<address of the machine>:7070`. [Installation](docs/install.md) covers settings, updates and backups. For AMD APUmachines, read [Shared memory](docs/shared-memory.md) first: by default the GPU gets only about half of the memory.

| GPU                               | State                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| AMD, shared memory (AMD APU) | Main target. The included AI templates have not been run on real hardware yet; the dashboard marks them. |
| AMD, own memory                   | Implemented, not tested on real hardware                                                                 |
| NVIDIA                            | Experimental, see [Installation](docs/install.md#nvidia)                                                 |
| None                              | Works, pods use system memory                                                                            |

## Documentation

- [Installation, settings, updates, backups](docs/install.md)
- [Preparing a machine with shared memory](docs/shared-memory.md)
- [Templates and models](docs/templates.md)
- [Using Podkiln from your own programs](docs/api.md)
- [HTTPS](docs/https.md)

## Security

Whoever controls Podkiln controls Docker, and with it the machine. Keep it in your home network or behind a VPN, and do not open its ports to the internet. More in [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Podkiln is available under the [MIT License](LICENSE).
