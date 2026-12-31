# Memory and rules

Podkiln knows how much memory each pod needs and starts one only when it fits. If it does not fit, a rule decides.

## What pods can have

On a machine with shared memory, CPU and GPU use the same memory. Podkiln counts:

```
memory of the machine
- what the system itself uses
- the reserve (8 GB by default)
= memory for all pods together
```

With a graphics card of its own, the memory of the card counts. How much a single pod needs is explained in [Memory needed](pods.md#memory-needed). A running pod keeps its whole planned amount, even while it uses less. Otherwise two pods could grow at the same time and take the memory from each other.

A pod that needs more than all pods together can have does not start. The error is `insufficient_total_memory`.

## The three rules

They apply when an app wants to start a pod and the memory is short. Set the rule for everything in the settings, or per app. The rule in the settings also applies when somebody [opens the page](pods.md#opening-its-web-page) of a pod that is off, and when pods come back after a restart of the server.

| Rule                      | What happens                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Stop unused pods only** | Stops pods that do nothing and have been unused for their time limit. If that is not enough, the start waits. |
| **Always ask**            | You decide every time.                                                                                        |
| **Always switch**         | Stops other pods, even if they work right now. Their current work is lost.                                    |

With **Stop unused pods only**, an app that changes its model does not have to wait for its own old pod: that one may stop at once if it is not working and no other app has selected it.

## What always applies

- A **protected** pod is never stopped by an app, whatever the rule says.
- If you start a pod yourself and it does not fit, Podkiln always asks. Only then may protected pods be in the proposal.
- Podkiln chooses the pods that hurt least: first avoiding protected pods, then avoiding pods that work, then as few pods as possible, then the ones unused for the longest time.
- If the image of the new pod still has to be downloaded, that happens first. Until then the other pods keep running.

## When Podkiln asks

The question shows what is missing and which pods would stop. You can choose others; the chip shows at once whether it is enough. **Stop and start** agrees, **Decline** drops the start.

A question expires after 5 minutes, and nothing stops. To notice it without the dashboard, enter an address in the settings that Podkiln notifies, see [Webhook](api.md#webhook).

## When a start has to wait

It waits until enough memory is free. A pod started by hand or by the API gives up after 15 minutes, a request to the address of an app after 240 seconds. You can change both in the [settings](settings.md#waiting-times) and withdraw a waiting start at the pod.

## Three examples

The machine has 100 GB for pods. The app _Storyteller_ runs a language model with 70 GB, and _Image Studio_ wants to start with 40 GB. 30 GB are free, so 10 GB are missing.

1. **Stop unused pods only**, and Storyteller was used 3 minutes ago with a limit of 10 minutes: Image Studio waits. If nobody uses Storyteller for another 7 minutes, it stops and Image Studio starts.
2. **Always ask**: you see the question and decide.
3. The pod of Storyteller is **protected**: Image Studio waits until you stop the pod or the start expires.
