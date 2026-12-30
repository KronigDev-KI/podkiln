# Security

## Reporting a problem

Please do not open a public issue. Use **Security → Report a vulnerability** in this repository, so that only the maintainers see it. Describe what an attacker could do and how to reproduce it. Only the latest version receives fixes.

## What Podkiln protects

- The dashboard and API require a sign-in or a key. The first setup needs a code from the container log.
- Passwords are stored as Argon2id hashes, keys as hashes. Secret variables are encrypted; their key is in `.env`, not in the database.
- Pods have no open ports of their own. Podkiln checks every access from outside.
- Pods mount only folders below the allowed roots, are never privileged and never receive the Docker socket.
- Importing a template shows its image, folders and devices before anything is saved.

## What you have to know

- **Podkiln has access to Docker, which equals root on the machine.** Protect its password accordingly and do not open its ports to the internet. Use a VPN from outside.
- Container images are programs by strangers. A pod can read and change the folders you give it, and it can reach your network, the internet and other running pods.
- The address of an app contains its secret. Whoever knows it can use the app.
- Without [HTTPS](docs/en/https.md), others in the same network can read along.
- `compose.demo.yml` contains public passwords. It is only for trying things out.
