# Pods

A pod is a program from a template with its own settings, for example KoboldCpp with one certain model.

## Creating a pod

Choose **Create pod** on a template, or **Pods → New pod**. Give it a name, choose its models, and change variables if this pod needs other values than the template.

To make a pod directly for an app, open the app and choose **New pod** there. The app may use it at once.

## Starting and stopping

**Start** and **Stop** are next to every pod. If the image is not on the server yet, Podkiln downloads it first; the progress is shown at the pod. If the memory is not enough, Podkiln asks which pods stop, see [Memory and rules](memory.md#when-podkiln-asks).

A pod that works right now stops only after you confirm it, because its current work is lost.

Pods also start by themselves when a request arrives at the address of an [app](apps.md#start-on-demand).

## Memory needed

| Shown as    | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| estimated   | Value of the template plus the size of the models and 8 %                |
| measured    | Highest use Podkiln has seen while this pod was running alone and worked |
| set by hand | Your own value. It always wins.                                          |

Leave it on automatic at first. Podkiln learns from every run. Set it by hand if a program takes more memory later than Podkiln could see.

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

After a restart of the server all pods are off. The first request to the app starts the pod again.

## Changing models and variables

Stop the pod first, then choose **Edit**. The pod is a copy of its template; [Changing a template](templates.md#changing-a-template) explains how to bring changes over.

## Keeping files

What a program saves in its container is lost when the pod stops. To keep it, choose a [volume](volumes.md) in the form of the pod.

## Logs

The tab **Logs** in the details shows what the program writes. When a start fails, the log stays until the next start, so you can read the reason.

## Opening its web page

If the template says that the first port has a web page, the pod gets its own port on the server, and **Open** leads there. The button is next to every running pod in the list and in the overview, and in the details of the pod. The page works for the browser that is signed in to Podkiln, or with an API key. Opening it does not start the pod.

## Deleting a pod

Stop it, then choose **Delete** in the menu of its details. Its volumes and the files in its folders stay on the server.
