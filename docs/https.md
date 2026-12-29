# HTTPS

In a home network Podkiln runs over plain HTTP. If others share the network, encrypt it. The included setup puts [Caddy](https://caddyserver.com) in front of the dashboard, the API and the pod ports. Caddy makes its own certificates, so you need neither a domain nor access from the internet.

1. Add the name or address you open in the browser to `.env`:

   ```
   PODKILN_HOST=gpu.lan
   ```

2. Start with both files:

   ```bash
   docker compose -f docker-compose.yml -f compose.https.yml up -d --build
   ```

   If you have a `docker-compose.override.yml`, name it as well with another `-f`.

3. Open `https://gpu.lan`. The browser warns until the device trusts Caddy's certificate. Fetch it and add it to the trusted authorities of your devices:

   ```bash
   docker compose -f docker-compose.yml -f compose.https.yml cp \
     caddy:/data/caddy/pki/authorities/local/root.crt .
   ```

Plain HTTP is closed from then on. Programs that use an app address need the `https://` address and must trust the certificate too.

To set another port than 443, use `PODKILN_HTTPS_PORT`.
