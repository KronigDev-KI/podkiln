# Podkiln

Run AI programs on your own GPU machine the way you would on a GPU cloud. Podkiln turns templates into pods, starts them when an app needs them, and keeps track of who uses the memory.

![Overview: every cell of the chip is 1 GB of memory, coloured by the pod that uses it](docs/images/overview.webp)

One machine rarely has room for a large language model, an image generator and a code model at once. Podkiln knows how much each of them needs. When a start does not fit, it says which pods would have to stop, and either asks you or follows your rule.

![A start that does not fit: Podkiln proposes which pods stop](docs/images/ask.webp)

## What it does

- **Templates and pods.** A template holds the image, variables, folders and memory of a program. Make one from any container image, or import one as a file. A pod can have more containers next to its program, such as a database. Nothing is predefined.
- **Apps with several models.** Give an app its own list of pods and switch between them in the dashboard or over the API. The address of the app stays the same.
- **Start on demand.** A request to a sleeping app starts its pod and is held until the pod is ready. Podkiln understands KoboldCpp and ComfyUI, so it knows when they are loaded and when they work. Opening the web page of a pod can start it as well, and you decide per pod whether the page is behind the login.
- **Memory rules.** Stop unused pods only, always ask, or always switch. Set it for everything or per app, and protect pods that apps must never stop.
- **Models.** Download from Hugging Face or any direct link, with resume and checksum. All pods share one folder.
- **Images.** Build from a Git repository or your own files, load finished ones, and sign in to private registries.
- **Logs and commands.** Follow what a pod writes and run commands in it.
- **Volumes.** Give a pod its own lasting storage. The files stay when the pod stops, gets a new image or is deleted.
- **Monitoring.** GPU, memory, CPU, temperature, power and disk, with 30 days of history and a log of who started what.
- **Wiki and API description built in**, both in English and German and with a search.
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
git clone https://github.com/KronigDev-KI/podkiln.git && cd podkiln
sudo mkdir -p /srv/podkiln && sudo chown 1000:1000 /srv/podkiln
./scripts/install.sh
docker compose up -d --build
docker compose logs podkiln | grep "Setup code"
```

Open `http://<address of the machine>:7070`. [Installation](docs/en/install.md) covers all settings, [Getting started](docs/en/start.md) leads you to your first running model.

| GPU                                    | State                                                       |
| -------------------------------------- | ----------------------------------------------------------- |
| AMD, own memory or shared with the CPU | Implemented, not tested on real hardware yet                |
| NVIDIA                                 | Experimental, see [Installation](docs/en/install.md#nvidia) |
| None                                   | Works, pods use system memory                               |

## Documentation

Your installation has all of this under **Wiki**, and every call of the API with examples under **API**. Here you can read it on GitHub, in English or [German](docs/de/start.md):

- [Getting started](docs/en/start.md) and [the dashboard](docs/en/dashboard.md)
- [Templates](docs/en/templates.md), [models](docs/en/models.md), [pods](docs/en/pods.md), [volumes](docs/en/volumes.md), [images](docs/en/images.md) and [apps](docs/en/apps.md)
- [Memory and rules](docs/en/memory.md), [settings](docs/en/settings.md)
- [Using the API](docs/en/api.md)
- [Installation](docs/en/install.md), [updates and backups](docs/en/updates.md), [HTTPS](docs/en/https.md)
- [Security](docs/en/security.md) and [troubleshooting](docs/en/troubleshooting.md)

What changed is in the [changelog](CHANGELOG.md).

## Security

Whoever controls Podkiln controls Docker, and with it the machine. Keep it in your home network or behind a VPN, and do not open its ports to the internet. More in [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Podkiln is available under the [MIT License](LICENSE).
