# Volumes

A volume is a folder on the server that belongs to no single pod. What a program saves there stays when its pod stops, gets a new image or is deleted. Everything else a program saves inside its container is gone when the pod stops.

## Creating a volume

Choose **Volumes → New volume** and give it a name, for example the one of the program. You can also create it in the form of a pod, which then uses it right away.

## Using a volume in a pod

Stop the pod and choose **Edit**. Under **Volumes**, choose **Use a volume** and enter the path at which the program expects its files. The documentation of an image usually names it, often as `VOLUME` or behind `-v`.

| Example    | Path in the container |
| ---------- | --------------------- |
| Open WebUI | `/app/backend/data`   |
| Gitea      | `/data`               |

- **Read-only** lets the program read the files but not change them.
- A pod can use several volumes, each at its own path.
- If the pod has [several containers](templates.md#more-containers), choose which one gets the volume.
- Several pods can use the same volume. Two programs that change the same files at the same time can damage them, so check whether they are made for that.
- Paths such as `/proc`, `/sys` and `/dev` belong to the system and are not possible.

## Volumes and the folders of a template

The [folders of a template](templates.md#folders) are the same for every pod made from it. A volume is chosen per pod. Use volumes when two pods from one template should not share their files.

If a volume has the same path as a folder of the template, the volume takes its place. The folder of the template and its files stay on the server untouched, and nothing is copied. Only the path of the shared models cannot be replaced.

## Size

The list shows how much each volume holds. Podkiln measures at most every 30 seconds. A dash means that the size could not be measured, or that measuring takes longer; look again a little later. A volume has no upper limit, it can grow until the disk is full.

## Renaming and deleting

A new name changes nothing for pods, because the folder on the server keeps the one it got at the start.

You can delete a volume once no pod uses it. **All its files are removed from the server, and this cannot be undone.** Deleting a pod never deletes its volumes.

## Where the files are

Every volume is a folder below `volumes` in the data folder, normally `/srv/podkiln/volumes`. The list shows the exact name. The files belong to the user the program runs as, often `root`. To look at or copy them on the server you may therefore need `sudo`.

Volumes are part of the data folder and belong in every [backup](updates.md#backups). Stop the pod before you copy a database.

## Over the API

With a [key for everything](api.md#3-the-control-api), you can create volumes and use them in pods. A new pod can get them right away in the field `volumes`.

```bash
export ADMIN=http://<machine>:7070/api/admin

# Create a volume; the answer holds its id
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Chat"}' $ADMIN/volumes

# Use it in a stopped pod. This replaces the whole list of the pod.
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"volumes":[{"volumeId":"<id>","container":"/data"}]}' $ADMIN/pods/<pod>/volumes

# All volumes with their size and pods
curl -H "Authorization: Bearer $KEY" $ADMIN/volumes
```

For another container of the pod, add its name to the entry, for example `"sidecar":"db"`.

`DELETE /volumes/<id>` removes a volume with all its files and answers `volume_in_use` as long as a pod uses it.
