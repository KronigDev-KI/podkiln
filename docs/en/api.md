# Using the API

There are three ways to use Podkiln from your own programs. For most of them the first one is enough.

This page explains how things work together. Every single call with its fields, answers and errors is in the dashboard under **API**, where you can also try it. `/api/openapi.json` describes the same for tools.

To hand the API to another person or an AI, use **Save as file** there. The file explains everything in one text, for the whole server or for one app. For an app you can include access: its address and a new key only for it.

## 1. The address of an app

For programs that only know a base address. Create an [app](apps.md), choose its pods and copy its address:

```
http://<machine>:7070/e/<secret>
```

Everything after it goes to the selected pod unchanged, including streaming and WebSockets. KoboldCpp, for example, answers at `/e/<secret>/api/v1/generate`.

- The secret replaces a password. You can replace it in the dashboard, and Podkiln keeps it out of its log.
- If the pod is off, the request starts it and waits up to 240 seconds. After that comes `503` with `Retry-After`. Set the time limit of your program accordingly, or repeat the request.
- Questions about the state, such as the model name of KoboldCpp, never start a pod.

## 2. The port of a pod

For web pages such as ComfyUI. Each pod with a web page has its own port. It accepts the browser that is signed in to the dashboard, or an API key as `Authorization: Bearer <key>`. With **Page without the Podkiln login** in the form of the pod, it asks for neither.

If the pod is off, only a person who opens the page in a browser starts it, and only if the pod [allows that](pods.md#opening-its-web-page). A program gets `503` with `pod_asleep`. To start a pod from a program, use the address of an app or the control API.

## 3. The control API

For programs that choose the model themselves. Create a key under **Settings → API keys**. A key for one app sees only this app; the pods of others appear as occupied memory without a name. A key for everything may also manage templates, pods, volumes, images and models.

```bash
export PODKILN=http://<machine>:7070/api/v1
export KEY=<key>

# What can the app choose from, and what is selected?
curl -H "Authorization: Bearer $KEY" $PODKILN/apps/storyteller

# Switch to another model, by name or id
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"pod":"Ember 24B"}' $PODKILN/apps/storyteller/activate

# Follow the start with the id from the answer
curl -H "Authorization: Bearer $KEY" $PODKILN/requests/<id>

# Finished: others may have the memory now
curl -X POST -H "Authorization: Bearer $KEY" $PODKILN/apps/storyteller/release
```

A start can take minutes. **Activate** therefore answers at once with a request that you follow.

## States of a request

| State                            | Meaning                                                          |
| -------------------------------- | ---------------------------------------------------------------- |
| `waiting`                        | Not enough free memory yet; `blockedBy` tells how much is in use |
| `needs_confirmation`             | The owner has to agree in the dashboard                          |
| `starting`                       | The pod is starting. From now on the app points to it.           |
| `ready`                          | The pod answers                                                  |
| `failed`, `cancelled`, `expired` | Over; `error` holds the reason                                   |

`GET /events` sends all changes as an event stream, so you do not have to ask again and again. `GET /memory` tells how much is free.

## Errors

Errors have a stable `code`. The `message` is for people and may change. All codes are listed in [Troubleshooting](troubleshooting.md#all-error-codes).

```json
{ "error": { "code": "pod_not_allowed", "message": "This app may not use that pod" } }
```

Wait before you repeat a request that failed with `429` or `503`. For `503` of an app address, the header `Retry-After` names the seconds.

## Webhook

With an address in the settings, Podkiln reports when it needs your decision. The message contains names, but no addresses or keys.

```json
{
  "event": "confirmation_needed",
  "requestId": "…",
  "pod": "Cinder 70B",
  "app": "Storyteller",
  "wouldStop": ["Image Studio"],
  "expiresAt": "2026-01-01T12:00:00.000Z"
}
```
