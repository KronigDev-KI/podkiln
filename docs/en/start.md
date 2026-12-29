# Getting started

Podkiln runs AI programs on your own GPU machine. It starts them when they are needed, keeps track of the memory, and says which program has to stop when a new one does not fit.

## The five words you need

| Word         | Meaning                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------- |
| **Template** | Describes how a program runs: container image, variables, folders, memory. You can make many pods from one.          |
| **Model**    | A file with the weights of an AI model. All pods share one folder.                                                   |
| **Pod**      | A program from a template with its own settings, for example KoboldCpp with one certain model. It runs or it is off. |
| **App**      | A fixed address for one of your programs. Behind it you can switch between several pods.                             |
| **Rule**     | Decides what happens when the memory is not enough for another pod.                                                  |

## From nothing to a running model

1. **Get a model.** Open **Models → Download model**, enter a Hugging Face repository or a direct link, and choose a file. [Models](models.md) has the details.
2. **Create a template.** Open **Templates → New template**. You need the image, the port and the memory of the program. [Templates](templates.md) has a complete example for KoboldCpp.
3. **Create a pod.** Choose **Create pod** on the template, give it a name and select the model.
4. **Start it.** Choose **Start** next to the pod. The first start takes longer because the image has to be downloaded.
5. **Connect your program.** Open **Apps → New app**, tick the pod, save, and copy the address into your program. [Apps](apps.md) explains the rest.

After that you rarely need the dashboard. A request to the address of the app starts the pod if it is off.

## Where to go next

- What happens when two programs want the memory: [Memory and rules](memory.md)
- Switching models from your own program: [Using the API](api.md)
- Something does not work: [Troubleshooting](troubleshooting.md)
