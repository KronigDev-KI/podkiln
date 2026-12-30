# Models

All models are in one folder that every pod can share. A model that five pods use is stored only once.

## Downloading a model

**Models → Download model** takes one of these addresses:

- a Hugging Face repository, such as `owner/name`
- a link to one file in such a repository
- any other direct link to a model file

Then choose the file and the kind of model. Podkiln suggests the kind from the name; correct it if it is wrong, because it decides the folder. Split GGUF files appear as one model and are loaded together.

Downloads run one after another. Large files load over eight connections at the same time, because many servers limit the speed of each one. They continue after a restart of Podkiln. If the source names a checksum, it is verified at the end. A failed download keeps what it has, and **Try again** continues it.

## Protected models

Most models need no account, and a token does not make downloads faster. But some repositories require an account. Accept their terms on Hugging Face, create an access token there, and store it under **Settings → Hugging Face**. Podkiln keeps it encrypted and sends it only to Hugging Face.

## Adding files by hand

Copy files into the folder `models` below the data folder, usually `/srv/podkiln/models`. They appear when you open **Models** or choose **Check folder**. These file types count as models: `gguf`, `safetensors`, `sft`, `ckpt`, `pt`, `pth`, `bin` and `onnx`. Split files only appear once all parts are there.

## Folders

The names follow ComfyUI, so it finds the models by itself when you mount the folder.

| Folder             | Content                                            |
| ------------------ | -------------------------------------------------- |
| `text`             | Language models                                    |
| `mmproj`           | Vision for language models                         |
| `checkpoints`      | Image models that contain everything               |
| `diffusion_models` | Image or video models without text encoder and VAE |
| `text_encoders`    | Text encoders such as T5 or CLIP                   |
| `vae`              | VAE                                                |
| `loras`            | LoRA                                               |
| `controlnet`       | ControlNet                                         |
| `clip_vision`      | CLIP Vision                                        |
| `upscale_models`   | Upscalers                                          |
| `embeddings`       | Embeddings                                         |

Subfolders and folders with other names work too.

## Which size fits

A model needs a little more memory than its file has. Podkiln counts 8 % on top, plus the memory of the template, which has to cover the context. The number in the pod form shows the result before you create the pod.

## Deleting models

The bin next to a model removes its files from the server. That is only possible while no pod uses it. If a file disappears while a pod still names it, the list shows **File is gone**.
