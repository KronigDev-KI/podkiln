# Troubleshooting

## A pod does not start

The reason is written at the pod. If it is not enough, open the pod and its tab **Logs**; the log stays until the next start.

| What you see                                    | What to do                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The image could not be downloaded               | Check the name and version of the image. A private image needs a [sign-in](images.md#private-images). |
| It did not get ready in time                    | Large models need longer. Raise **Give up starting after** in the template and take the change over.  |
| It ended with an error                          | Read the log. Often the context is too large for the memory, or an argument is wrong.                 |
| It needs more memory than this machine can give | Use a smaller model or context, or lower the reserve in the settings.                                 |
| It waits and does not start                     | Other pods use the memory. See [When a start has to wait](memory.md#when-a-start-has-to-wait).        |

## A program gets no answer

| What you see                       | What to do                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `404` with `not_found`             | The address is wrong or was replaced. Copy it from the app again.                                        |
| `503` with `pod_starting`          | The model still loads. Raise the time limit of the program or **Programs wait at most** in the settings. |
| `503` with `awaiting_confirmation` | Podkiln waits for your decision in the dashboard.                                                        |
| `503` with `memory_busy`           | Other pods use the memory, and the rule does not allow stopping them.                                    |
| `503` with `pod_asleep`            | The pod is off, and the app does not start on the first request, or no pod is selected.                  |
| An error about the certificate     | The program does not trust the certificate, see [HTTPS](https.md#trusting-the-certificate).              |

## The server

| What you see                         | What to check                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Podkiln cannot reach Docker          | `DOCKER_GID` in `.env` must be the group of `/var/run/docker.sock`: `stat -c %g /var/run/docker.sock` |
| A pod reports a GPU permission error | `PODKILN_GPU_GROUPS` must match `getent group video render`                                           |
| Models cannot be saved               | The data folder must belong to user id 1000                                                           |
| ROCm does not start in a pod         | Look for `/dev/kfd` on the host, then read the log of the pod                                         |
| Less memory than expected            | [Processors with integrated AMD graphics](install.md#processors-with-integrated-amd-graphics)         |

The log of Podkiln itself shows more:

```bash
docker compose logs --tail 100 podkiln
```

## The password is forgotten

Delete the account on the server. Everything else stays: templates, pods, apps, models and keys. After the restart, the log shows a new setup code, and you can choose a new password.

```bash
docker compose exec db psql -U podkiln podkiln -c "delete from sessions; delete from admin;"
docker compose restart podkiln
docker compose logs --tail 20 podkiln | grep "Setup code"
```

## All error codes

Programs see these codes, the dashboard shows their meaning.

| Code                        | Status | Meaning                                                                                                              |
| --------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------- |
| `invalid_input`             | 400    | Some of the values are not valid.                                                                                    |
| `unknown_placeholder`       | 400    | A variable uses a placeholder that does not exist.                                                                   |
| `path_not_allowed`          | 400    | This folder is outside the folders pods may use.                                                                     |
| `not_a_model`               | 400    | There is no model file at this address.                                                                              |
| `not_an_image`              | 400    | There is no container image in this file.                                                                            |
| `unauthorized`              | 401    | Please sign in again.                                                                                                |
| `invalid_credentials`       | 401    | The password is wrong.                                                                                               |
| `invalid_setup_code`        | 401    | The code is wrong. You find the current one in the log.                                                              |
| `forbidden`                 | 403    | This is not allowed.                                                                                                 |
| `bad_origin`                | 403    | The request came from another website and was refused.                                                               |
| `pod_not_allowed`           | 403    | This app may not use that pod.                                                                                       |
| `not_found`                 | 404    | This no longer exists.                                                                                               |
| `pod_not_found`             | 404    | This pod no longer exists.                                                                                           |
| `app_not_found`             | 404    | This app no longer exists.                                                                                           |
| `template_not_found`        | 404    | The template of this pod was deleted.                                                                                |
| `request_not_found`         | 404    | This request no longer exists.                                                                                       |
| `model_not_found`           | 404    | The file of this model no longer exists.                                                                             |
| `volume_not_found`          | 404    | This volume no longer exists.                                                                                        |
| `download_not_found`        | 404    | This download no longer exists.                                                                                      |
| `image_not_found`           | 404    | This image no longer exists.                                                                                         |
| `build_not_found`           | 404    | This build no longer exists.                                                                                         |
| `registry_not_found`        | 404    | This sign-in no longer exists.                                                                                       |
| `already_set_up`            | 409    | Podkiln is already set up. Please sign in.                                                                           |
| `conflict`                  | 409    | This changed in the meantime, or the name is already taken.                                                          |
| `needs_confirmation`        | 409    | Other pods have to stop first.                                                                                       |
| `pod_running`               | 409    | Stop the pod first.                                                                                                  |
| `model_in_use`              | 409    | A pod uses this model.                                                                                               |
| `model_exists`              | 409    | This model is already here or being downloaded.                                                                      |
| `volume_in_use`             | 409    | A pod uses this volume.                                                                                              |
| `image_in_use`              | 409    | A pod or a template uses this image.                                                                                 |
| `path_taken`                | 409    | The models are at this path. Choose another one for the volume.                                                      |
| `disk_full`                 | 409    | There is not enough free disk space.                                                                                 |
| `no_free_port`              | 409    | Every pod port is taken. Delete a pod or allow more ports.                                                           |
| `folder_not_available`      | 409    | A folder of this pod is not available on the server.                                                                 |
| `insufficient_total_memory` | 409    | The pod needs more memory than this machine can give.                                                                |
| `too_large`                 | 413    | The request is too large.                                                                                            |
| `rate_limited`              | 429    | Too many attempts. Wait a minute and try again.                                                                      |
| `internal`                  | 500    | Something went wrong. The server log has details.                                                                    |
| `image_pull_failed`         | 502    | The image could not be downloaded. Check its name and the connection. Private images need a sign-in in the settings. |
| `registry_refused`          | 502    | The registry refused the sign-in. Check the user name and the password.                                              |
| `source_unreachable`        | 502    | The source cannot be reached. Check the address and the connection.                                                  |
| `source_forbidden`          | 502    | The source refuses access. Check the address. Protected models need a token in the settings.                         |
| `source_not_found`          | 502    | There is nothing at this address.                                                                                    |
| `checksum_mismatch`         | 502    | The file arrived damaged. Try again.                                                                                 |
| `source_changed`            | 502    | The file at the source has changed. Remove this download and add it again.                                           |
| `gpu_not_found`             | 503    | The GPU was not found on the server.                                                                                 |
| `memory_busy`               | 503    | The memory is in use by other pods.                                                                                  |
| `awaiting_confirmation`     | 503    | The start waits for your confirmation.                                                                               |
| `pod_asleep`                | 503    | The pod is not running.                                                                                              |
| `pod_starting`              | 503    | The pod is still starting.                                                                                           |
| `pod_failed`                | 503    | The pod stopped with an error. Its log has details.                                                                  |
| `start_timeout`             | 503    | The pod did not get ready in time. Its log has details.                                                              |
| `cancelled`                 | 503    | The start was cancelled.                                                                                             |

## Asking for help

Open an [issue on GitHub](https://github.com/KronigDev-KI/podkiln/issues). Say what you did, what happened, and add the log. Remove addresses of apps and keys first.
