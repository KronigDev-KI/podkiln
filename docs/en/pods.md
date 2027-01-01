# Pods

A pod is a program from a template with its own settings, for example KoboldCpp with one certain model.

## Creating a pod

Choose **Create pod** on a template, or **Pods → New pod**. Give it a name, choose its models, and change variables if this pod needs other values than the template.

To make a pod directly for an app, open the app and choose **New pod** there. The app may use it at once.

## Starting and stopping

**Start** and **Stop** are next to every pod. If the image is not on the server yet, Podkiln downloads it first; the progress is shown at the pod. If the memory is not enough, Podkiln asks which pods stop, see [Memory and rules](memory.md#when-podkiln-asks).

A pod that works right now stops only after you confirm it, because its current work is lost.

Pods also start by themselves when a request arrives at the address of an [app](apps.md#start-on-demand), or when somebody opens their [web page](#opening-its-web-page).

## Memory needed

| Shown as    | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| estimated   | Value of the template plus the size of the models and 8 %                |
| measured    | Highest use Podkiln has seen while this pod was running alone and worked |
| set by hand | Your own value. It always wins.                                          |

Leave it on automatic at first. Podkiln learns from every run. After another pod stopped, it waits 30 seconds with measuring until that memory is free. Set it by hand if a program takes more memory later than Podkiln could see.

## When memory is short

| Setting                     | Effect                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| Protect this pod            | Apps can never stop it. You still can.                                                     |
| Counts as unused after      | 10 minutes by default. From then on other pods may take its memory. The maximum is 7 days. |
| Stop on its own when unused | Off by default. Frees the memory even if nobody else needs it.                             |

These settings and the name can be changed while the pod runs.

## Keeping a pod running

A pod runs until somebody stops it or another pod needs its memory. To keep it running for as long as possible, there are two ways:

- **Protect this pod.** Then no app can stop it. An app with several pods cannot switch away from a protected one by itself either, if both do not fit at the same time.
- **Counts as unused after 10080 minutes** (7 days). Other apps then only get the memory after a week without use. The app of this pod can still switch between its own pods.

## After a restart of the server

A restart of the server ends all pods. With **Start again after a restart of the server** in the form of the pod, it comes back by itself if it was running before. A pod that was off stays off, no matter whether you stopped it or it made room for another one. So does a pod that broke by itself more than a minute before. If not all of them fit, the [usual rule](memory.md#the-three-rules) decides.

Without this setting, the first request to the app or the next visit to the page starts the pod.

## Changing models and variables

Stop the pod first, then choose **Edit**. The pod is a copy of its template; [Changing a template](templates.md#changing-a-template) explains how to bring changes over.

## Keeping files

What a program saves in its container is lost when the pod stops. To keep it, choose a [volume](volumes.md) in the form of the pod.

## Logs

The tab **Logs** in the details shows what the program writes. When a start fails, the log stays until the next start, so you can read the reason. If the pod has [several containers](templates.md#more-containers), choose above the log which one you want to see.

## Running commands

The tab **Console** runs commands in the running pod, for example `ls /data`. The output appears once a command has ended.

- Every command gets a new shell. `cd` therefore only lasts for one line: `cd /data && ls`.
- Programs that ask for input do not work.
- After a minute Podkiln stops waiting. The command goes on in the container.
- The image has to contain `/bin/sh`. Very small images sometimes leave it out.
- What a command changes outside of folders and volumes is gone when the pod stops.

A program can do the same with a [key for everything](api.md#3-the-control-api). The answer comes when the command has ended, with its output and `exitCode`:

```bash
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"command":["ls","-la","/data"]}' http://<machine>:7070/api/admin/pods/<id>/exec
```

## Opening its web page

If the template says that the first port has a web page, the pod gets its own port on the server, and **Open** leads there. The button is next to the pod in the list and in the overview, and in its details. Under **Start and access** in the form of the pod you decide how the page behaves, also while the pod runs:

| Setting                         | Effect                                                                                                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening the page starts the pod | On by default. A waiting page appears until the pod is ready, then the program. If it is off, the page only says that the pod is not running.                                     |
| Page without the Podkiln login  | Off by default. The page then works for the browser that is signed in to Podkiln, or with an API key. If it is on, everyone who reaches the address gets straight to the program. |

Only a person who opens the page in a browser starts the pod. Requests of programs and a page that was left open do not: if you stop the pod while somebody waits for it, the waiting page says so and offers to start it again. If the memory is short, the [rule in the settings](memory.md#the-three-rules) applies.

> Without the Podkiln login, everyone in your network can use the program and, if a visit starts it, also start the pod. Unused pods may stop for that. A visitor who is not signed in to Podkiln never stops a pod that works, even with the rule **Always switch**. Choose this only for programs that have a login of their own.

## Deleting a pod

Stop it, then choose **Delete** in the menu of its details. Its volumes and the files in its folders stay on the server.
