# Apps

An app gives one of your programs a fixed address. Behind it you can switch between pods, and the program does not notice.

## Creating an app

**Apps → New app** asks for:

| Field                      | Meaning                                                                 |
| -------------------------- | ----------------------------------------------------------------------- |
| Name                       | Shown in the dashboard and in the activity                              |
| Short name                 | Lower case letters, digits and hyphens. The [API](api.md) uses it.      |
| Models this app may use    | The pods it can switch between                                          |
| Start with                 | The pod it begins with                                                  |
| When memory is short       | Its own [rule](memory.md#the-three-rules), or the one from the settings |
| Start on the first request | On by default. Off means that only you or the API start its pods.       |

## The address

**Copy address** gives you something like `http://gpu.lan:7070/e/<secret>`. Enter it in your program where it asks for the server address. Everything after it goes to the selected pod unchanged, including streaming and WebSockets.

| Program in the pod | Your program asks for         | Enter                 |
| ------------------ | ----------------------------- | --------------------- |
| KoboldCpp          | KoboldCpp or KoboldAI address | the address as it is  |
| KoboldCpp          | OpenAI-compatible address     | the address and `/v1` |
| ComfyUI            | ComfyUI address               | the address as it is  |

> Whoever knows the address can use the app. Treat it like a password. **Replace address** creates a new one, and the old one stops working at once.

For the web page of a program, use **Open** at the pod instead. Pages opened through the address of an app run restricted, so that they cannot reach the dashboard.

## Start on demand

If the selected pod is off, the first request starts it and waits until the model is loaded. The limit is 240 seconds and can be changed in the [settings](settings.md#waiting-times). After that, the program receives error `503` with the time after which it may try again; the start itself continues.

Set the time limit of your program higher than the time the model needs to load, or let it repeat the request.

Questions about the state, such as the model name of KoboldCpp, do not start a pod. A program that only checks the connection therefore never wakes anything.

## Switching the model

Choose another pod in the field **Model** of the app. Podkiln starts it and leads the address there. If both do not fit into memory, the old pod stops, provided no other app has selected it and it is not protected.

Your program can do the same with the [API](api.md#3-the-control-api).

## Deleting an app

The address stops working. The pods stay.
