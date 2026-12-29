# HTTPS

In a home network Podkiln runs over plain HTTP. If others share the network, encrypt it. The included setup puts [Caddy](https://caddyserver.com) in front of the dashboard, the API and the pod ports. Caddy makes its own certificates, so you need neither a domain nor access from the internet.

## Switching it on

1. Add the name or address you open in the browser to `.env`, and both files, so that every later command uses them:

   ```
   PODKILN_HOST=gpu.lan
   COMPOSE_FILE=docker-compose.yml:compose.https.yml
   ```

   If you have a `docker-compose.override.yml`, add it as well with another `:`.

2. Start Podkiln:

   ```bash
   docker compose up -d --build
   ```

3. Open `https://gpu.lan`. The browser warns until the device trusts Caddy's certificate.

Plain HTTP is closed from then on.

## Trusting the certificate

Fetch the certificate and add it to the trusted authorities of your devices:

```bash
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .
```

Programs that use an app address need the `https://` address and must trust the certificate too. How to do that depends on the program. For Node.js, for example, set `NODE_EXTRA_CA_CERTS` to the path of the file.

## Another port

To use another port than 443, set `PODKILN_HTTPS_PORT` in `.env`.
