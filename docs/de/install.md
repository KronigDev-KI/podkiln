# Installation

## Voraussetzungen

- Linux mit einer aktuellen [Docker Engine](https://docs.docker.com/engine/install/) und dem Compose-Plugin. Docker aus einem Snap-Paket wird nicht unterstützt.
- Ein Konto, das Docker benutzen darf.
- Für eine AMD-GPU: der Kerneltreiber `amdgpu`, damit es `/dev/dri` gibt, und `/dev/kfd` für ROCm. ROCm selbst brauchst du auf dem Rechner nicht, die Container bringen es mit.
- Genug Platz auf der Platte. KI-Images belegen je 10 bis 30 GB, Modelle oft mehr.

## Erster Start

```bash
git clone https://github.com/KronigDev-KI/podkiln.git && cd podkiln
sudo mkdir -p /srv/podkiln && sudo chown 1000:1000 /srv/podkiln
./scripts/install.sh
docker compose up -d --build
docker compose logs podkiln | grep "Setup code"
```

`install.sh` schreibt `.env` mit frischen Geheimnissen und den Gruppen-IDs deines Rechners. Eine vorhandene Datei überschreibt es nie. Öffne `http://<Adresse>:7070`, gib den Einrichtungscode ein und wähle ein Passwort. Weiter geht es mit [Erste Schritte](start.md).

## Einstellungen in .env

| Name                  | Bedeutung                                                                      |
| --------------------- | ------------------------------------------------------------------------------ |
| `PODKILN_GPU`         | `amd`, `nvidia` oder `none`                                                    |
| `PODKILN_GPU_GROUPS`  | IDs der Gruppen `video` und `render`, getrennt durch `,`                       |
| `PODKILN_DATA_DIR`    | Ordner für Modelle und die Daten der Pods                                      |
| `PODKILN_EXTRA_ROOTS` | Weitere Ordner, die Pods einbinden dürfen, getrennt durch `:`                  |
| `PODKILN_BIND`        | Adresse, auf der Podkiln lauscht; `127.0.0.1` erlaubt nur den Rechner selbst   |
| `PODKILN_PORT`        | Port von Oberfläche und API                                                    |
| `PODKILN_POD_PORTS`   | Ein Port je Pod mit Webseite, zum Beispiel `7100-7149`                         |
| `PODKILN_HOST`        | Nur für [HTTPS](https.md): Name oder Adresse, die du öffnest                   |
| `PODKILN_HTTPS_PORT`  | Nur für [HTTPS](https.md): der Port, normalerweise 443                         |
| `PODKILN_SECRET_KEY`  | Verschlüsselt gespeicherte Geheimnisse. Ändere ihn nie und heb eine Kopie auf. |
| `POSTGRES_PASSWORD`   | Passwort der Datenbank, die nur Podkiln erreicht                               |
| `DOCKER_GID`          | ID der Gruppe, der `/var/run/docker.sock` gehört                               |

Nach einer Änderung führst du `docker compose up -d` aus. Alles andere stellst du in der [Oberfläche](settings.md) ein.

## Weitere Ordner für Pods

`PODKILN_EXTRA_ROOTS` wirkt nur, wenn Podkiln die Ordner auch selbst sieht. Gibst du es schon beim ersten Mal an, bereitet `install.sh` das vor:

```bash
PODKILN_EXTRA_ROOTS=/mnt/models:/mnt/media ./scripts/install.sh
```

Später trägst du die Ordner von Hand in `docker-compose.override.yml` ein:

```yaml
services:
  podkiln:
    volumes:
      - /mnt/models:/mnt/models
```

## Prozessoren mit eingebauter AMD-Grafik

CPU und GPU teilen sich hier einen Speicher. Stell den festen Grafikspeicher im BIOS (oft „UMA Frame Buffer“ genannt) auf den kleinsten Wert; den Rest holt sich die GPU bei Bedarf.

Linux lässt die GPU normalerweise etwa die Hälfte des Speichers benutzen. Bei Kerneln, die es unterstützen, hebt `amd-ttm` diese Grenze an. Lass dem System etwas übrig, zum Beispiel 48 von 64 GB:

```bash
sudo apt install -y pipx && pipx ensurepath && exec $SHELL -l
pipx install amd-debug-tools
amd-ttm              # zeigt den aktuellen Wert
amd-ttm --set 48
sudo reboot
```

## NVIDIA

Experimentell und nicht auf echter Hardware getestet. Du brauchst das NVIDIA Container Toolkit. Im Image von Podkiln fehlt `nvidia-smi`. Gib Podkiln deshalb in `docker-compose.override.yml` selbst Zugriff auf den Treiber:

```yaml
services:
  podkiln:
    runtime: nvidia
    environment:
      NVIDIA_VISIBLE_DEVICES: all
      NVIDIA_DRIVER_CAPABILITIES: utility
```

Wähle in deinen Templates das Profil für NVIDIA.

## Ohne GPU ausprobieren

Die Demo simuliert einen Rechner mit 128 GB und fasst deine Container nicht an. Ihre Passwörter sind öffentlich, nimm sie also nur zum Umsehen.

```bash
docker compose -f compose.demo.yml up --build
```

Öffne `http://localhost:7070` und gib den Einrichtungscode aus dem Log ein.

## Podkiln entfernen

Stoppe zuerst alle Pods in der Oberfläche. Der zweite Befehl löscht die Datenbank endgültig; der Datenordner mit deinen Modellen und Volumes bleibt.

```bash
docker compose down
docker volume rm podkiln_db
```
