# Images and registries

An image holds a program with everything it needs, and every container is made from one. When a pod starts, Podkiln downloads its image from a registry, unless it is already on the server. What no registry has, you build or load here.

## The list

**Images** shows every image Docker has on this machine, how large it is, and which pods and templates use it. Images of other programs are in the list as well, also the one of Podkiln itself.

You can delete an image once no pod and no template uses it. If it came from a registry, Podkiln downloads it again when a pod needs it. If you built or loaded it yourself, it is gone for good.

## Adding an image

**Add image** knows three sources:

| Source         | What happens                                                                |
| -------------- | --------------------------------------------------------------------------- |
| Git            | Podkiln fetches a repository and builds the image from its Dockerfile       |
| Files          | You send an archive, and Podkiln builds the image from the Dockerfile in it |
| Finished image | You send an image that was built elsewhere, as a file from `docker save`    |

Give the image a name with a tag, for example `my-tool:1`, and enter the same name in the [template](templates.md). If you build again under the same name, a pod uses the new image from its next start on.

## From a Git repository

Enter the address with `https://`. A branch, a tag or a folder can follow it:

| Address                                       | Builds from                        |
| --------------------------------------------- | ---------------------------------- |
| `https://github.com/name/tool.git`            | the main branch                    |
| `https://github.com/name/tool.git#dev`        | the branch `dev`                   |
| `https://github.com/name/tool.git#dev:docker` | the folder `docker` of this branch |

For a private repository, put a token in front of the host name: `https://<token>@github.com/name/tool.git`. Podkiln uses it only for this build. It does not store it and leaves it out of the log. If a password contains `@` or `/`, write `%40` and `%2F` instead.

## From files

Pack the folder with the Dockerfile and send the archive. The files have to be at its top level, not inside another folder:

```bash
tar czf tool.tgz -C folder .
```

A finished image comes out of Docker on another machine like this:

```bash
docker save my-tool:1 -o my-tool.tar
```

## Following a build

**Show log** next to a build shows what it writes, also while it runs. The cross cancels a running build and takes a finished one off the list. The list keeps the last ten finished builds and is empty after a restart of Podkiln; the images stay.

## Private images

Public images need no sign-in. For private ones, create one under **Settings → Registries**:

| Field                    | Example for GitHub                                                 |
| ------------------------ | ------------------------------------------------------------------ |
| Registry                 | `ghcr.io`, the start of the image name; `docker.io` for Docker Hub |
| User name                | your account on GitHub                                             |
| Password or access token | a token of the type _classic_ that may only do `read:packages`     |

Podkiln asks the registry before it saves the sign-in, so a wrong password shows at once. It stores the password encrypted, never shows it again and sends it only to this registry. Builds use the sign-ins too, for the images a Dockerfile starts from.

## Over the API

With a [key for everything](api.md#3-the-control-api), programs can do the same, for example after every change of your code:

```bash
export ADMIN=http://<machine>:7070/api/admin

# Build from Git; the answer holds the id of the build
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"image":"my-tool:2","git":"https://github.com/name/tool.git#main"}' $ADMIN/images/builds

# Build from an archive
curl -T tool.tgz -X POST -H "Authorization: Bearer $KEY" \
  "$ADMIN/images/builds/files?image=my-tool:2"

# Load a finished image
curl -T my-tool.tar -X POST -H "Authorization: Bearer $KEY" $ADMIN/images/import

# Follow a build until its end
curl -N -H "Authorization: Bearer $KEY" $ADMIN/images/builds/<id>/log
```

A build answers at once with `running`. `GET /images` tells later whether it is `done` or `failed`, and why.
