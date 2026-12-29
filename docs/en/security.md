# Security

## The most important point

Whoever controls Podkiln controls Docker, and with it the whole machine. Keep Podkiln in your home network or behind a VPN, and do not open its ports to the internet. Choose a long password.

## Who may do what

| Access                    | May do                                                                    |
| ------------------------- | ------------------------------------------------------------------------- |
| Password of the dashboard | Everything                                                                |
| API key for everything    | Everything in the API                                                     |
| API key for one app       | See and switch this app, see the free memory                              |
| Address of an app         | Use the selected pod and start it, if the app starts on the first request |

If an address or key got into the wrong hands, replace the address at the app or delete the key in the settings. Both work at once.

## What Podkiln protects

- Passwords and keys are stored only as hashes. Secret variables and the Hugging Face token are encrypted; the key for them is in `.env`, not in the database.
- After five failed sign-ins within a minute, Podkiln refuses further attempts for a while.
- Pods have no open ports of their own. Podkiln checks every access.
- Pods mount only allowed folders, are never privileged and never receive the Docker socket.
- Importing a template shows its image, folders and devices before anything is saved.

## What it cannot protect

- Container images are programs by strangers. A pod can read and change the folders you give it, and it can reach your network and the internet. Use images from sources you trust, and mount folders read-only where possible.
- Model files in the old formats `ckpt`, `pt`, `pth` and `bin` can contain program code. Prefer `gguf` and `safetensors`.
- Without [HTTPS](https.md), others in the same network can read along.
- Some programs open a way to the internet by themselves. The KoboldCpp image does so unless `KCPP_DONT_TUNNEL` is set, see [Templates](templates.md#example-koboldcpp).

## Reporting a problem

Please do not open a public issue. [SECURITY.md](../../SECURITY.md) explains how to report it privately.
