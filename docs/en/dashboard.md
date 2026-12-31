# The dashboard

## Overview

The big number is the memory a new pod can still have. Below it, the chip shows the whole machine: each cell stands for the same amount of memory, usually 1 GB, and has the colour of the pod that uses it. Pale cells belong to the system and the reserve. Click a coloured area to open that pod.

Next to it you see the load, temperature, power and disk space, with a chart for one hour, 24 hours or 30 days. Further down are the running pods, your apps, and the latest events. **Open** next to a pod leads to the web page of its program, where there is little room it is the arrow.

## States of a pod

| State    | Meaning                                                                           |
| -------- | --------------------------------------------------------------------------------- |
| Off      | Not running and not using memory                                                  |
| Waiting  | Shall start, but there is not enough memory yet, or its image is being downloaded |
| Starting | The container runs and the model is being loaded                                  |
| Ready    | Answers requests, but has nothing to do                                           |
| Working  | Is handling a request right now                                                   |
| Stopping | Is shutting down                                                                  |
| Error    | Did not start or stopped by itself. The reason is written below it.               |

## Details of a pod

Click the name of a pod. The panel shows its **Details**, its **Logs**, a [**Console**](pods.md#running-commands) for commands and its **Environment**, which means its own variables. **Open** leads to the web page of the program, if it has one. It is also there for a pod that is off, if opening the page starts it. The menu with the three dots offers **Take over template changes** and **Delete**; both need a stopped pod.

## Search

`Ctrl K` (on a Mac `⌘ K`) opens the search from anywhere. Choose a pod to start it, or a page to open it. With text in the field it also finds pages of this wiki.

## Questions

When a start needs memory that others use, Podkiln may ask you which pods stop. The question appears at the top of every page. [Memory and rules](memory.md#when-podkiln-asks) explains it.

## Activity

**Activity** lists every start, stop and failure, with who caused it and why, and when somebody ran a command in a pod. Entries stay for one year.

## On a phone

The menu moves to the bottom. **More** opens the search, which leads to all other pages.
