# Security

## The most important point

Whoever controls Podkiln controls Docker, and with it the whole machine. Keep Podkiln in your home network or behind a VPN, and do not open its ports to the internet. Choose a long password.

## Who may do what

| Access                    | May do                                                                                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password of the dashboard | Everything                                                                                                                                                                                      |
| API key for everything    | Everything in the API                                                                                                                                                                           |
| API key for one app       | See and switch this app, see the free memory                                                                                                                                                    |
| Address of an app         | Use the selected pod and start it, if the app starts on the first request                                                                                                                       |
| Web page of a pod         | Use its program, for signed-in browsers and keys. [Without the Podkiln login](pods.md#opening-its-web-page), everyone who reaches the port may do that, and start the pod if a visit starts it. |

If an address or key got into the wrong hands, replace the address at the app or delete the key in the settings. Both work at once. Connections that are open already end within half a minute.

## What Podkiln protects

- Passwords and keys are stored only as hashes. Secret variables, the Hugging Face token and the passwords of registries are encrypted; the key for them is in `.env`, not in the database.
- After five failed sign-ins within a minute, Podkiln refuses further attempts from this device for a while.
- Pods have no open ports of their own. Podkiln checks every access, except for pages you opened yourself with **Page without the Podkiln login**.
- Pods mount only allowed folders, are never privileged and never receive the Docker socket. A folder inside another one that this or another pod may change is refused.
- To measure and delete volumes, Podkiln briefly starts a helper from its own image. It runs as root, but sees only the folder of the volumes and has no network.
- Importing a template shows its images, folders and devices before anything is saved.

## What it cannot protect

- Container images are programs by strangers. A pod can read and change the folders you give it, and it can reach your network, the internet and other running pods. The programs in those pods usually ask for no password. Use images from sources you trust, and mount folders read-only where possible.
- A build runs the commands of its Dockerfile on your machine, and they reach your network and the internet. Build only what you trust.
- Commands in the **Console** have the rights of the program and can show its secret variables. Only you and keys for everything can run them. **Activity** notes that there was a command, but not which one.
- Model files in the old formats `ckpt`, `pt`, `pth` and `bin` can contain program code. Prefer `gguf` and `safetensors`.
- Without [HTTPS](https.md), others in the same network can read along.
- Some programs open a way to the internet by themselves. The KoboldCpp image does so unless `KCPP_DONT_TUNNEL` is set, see [Templates](templates.md#example-koboldcpp).

## Reporting a problem

Please do not open a public issue. [SECURITY.md](../../SECURITY.md) explains how to report it privately.
