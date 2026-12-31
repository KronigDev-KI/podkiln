# Updates und Sicherungen

## Von Hand aktualisieren

```bash
./scripts/update.sh
```

Das Skript holt die neueste Version des Branches, baut sie und wartet, bis Podkiln antwortet. Schlägt der Bau fehl, läuft die alte Version weiter. Was neu ist, steht im [Changelog](../../CHANGELOG.md).

## Was bei einem Update passiert

- Podkiln ist ein paar Sekunden weg. Anfragen über App-Adressen, die gerade beantwortet werden, brechen ab.
- Laufende Pods laufen weiter, und Podkiln übernimmt sie wieder.
- Downloads gehen dort weiter, wo sie waren.
- Die Datenbank wird beim Start angepasst. Eine ältere Version kann sie danach vielleicht nicht mehr lesen. Mach vor großen Schritten deshalb eine [Sicherung](#sicherungen).
- Templates und Pods bleiben, wie sie sind.

## Automatische Updates

Mit einem Runner von GitHub auf deinem Server aktualisiert sich Podkiln nach jedem Push auf `main` selbst, sobald alle Tests bestanden sind. Der Runner baut nur Verbindungen nach außen auf, dein Server braucht also keinen offenen Port. Gedacht ist das für deinen eigenen Fork, denn wer auf `main` pushen darf, bestimmt, was auf deinem Server läuft.

1. **Konto für den Runner anlegen.** Es darf Docker nicht benutzen, denn Zugriff auf Docker bedeutet Root-Rechte:

   ```bash
   sudo useradd --system --create-home --home-dir /opt/actions-runner --shell /usr/sbin/nologin gh-runner
   ```

2. **Genau einen Befehl erlauben.** Ersetze `podkiln` durch das Konto, dem die Installation gehört, und den Pfad durch deinen:

   ```bash
   sudo tee /usr/local/bin/podkiln-update > /dev/null <<'EOF'
   #!/bin/sh
   exec runuser -u podkiln -- env HOME=/home/podkiln /home/podkiln/podkiln/scripts/update.sh
   EOF
   sudo chmod 755 /usr/local/bin/podkiln-update
   echo 'gh-runner ALL=(root) NOPASSWD: /usr/local/bin/podkiln-update ""' | sudo tee /etc/sudoers.d/podkiln-update
   sudo chmod 440 /etc/sudoers.d/podkiln-update && sudo visudo -c
   ```

3. **Runner installieren.** GitHub zeigt die Befehle unter **Settings → Actions → Runners → New self-hosted runner**. Führe sie als `gh-runner` in `/opt/actions-runner` aus, gib dem Runner das Label `podkiln` und richte ihn mit `sudo ./svc.sh install gh-runner && sudo ./svc.sh start` als Dienst ein.

4. **Alles andere ablehnen lassen.** Der Runner ruft dieses Skript vor jedem Auftrag auf und bricht ab, wenn es fehlschlägt. Ersetze `<owner>` durch dein Konto bei GitHub:

   ```bash
   sudo tee /usr/local/bin/podkiln-runner-guard.sh > /dev/null <<'EOF'
   #!/bin/sh
   [ "$GITHUB_REPOSITORY $GITHUB_EVENT_NAME $GITHUB_REF" = "<owner>/podkiln push refs/heads/main" ] && exit
   echo "This runner only accepts pushes to main." >&2
   exit 1
   EOF
   sudo chmod 755 /usr/local/bin/podkiln-runner-guard.sh
   echo ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/podkiln-runner-guard.sh | sudo tee -a /opt/actions-runner/.env
   cd /opt/actions-runner && sudo ./svc.sh stop && sudo ./svc.sh start
   ```

5. **Einschalten.** Leg unter **Settings → Secrets and variables → Actions → Variables** die Variable `AUTO_DEPLOY` mit dem Wert `true` an. Bei jedem anderen Wert wird nichts installiert; die Tests laufen trotzdem. Jeder Push auf `main` legt außerdem das fertige Image unter `ghcr.io/<owner>/podkiln` ab, mit seiner Version und als `latest`. Dein Server braucht es nicht, denn er baut sein eigenes.

6. **Öffentliche Repositorys:** Verlange unter **Settings → Actions → General** eine Freigabe für alle externen Mitwirkenden. Sonst könnte ein Pull Request eigenen Code auf deinem Server ausführen. Lies die Workflow-Dateien eines Pull Requests, bevor du ihn freigibst.

## Sicherungen

Du brauchst drei Dinge: die Datenbank, `.env` und den Datenordner, in dem auch deine [Volumes](volumes.md) liegen. Ohne `PODKILN_SECRET_KEY` aus `.env` lassen sich gespeicherte Geheimnisse nicht mehr lesen.

```bash
docker compose exec -T db pg_dump -U podkiln podkiln > podkiln.sql
```

Den Ordner `models` kannst du weglassen, wenn du die Modelle wieder laden kannst. [Images](images.md) sind nicht in der Sicherung. Die aus Registrys lädt Podkiln wieder, selbst gebaute oder geladene musst du neu hinzufügen.

## Eine Sicherung einspielen

Nimm eine frische Installation mit derselben `.env` und lade die Datenbank, bevor Podkiln zum ersten Mal startet:

```bash
docker compose up -d --wait db
docker compose exec -T db psql -U podkiln podkiln < podkiln.sql
docker compose up -d --build
```

## Nach einem Neustart des Servers

Podkiln startet von selbst und holt die Pods zurück, die vorher liefen und [wieder starten](pods.md#nach-einem-neustart-des-servers) sollen. Alle anderen bleiben aus, bis du, eine App oder ein Aufruf ihrer Seite sie startet.
