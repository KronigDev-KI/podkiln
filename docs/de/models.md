# Modelle

Alle Modelle liegen in einem Ordner, den sich die Pods teilen. Auch wenn fünf Pods dasselbe Modell benutzen, liegt es nur einmal auf der Platte.

## Ein Modell laden

**Modelle → Modell laden** nimmt eine dieser Adressen:

- ein Repository auf Hugging Face, zum Beispiel `owner/name`
- einen Link auf eine Datei darin
- jeden anderen direkten Link auf eine Modelldatei

Danach wählst du die Datei und die Art des Modells. Podkiln schlägt die Art anhand des Namens vor. Korrigiere sie, wenn sie nicht stimmt, denn sie bestimmt den Ordner. Geteilte GGUF-Dateien erscheinen als ein Modell und werden zusammen geladen.

Downloads laufen nacheinander. Große Dateien laden über acht Verbindungen gleichzeitig, weil viele Server jede einzelne bremsen. Nach einem Neustart von Podkiln gehen sie weiter. Nennt die Quelle eine Prüfsumme, wird sie am Ende verglichen. Ein fehlgeschlagener Download behält, was schon da ist, und **Erneut versuchen** setzt ihn fort.

## Geschützte Modelle

Die meisten Modelle brauchen kein Konto, und ein Token macht Downloads nicht schneller. Manche Repositorys verlangen aber eines. Stimme ihren Bedingungen auf Hugging Face zu, erstelle dort ein Zugriffstoken und trag es unter **Einstellungen → Hugging Face** ein. Podkiln speichert es verschlüsselt und schickt es nur an Hugging Face.

## Dateien von Hand hinzufügen

Kopiere Dateien in den Ordner `models` unterhalb des Datenordners, normalerweise `/srv/podkiln/models`. Sie erscheinen, wenn du **Modelle** öffnest oder **Ordner prüfen** wählst. Als Modelle zählen diese Dateitypen: `gguf`, `safetensors`, `sft`, `ckpt`, `pt`, `pth`, `bin` und `onnx`. Geteilte Dateien erscheinen erst, wenn alle Teile da sind.

## Ordner

Die Namen richten sich nach ComfyUI. Es findet die Modelle deshalb von selbst, wenn du den Ordner einbindest.

| Ordner             | Inhalt                                            |
| ------------------ | ------------------------------------------------- |
| `text`             | Sprachmodelle                                     |
| `mmproj`           | Bilderkennung für Sprachmodelle                   |
| `checkpoints`      | Bildmodelle, die alles enthalten                  |
| `diffusion_models` | Bild- oder Videomodelle ohne Text-Encoder und VAE |
| `text_encoders`    | Text-Encoder wie T5 oder CLIP                     |
| `vae`              | VAE                                               |
| `loras`            | LoRA                                              |
| `controlnet`       | ControlNet                                        |
| `clip_vision`      | CLIP Vision                                       |
| `upscale_models`   | Upscaler                                          |
| `embeddings`       | Embeddings                                        |

Unterordner und Ordner mit anderen Namen gehen auch.

## Welche Größe passt

Ein Modell braucht etwas mehr Speicher, als seine Datei groß ist. Podkiln rechnet 8 % dazu und außerdem den Speicher des Templates, der für den Kontext reichen muss. Das Ergebnis siehst du beim Anlegen des Pods, noch bevor du speicherst.

## Modelle löschen

Der Papierkorb neben einem Modell entfernt seine Dateien vom Server. Das geht nur, solange kein Pod es benutzt. Verschwindet eine Datei, die ein Pod noch braucht, steht in der Liste **Datei fehlt**.
