# Templates

Ein Template beschreibt, wie ein Programm läuft. Ein Pod entsteht daraus und behält seine eigene Kopie. Eine Änderung am Template ändert also nie überraschend einen Pod.

## Dein erstes Template

Podkiln bringt keine Templates mit. **Templates → Neues Template** braucht drei Angaben:

1. das Container-Image, zum Beispiel `ghcr.io/name/tool:1.2`
2. den Port, auf dem das Programm lauscht
3. den Speicher, den es braucht

Bei KI-Programmen wählst du außerdem den GPU-Zugriff, bindest den Ordner `models` ein und hakst an, welche Arten von Modellen ein Pod wählen darf. Letzteres findest du unter **Erweitert**.

## Alle Felder

| Feld                                 | Bedeutung                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image                                | Braucht einen Tag oder Digest, damit sich ein Pod nicht unbemerkt ändert. Es darf auch eines sein, das du [selbst gebaut oder geladen](images.md) hast. |
| Programm                             | Daran erkennt Podkiln, ob das Programm bereit ist und arbeitet, siehe [Programme](#programme)                                                           |
| Speicherbedarf                       | Ohne Modelle. Deren Größe kommt dazu.                                                                                                                   |
| GPU-Zugriff                          | Keiner, AMD mit Vulkan, AMD mit ROCm oder NVIDIA                                                                                                        |
| Variablen                            | Einstellungen des Programms, siehe [Variablen](#variablen)                                                                                              |
| Ports                                | Apps werden mit dem ersten Port verbunden. Ist beim ersten Port **Hat eine Webseite** angehakt, bekommt der Pod außen einen eigenen Port.               |
| Ordner                               | Was das Programm auf dem Server benutzen darf, siehe [Ordner](#ordner)                                                                                  |
| Befehl                               | Ersetzt den Befehl des Images, ein Feld pro Argument                                                                                                    |
| Weitere Container                    | Container, die neben dem Programm laufen, etwa eine Datenbank, siehe [Weitere Container](#weitere-container)                                            |
| Arbeit erkennen                      | Die Prozessorlast, ab der ein Pod als arbeitend gilt, siehe [Programme](#programme)                                                                     |
| Modelle, die das Template laden kann | Arten von Modellen, die ein Pod wählen darf                                                                                                             |
| Pfad für die Bereitschaftsprüfung    | Für **Beliebiges Programm**: ein Pfad, der antwortet, sobald das Programm bereit ist                                                                    |
| Start aufgeben nach                  | Standard sind 600 Sekunden. Große Modelle von einer langsamen Platte brauchen mehr.                                                                     |
| Zeit zum Beenden                     | Standard sind 15 Sekunden. Danach wird der Container hart gestoppt.                                                                                     |

## Beispiel: KoboldCpp

Ein Beispiel für eine AMD-GPU mit einem Textmodell. Schlag die aktuelle Version des Images nach und trag sie statt `<version>` ein.

| Feld                                 | Wert                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| Image                                | `koboldai/koboldcpp:<version>`                             |
| Programm                             | KoboldCpp                                                  |
| GPU-Zugriff                          | AMD, Vulkan                                                |
| Port                                 | `5001`, hat eine Webseite                                  |
| Ordner                               | `models` auf dem Server, `/models` im Container, nur lesen |
| Modelle, die das Template laden kann | Text                                                       |

Variablen:

| Name               | Art              | Wert                                                                            |
| ------------------ | ---------------- | ------------------------------------------------------------------------------- |
| `KCPP_DONT_TUNNEL` | Text             | `true`                                                                          |
| `KCPP_ARGS`        | Mit Platzhaltern | `--model '{{model.text.path}}' --usevulkan --gpulayers 999 --contextsize 16384` |

> Das offizielle Image von KoboldCpp öffnet von sich aus einen öffentlichen Tunnel ins Internet. Ohne `KCPP_DONT_TUNNEL` könnte jeder den Pod benutzen.

Ein größerer Kontext braucht mehr Speicher. Erhöhe dann auch den **Speicherbedarf**.

## Variablen

| Art              | Verwendung                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| Text             | Wird unverändert übergeben                                                                              |
| Geheim           | Wird verschlüsselt gespeichert und nie wieder angezeigt. Exportierte Templates enthalten nur den Namen. |
| Mit Platzhaltern | Darf die folgenden Werte enthalten                                                                      |

| Platzhalter           | Wert                                    |
| --------------------- | --------------------------------------- |
| `{{pod.name}}`        | Name des Pods                           |
| `{{model.text.path}}` | Pfad des gewählten Modells im Container |
| `{{model.text.name}}` | Name des gewählten Modells              |

Statt `text` gehen auch `image`, `vae`, `mmproj` und `other`. Ein Teil zwischen `{{#model.image}}` und `{{/model.image}}` bleibt nur stehen, wenn für diese Rolle ein Modell gewählt ist. So reicht ein Template für Pods mit und ohne Bildmodell:

```
--model '{{model.text.path}}'{{#model.image}} --sdmodel '{{model.image.path}}'{{/model.image}}
```

Dieselben Platzhalter gehen auch im Befehl eines Templates. Hat ein Platzhalter keinen Wert, schlägt der Start fehl. Setz optionale Modelle deshalb in einen solchen Teil.

## Ordner

Ordner auf dem Server gelten relativ zum Datenordner. `models` ist der gemeinsame Modellordner, alles andere wird bei Bedarf angelegt. Pods dürfen nur Ordner unterhalb des Datenordners oder unterhalb von `PODKILN_EXTRA_ROOTS` einbinden, siehe [Installation](install.md#einstellungen-in-env).

Was ein Programm außerhalb seiner Ordner und Volumes speichert, ist weg, sobald der Pod stoppt. Die Ordner eines Templates sind für alle Pods daraus gleich; für die Dateien eines einzelnen Pods nimmst du ein [Volume](volumes.md).

## Weitere Container

Manche Programme brauchen ein zweites neben sich, zum Beispiel eine Datenbank. Unter **Erweitert** kannst du bis zu acht Container hinzufügen, jeden mit eigenem Image, eigenen Variablen, Ordnern und eigenem Befehl.

- Sie starten vor dem Programm. Mit **Port, auf den gewartet wird** startet das Programm erst, wenn dieser Port offen ist.
- Alle Container eines Pods erreichen sich unter `127.0.0.1`, als liefen sie auf einem Rechner. Zwei davon können deshalb nicht auf demselben Port lauschen.
- Der **Speicherbedarf** gilt für alle zusammen.
- Sie starten und stoppen gemeinsam. Endet einer, stoppt der ganze Pod mit einem Fehler. Container, die nur eine Aufgabe erledigen und dann enden, passen hier also nicht.

Ein Beispiel für eine Datenbank:

| Feld                        | Wert                                  |
| --------------------------- | ------------------------------------- |
| Name                        | `db`                                  |
| Image                       | `postgres:<version>`                  |
| Variablen                   | `POSTGRES_PASSWORD` als geheimer Wert |
| Port, auf den gewartet wird | `5432`                                |

Das Programm findet die Datenbank dann unter `127.0.0.1:5432`. Damit ihre Daten erhalten bleiben, gibst du dem Pod ein [Volume](volumes.md#ein-volume-in-einem-pod-benutzen) und wählst dafür den Container `db`.

## Programme

Am Feld **Programm** erkennt Podkiln, ob ein Pod geladen ist und ob er arbeitet.

| Programm            | Bereit, wenn                                    | Arbeitet, wenn                                |
| ------------------- | ----------------------------------------------- | --------------------------------------------- |
| KoboldCpp           | es ein geladenes Modell meldet                  | es schreibt oder Anfragen in der Schlange hat |
| ComfyUI             | seine Seite antwortet                           | Aufträge laufen oder warten                   |
| Beliebiges Programm | der Pfad für die Bereitschaftsprüfung antwortet | eine Anfrage über Podkiln offen ist           |

Ohne Pfad für die Bereitschaftsprüfung gilt **Beliebiges Programm** als bereit, sobald seine Startseite antwortet.

Schickt ein Pod selbst eine Anfrage über Podkiln, zum Beispiel an ein Sprachmodell hinter einer App, gilt er als arbeitend, bis die Antwort vollständig ist.

Manche Programme arbeiten auch ganz ohne Anfrage, zum Beispiel eine Simulation. Für sie trägst du unter **Arbeit erkennen** eine Prozessorlast ein. Ab diesem Anteil an allen Prozessoren gilt der Pod als arbeitend. Fang mit einem niedrigen Wert an und schau in der Liste, ob der Pod zur richtigen Zeit **Arbeitet** anzeigt.

## Exportieren und importieren

**Exportieren** speichert ein Template als Datei ohne geheime Werte, **Importieren** liest eine solche Datei. Bevor etwas gespeichert wird, zeigt Podkiln Images, Ordner und Geräte an. Importiere nur, was du für vertrauenswürdig hältst.

## Ein Template ändern

Bestehende Pods behalten ihre Kopie. Soll ein Pod die Änderung bekommen, stoppe ihn und wähle in seinem Menü **Änderungen am Template übernehmen**. Die eigenen Variablen des Pods bleiben erhalten. Der gemessene Speicher wird verworfen, und es gilt wieder die Schätzung.
