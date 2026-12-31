# Settings

## Memory

| Setting                | Default               | Meaning                                                                                  |
| ---------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| When memory is short   | Stop unused pods only | Applies to apps without their own rule, see [the three rules](memory.md#the-three-rules) |
| Reserve for the system | 8 GB                  | Pods never get this memory. Raise it if other programs run on the machine.               |

## Waiting times

| Setting                      | Default     | Meaning                                                                                  |
| ---------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| Programs wait at most        | 240 seconds | How long a request to an app waits for its model. The maximum is one hour.               |
| A question expires after     | 5 minutes   | Then the start is dropped and nothing stops                                              |
| A start by API expires after | 15 minutes  | If no memory gets free until then. Also applies to starts by hand.                       |
| Notify an address            | off         | Podkiln sends a message there when it needs your decision, see [Webhook](api.md#webhook) |

## Hugging Face

An access token for models that require an account. Podkiln stores it encrypted, never shows it again and sends it only to Hugging Face.

## Registries

Sign-ins for private images. Podkiln stores the password encrypted, never shows it again and sends it only to its own registry. [Private images](images.md#private-images) explains what to enter.

## API keys

Programs use keys to call the [API](api.md).

- A key for **everything** can do what you can do in the dashboard. Give it only to programs that manage pods.
- A key for **one app** can see and switch only that app.

A key is shown once, right after it is created. **Last used** helps to find keys nobody needs any more. After deleting a key, programs that use it lose access at once.

## Account

There is one account, the owner. A new password signs out all other devices. A sign-in lasts 30 days.

If you forgot the password, see [Troubleshooting](troubleshooting.md#the-password-is-forgotten).

## Language

Podkiln follows the language of your browser at first. You can switch between German and English at the top of every page; the choice applies to this browser.
