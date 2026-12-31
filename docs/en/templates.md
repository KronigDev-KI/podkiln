# Templates

A template describes how a program runs. A pod is made from it and keeps its own copy, so changing a template never changes a pod by surprise.

## Your first template

Podkiln comes without templates. **Templates → New template** needs three things:

1. the container image, for example `ghcr.io/name/tool:1.2`
2. the port on which the program listens
3. the memory it needs

For AI programs, also choose the GPU access, mount the folder `models`, and tick the kinds of models that a pod may choose. You find those under **Advanced**.

## All fields

| Field                        | Meaning                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Image                        | Needs a tag or digest, so a pod does not change unnoticed. It can also be one you [built or loaded yourself](images.md). |
| Program                      | Tells Podkiln how to see whether the program is ready and working, see [Programs](#programs)                             |
| Memory needed                | Without models. The size of the models is added.                                                                         |
| GPU access                   | None, AMD with Vulkan, AMD with ROCm, or NVIDIA                                                                          |
| Variables                    | Settings of the program, see [Variables](#variables)                                                                     |
| Ports                        | Apps are connected to the first port. With **Has a web page** on the first port, the pod gets its own port outside.      |
| Folders                      | What the program may use on the server, see [Folders](#folders)                                                          |
| Command                      | Replaces the command of the image, one field per argument                                                                |
| More containers              | Containers that run next to the program, such as a database, see [More containers](#more-containers)                     |
| Recognizing work             | The processor load from which the pod counts as working, see [Programs](#programs)                                       |
| Models the template can load | Kinds of models that a pod may choose                                                                                    |
| Path for the ready check     | For **Any program**: a path that answers once the program is ready                                                       |
| Give up starting after       | 600 seconds by default. Large models from a slow disk need more.                                                         |
| Time to shut down            | 15 seconds by default. After that the container is killed.                                                               |

## Example: KoboldCpp

An example for an AMD GPU with a text model. Look up the current version of the image and enter it instead of `<version>`.

| Field                        | Value                                                         |
| ---------------------------- | ------------------------------------------------------------- |
| Image                        | `koboldai/koboldcpp:<version>`                                |
| Program                      | KoboldCpp                                                     |
| GPU access                   | AMD, Vulkan                                                   |
| Port                         | `5001`, has a web page                                        |
| Folder                       | `models` on the server, `/models` in the container, read only |
| Models the template can load | Text                                                          |

Variables:

| Name               | Kind              | Value                                                                           |
| ------------------ | ----------------- | ------------------------------------------------------------------------------- |
| `KCPP_DONT_TUNNEL` | Text              | `true`                                                                          |
| `KCPP_ARGS`        | With placeholders | `--model '{{model.text.path}}' --usevulkan --gpulayers 999 --contextsize 16384` |

> The official KoboldCpp image opens a public tunnel to the internet by default. Without `KCPP_DONT_TUNNEL`, anyone could use the pod.

A larger context needs more memory. Raise **Memory needed** along with it.

## Variables

| Kind              | Use                                                                               |
| ----------------- | --------------------------------------------------------------------------------- |
| Text              | Handed over as it is                                                              |
| Secret            | Stored encrypted and never shown again. Exported templates contain only its name. |
| With placeholders | May contain the values below                                                      |

| Placeholder           | Value                                         |
| --------------------- | --------------------------------------------- |
| `{{pod.name}}`        | Name of the pod                               |
| `{{model.text.path}}` | Path of the chosen model inside the container |
| `{{model.text.name}}` | Name of the chosen model                      |

Instead of `text`, `image`, `vae`, `mmproj` and `other` work as well. A part between `{{#model.image}}` and `{{/model.image}}` is only kept when a model was chosen for that role. One template can therefore serve with and without an image model:

```
--model '{{model.text.path}}'{{#model.image}} --sdmodel '{{model.image.path}}'{{/model.image}}
```

The command of a template may use the same placeholders. A placeholder without a value makes the start fail, so put optional models into such a part.

## Folders

Host folders are relative to the data folder. `models` is the shared model folder, everything else is created when needed. Pods can only mount folders below the data folder or below `PODKILN_EXTRA_ROOTS`, see [Installation](install.md#settings-in-env).

Everything a program writes outside its folders and volumes is lost when the pod stops. The folders of a template are the same for all its pods; for files of a single pod, use a [volume](volumes.md).

## More containers

Some programs need another one next to them, for example a database. Under **Advanced** you can add up to eight containers, each with its own image, variables, folders and command.

- They start before the program. With **Port to wait for**, the program only starts once that port is open.
- All containers of a pod reach each other at `127.0.0.1`, as if they ran on one machine. Two of them can therefore not listen on the same port.
- **Memory needed** is meant for all of them together.
- They start and stop together. If one ends, the whole pod stops with an error, so containers that do one task and then end do not fit here.

An example for a database:

| Field            | Value                           |
| ---------------- | ------------------------------- |
| Name             | `db`                            |
| Image            | `postgres:<version>`            |
| Variables        | `POSTGRES_PASSWORD` as a secret |
| Port to wait for | `5432`                          |

The program then finds the database at `127.0.0.1:5432`. To keep its data, give the pod a [volume](volumes.md#using-a-volume-in-a-pod) and choose the container `db` for it.

## Programs

The field **Program** tells Podkiln how to see whether a pod is loaded and whether it works.

| Program     | Ready when                           | Working when                           |
| ----------- | ------------------------------------ | -------------------------------------- |
| KoboldCpp   | it reports a loaded model            | it writes or has requests in its queue |
| ComfyUI     | its page answers                     | jobs run or wait                       |
| Any program | the path for the ready check answers | a request through Podkiln is open      |

Without a path for the ready check, **Any program** counts as ready as soon as its start page answers.

If a pod itself sends a request through Podkiln, for example to a language model behind an app, it counts as working until the answer is complete.

Some programs also work without any request, for example a simulation. For them, enter a processor load under **Recognizing work**. From this share of all processors on, the pod counts as working. Begin with a low value and watch in the list whether the pod is shown as **Working** at the right times.

## Export and import

**Export** saves a template as a file without its secrets, and **Import** reads such a file. Before anything is saved, Podkiln shows the images, folders and devices. Import only what you trust.

## Changing a template

Existing pods keep their copy. To bring a change to a pod, stop it and choose **Take over template changes** in its menu. The variables of the pod itself stay as they are. The measured memory is forgotten, and the estimate applies again.
