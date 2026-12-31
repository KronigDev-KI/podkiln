# Installation

## Requirements

- Linux with a recent [Docker Engine](https://docs.docker.com/engine/install/) and the Compose plugin. Docker from a snap package is not supported.
- An account that may use Docker.
- For an AMD GPU: the `amdgpu` kernel driver, so that `/dev/dri` exists, and `/dev/kfd` for ROCm. ROCm itself is not needed on the host; the containers bring it.
- Enough disk space. AI images take 10 to 30 GB each, models often more.

## First start

```bash
git clone https://github.com/KronigDev-KI/podkiln.git && cd podkiln
sudo mkdir -p /srv/podkiln && sudo chown 1000:1000 /srv/podkiln
./scripts/install.sh
docker compose up -d --build
docker compose logs podkiln | grep "Setup code"
```

`install.sh` writes `.env` with fresh secrets and the group ids of your machine. It never overwrites an existing file. Open `http://<address>:7070`, enter the setup code and choose a password. Then continue with [Getting started](start.md).

## Settings in .env

| Name                  | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `PODKILN_GPU`         | `amd`, `nvidia` or `none`                                             |
| `PODKILN_GPU_GROUPS`  | Ids of the `video` and `render` groups, separated by `,`              |
| `PODKILN_DATA_DIR`    | Folder for models and the data of pods                                |
| `PODKILN_EXTRA_ROOTS` | More folders that pods may mount, separated by `:`                    |
| `PODKILN_BIND`        | Address to listen on; `127.0.0.1` limits access to the machine itself |
| `PODKILN_PORT`        | Port of the dashboard and API                                         |
| `PODKILN_POD_PORTS`   | One port per pod with a web page, for example `7100-7149`             |
| `PODKILN_HOST`        | Only for [HTTPS](https.md): the name or address you open              |
| `PODKILN_HTTPS_PORT`  | Only for [HTTPS](https.md): the port, 443 by default                  |
| `PODKILN_SECRET_KEY`  | Encrypts stored secrets. Never change it, and keep a copy.            |
| `POSTGRES_PASSWORD`   | Password of the database, which only Podkiln can reach                |
| `DOCKER_GID`          | Id of the group that owns `/var/run/docker.sock`                      |

Run `docker compose up -d` after a change. Everything else is set in the [dashboard](settings.md).

## More folders for pods

`PODKILN_EXTRA_ROOTS` only works when Podkiln can see the folders too. Set it before the first run and `install.sh` prepares that:

```bash
PODKILN_EXTRA_ROOTS=/mnt/models:/mnt/media ./scripts/install.sh
```

Later, add the folders to `docker-compose.override.yml` by hand:

```yaml
services:
  podkiln:
    volumes:
      - /mnt/models:/mnt/models
```

## Processors with integrated AMD graphics

CPU and GPU share one memory here. Set the fixed graphics memory in the BIOS (often called UMA frame buffer) to its smallest value; the GPU takes the rest when it needs it.

Linux lets the GPU use about half of the memory by default. On kernels that support it, `amd-ttm` raises this limit. Leave some room for the system, for example 48 of 64 GB:

```bash
sudo apt install -y pipx && pipx ensurepath && exec $SHELL -l
pipx install amd-debug-tools
amd-ttm              # shows the current value
amd-ttm --set 48
sudo reboot
```

## NVIDIA

Experimental and not tested on real hardware. It needs the NVIDIA Container Toolkit. The Podkiln image has no `nvidia-smi`, so give Podkiln itself access to the driver in `docker-compose.override.yml`:

```yaml
services:
  podkiln:
    runtime: nvidia
    environment:
      NVIDIA_VISIBLE_DEVICES: all
      NVIDIA_DRIVER_CAPABILITIES: utility
```

Choose the NVIDIA profile in your templates.

## Trying it without a GPU

The demo simulates a machine with 128 GB and never touches your containers. Its passwords are public, so use it only for looking around.

```bash
docker compose -f compose.demo.yml up --build
```

Open `http://localhost:7070` and enter the setup code from the log.

## Removing Podkiln

Stop all pods in the dashboard first. The second command deletes the database for good; the data folder with your models and volumes stays.

```bash
docker compose down
docker volume rm podkiln_db
```
