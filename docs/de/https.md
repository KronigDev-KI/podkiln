# HTTPS

Im Heimnetz läuft Podkiln über einfaches HTTP. Benutzen noch andere das Netz, solltest du es verschlüsseln. Die mitgelieferte Einrichtung setzt [Caddy](https://caddyserver.com) vor die Oberfläche, die API und die Ports der Pods. Caddy erstellt seine Zertifikate selbst. Du brauchst also weder eine Domain noch Zugriff aus dem Internet.

## Einschalten

1. Trag in `.env` den Namen oder die Adresse ein, die du im Browser öffnest, und dazu beide Dateien, damit sie bei jedem späteren Befehl gelten:

   ```
   PODKILN_HOST=gpu.lan
   COMPOSE_FILE=docker-compose.yml:compose.https.yml
   ```

   Hast du eine `docker-compose.override.yml`, häng sie mit einem weiteren `:` an.

2. Starte Podkiln:

   ```bash
   docker compose up -d --build
   ```

3. Öffne `https://gpu.lan`. Der Browser warnt, bis das Gerät dem Zertifikat von Caddy vertraut.

Einfaches HTTP ist ab dann geschlossen.

## Dem Zertifikat vertrauen

Hol das Zertifikat und füge es auf deinen Geräten den vertrauenswürdigen Stellen hinzu:

```bash
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .
```

Programme, die eine App-Adresse benutzen, brauchen die Adresse mit `https://` und müssen dem Zertifikat ebenfalls vertrauen. Wie das geht, hängt vom Programm ab. Bei Node.js setzt du zum Beispiel `NODE_EXTRA_CA_CERTS` auf den Pfad der Datei.

## Ein anderer Port

Für einen anderen Port als 443 setzt du `PODKILN_HTTPS_PORT` in `.env`.
