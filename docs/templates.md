# Templates and models

A template describes how a program runs. A pod is made from it and keeps its own copy, so changing a template never changes a pod by surprise.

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

The command of a template may use the same placeholders.

## Folders

Host folders are relative to the data folder. `models` is the shared model folder, everything else is created when needed. Pods can only mount folders below the data folder or below `PODKILN_EXTRA_ROOTS`. Podkiln never starts privileged containers and never hands the Docker socket to a pod.

## Memory

A new pod starts with an estimate: the value of the template plus the size of its models. Once it has worked while running alone, Podkiln uses the measured peak instead. You can also set the value by hand.

## Models

**Models → Download model** takes a Hugging Face repository (`owner/name`), a file in it, or any direct link. Split GGUF files are loaded together. Downloads continue after a restart, and the checksum is verified when the source names one. For protected repositories, store a Hugging Face token in the settings. It is only ever sent to Hugging Face.

The folders follow ComfyUI: `checkpoints`, `loras`, `vae` and so on, plus `text` and `mmproj` for language models. Files that you copy into `models` yourself appear after **Check folder**.

## The included templates

**KoboldCpp (Vulkan).** Choose the models in the pod. Alternatively, put a download address into `KCPP_MODEL`; the file then belongs to that pod alone, and you set the memory by hand. More options go into `KCPP_ARGS`. Keep `KCPP_DONT_TUNNEL`: without it, the image opens a public tunnel, and anyone on the internet could use the pod. The program stays on the version it first downloaded until you delete `koboldcpp/koboldcpp` in the data folder.

**ComfyUI (ROCm).** Own nodes, their Python packages, workflows and results are kept in the data folder. More options go into `COMFYUI_ARGS`.

**Blank.** A start for your own.
