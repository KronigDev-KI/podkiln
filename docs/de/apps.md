# Apps

Eine App gibt einem deiner Programme eine feste Adresse. Dahinter kannst du zwischen Pods wechseln, ohne dass das Programm etwas davon merkt.

## Eine App anlegen

**Apps → Neue App** fragt nach:

| Feld                                 | Bedeutung                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| Name                                 | Steht in der Oberfläche und in der Aktivität                                  |
| Kurzname                             | Kleinbuchstaben, Ziffern und Bindestriche. Die [API](api.md) benutzt ihn.     |
| Modelle, die diese App benutzen darf | Die Pods, zwischen denen sie wechseln kann                                    |
| Beginnen mit                         | Der Pod, mit dem sie beginnt                                                  |
| Bei Speichermangel                   | Ihre eigene [Regel](memory.md#die-drei-regeln) oder die aus den Einstellungen |
| Bei der ersten Anfrage starten       | Standardmäßig an. Ist es aus, startest nur du oder die API ihre Pods.         |

## Die Adresse

**Adresse kopieren** liefert etwas wie `http://gpu.lan:7070/e/<Geheimnis>`. Trag sie in deinem Programm dort ein, wo es nach der Serveradresse fragt. Alles, was dahinter steht, geht unverändert an den gewählten Pod, auch Streaming und WebSockets.

| Programm im Pod | Dein Programm fragt nach            | Eintragen                |
| --------------- | ----------------------------------- | ------------------------ |
| KoboldCpp       | Adresse von KoboldCpp oder KoboldAI | die Adresse, wie sie ist |
| KoboldCpp       | OpenAI-kompatible Adresse           | die Adresse und `/v1`    |
| ComfyUI         | Adresse von ComfyUI                 | die Adresse, wie sie ist |

> Wer die Adresse kennt, kann die App benutzen. Behandle sie wie ein Passwort. **Adresse ersetzen** erzeugt eine neue, und die alte funktioniert sofort nicht mehr.

Für die Webseite eines Programms nimmst du stattdessen **Öffnen** am Pod. Seiten, die über die Adresse einer App geöffnet werden, laufen eingeschränkt, damit sie nicht an die Oberfläche von Podkiln kommen.

## Start bei Bedarf

Ist der gewählte Pod aus, startet ihn die erste Anfrage und wartet, bis das Modell geladen ist. Die Grenze liegt bei 240 Sekunden und lässt sich in den [Einstellungen](settings.md#wartezeiten) ändern. Danach bekommt das Programm den Fehler `503` und die Zeit, nach der es wieder fragen darf. Der Start selbst läuft weiter.

Stell das Zeitlimit deines Programms höher ein, als das Modell zum Laden braucht, oder lass es die Anfrage wiederholen.

Fragen nach dem Zustand, etwa nach dem Modellnamen von KoboldCpp, starten keinen Pod. Ein Programm, das nur die Verbindung prüft, weckt also nichts auf.

## Das Modell wechseln

Wähle im Feld **Modell** der App einen anderen Pod. Podkiln startet ihn und führt die Adresse dorthin. Passen beide nicht zusammen in den Speicher, stoppt der alte Pod, sofern ihn keine andere App gewählt hat und er nicht geschützt ist.

Dein Programm kann das auch selbst, über die [API](api.md#3-die-steuer-api).

## Eine App löschen

Ihre Adresse funktioniert dann nicht mehr. Die Pods bleiben.
