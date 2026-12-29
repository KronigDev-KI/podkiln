# Installation

## Requirements

- Linux with a recent [Docker Engine](https://docs.docker.com/engine/install/) and the Compose plugin. Docker from a snap package is not supported.
- An account that may use Docker.
- For an AMD GPU: the `amdgpu` kernel driver, so that `/dev/dri` exists, and `/dev/kfd` for ROCm. ROCm itself is not needed on the host; the containers bring it.
- Enough disk space. AI images take 10 to 30 GB each, models often more.

## First start

```bash
git clone https://github.com/KronigDev/podkiln.git && cd podkiln
sudo mkdir -p /srv/podkiln && sudo chown 1000:1000 /srv/podkiln
./scripts/install.sh
docker compose up -d --build
docker compose logs podkiln | grep "Setup code"
```

`install.sh` writes `.env` with fresh secrets and the group ids of your machine. It never overwrites an existing file. Open `http://<address>:7070`, enter the setup code and choose a password.

## Settings in `.env`

| Name                  | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `PODKILN_GPU`         | `amd`, `nvidia` or `none`                                             |
| `PODKILN_GPU_GROUPS`  | Ids of the `video` and `render` groups, separated by `,`              |
| `PODKILN_DATA_DIR`    | Folder for models and the data of pods                                |
| `PODKILN_EXTRA_ROOTS` | More folders that pods may mount, separated by `:`                    |
| `PODKILN_BIND`        | Address to listen on; `127.0.0.1` limits access to the machine itself |
| `PODKILN_PORT`        | Port of the dashboard and API                                         |
| `PODKILN_POD_PORTS`   | One port per pod with a web interface, for example `7100-7149`        |

Run `docker compose up -d` after a change. Everything else is set in the dashboard.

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

## Updates

```bash
git pull
docker compose up -d --build
```

The database is brought up to date at the start. Running pods keep running. Existing templates and pods stay as they are. Changes to an included template reach a pod through **Take over template changes** in the menu of the pod.

## Backups

You need three things: the database, `.env` and the data folder. Without `PODKILN_SECRET_KEY` from `.env`, stored secrets cannot be read again.

```bash
docker compose exec -T db pg_dump -U podkiln podkiln > podkiln.sql
```

To restore it into a fresh installation with the same `.env`, load it before Podkiln starts for the first time:

```bash
docker compose up -d --wait db
docker compose exec -T db psql -U podkiln podkiln < podkiln.sql
docker compose up -d --build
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

The included AI templates are made for AMD. Create your own with the NVIDIA profile.

## If something does not work

| What you see                         | What to check                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Podkiln cannot reach Docker          | `DOCKER_GID` in `.env` must be the group of `/var/run/docker.sock`: `stat -c %g /var/run/docker.sock` |
| A pod reports a GPU permission error | `PODKILN_GPU_GROUPS` must match `getent group video render`                                           |
| Models cannot be saved               | The data folder must belong to user id 1000                                                           |
| ROCm does not start in a pod         | Look for `/dev/kfd` on the host, then read the log of the pod                                         |
| Less memory than expected            | [Shared memory](shared-memory.md)                                                                           |
