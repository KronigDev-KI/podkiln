# Speicher und Regeln

Podkiln weiß, wie viel Speicher jeder Pod braucht, und startet ihn nur, wenn er passt. Passt er nicht, entscheidet eine Regel.

## Was Pods bekommen können

Bei gemeinsamem Speicher benutzen CPU und GPU denselben. Podkiln rechnet so:

```
Speicher des Rechners
- was das System selbst benutzt
- die Reserve (Standard: 8 GB)
= Speicher für alle Pods zusammen
```

Bei einer eigenen Grafikkarte zählt der Speicher der Karte. Wie viel ein einzelner Pod braucht, steht unter [Speicherbedarf](pods.md#speicherbedarf). Ein laufender Pod behält immer seine ganze eingeplante Menge, auch wenn er gerade weniger benutzt. Sonst könnten zwei Pods gleichzeitig wachsen und sich den Speicher wegnehmen.

Braucht ein Pod mehr, als alle Pods zusammen bekommen können, startet er nicht. Der Fehler heißt `insufficient_total_memory`.

## Die drei Regeln

Sie gelten, wenn eine App einen Pod starten will und der Speicher nicht reicht. Du legst die Regel in den Einstellungen für alles fest oder an einer App nur für sie. Die Regel aus den Einstellungen gilt auch, wenn jemand die [Seite](pods.md#die-webseite-des-pods-öffnen) eines Pods aufruft, der aus ist, und wenn Pods nach einem Neustart des Servers zurückkommen.

| Regel                           | Was passiert                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Nur unbenutzte Pods stoppen** | Stoppt Pods, die nichts tun und seit ihrer eingestellten Zeit unbenutzt sind. Reicht das nicht, wartet der Start. |
| **Immer nachfragen**            | Du entscheidest jedes Mal.                                                                                        |
| **Immer wechseln**              | Stoppt andere Pods, auch wenn sie gerade arbeiten. Deren laufende Arbeit geht verloren.                           |

Wechselt eine App bei **Nur unbenutzte Pods stoppen** ihr Modell, muss sie nicht auf ihren eigenen alten Pod warten: Er darf sofort stoppen, wenn er gerade nicht arbeitet und ihn keine andere App gewählt hat.

## Was immer gilt

- Einen **geschützten** Pod stoppt nie eine App, egal welche Regel gilt.
- Startest du selbst einen Pod und er passt nicht, fragt Podkiln immer nach. Nur dann können auch geschützte Pods im Vorschlag stehen.
- Podkiln sucht die Pods aus, bei denen es am wenigsten schadet: möglichst keine geschützten, dann möglichst keine arbeitenden, dann möglichst wenige, dann die am längsten unbenutzten.
- Muss das Image des neuen Pods noch geladen werden, passiert das zuerst. So lange laufen die anderen Pods weiter.

## Wenn Podkiln nachfragt

Die Frage zeigt, wie viel fehlt und welche Pods stoppen würden. Du kannst andere auswählen; der Chip zeigt sofort, ob es reicht. **Stoppen und starten** stimmt zu, **Ablehnen** verwirft den Start.

Nach 5 Minuten verfällt eine Rückfrage, und nichts stoppt. Damit du sie auch ohne offene Oberfläche bemerkst, kannst du in den Einstellungen eine Adresse eintragen, die Podkiln benachrichtigt, siehe [Webhook](api.md#webhook).

## Wenn ein Start warten muss

Er wartet, bis genug Speicher frei ist. Ein Start von Hand oder per API gibt nach 15 Minuten auf, eine Anfrage an die Adresse einer App nach 240 Sekunden. Beides kannst du in den [Einstellungen](settings.md#wartezeiten) ändern. Einen wartenden Start kannst du am Pod zurückziehen.

## Drei Beispiele

Der Rechner hat 100 GB für Pods. Bei der App _Storyteller_ läuft ein Sprachmodell mit 70 GB, und _Image Studio_ will mit 40 GB starten. Frei sind 30 GB, es fehlen also 10 GB.

1. **Nur unbenutzte Pods stoppen**, und Storyteller wurde vor 3 Minuten benutzt, bei einer Grenze von 10 Minuten: Image Studio wartet. Benutzt weitere 7 Minuten niemand Storyteller, stoppt dessen Pod und Image Studio startet.
2. **Immer nachfragen**: Du siehst die Frage und entscheidest.
3. Der Pod von Storyteller ist **geschützt**: Image Studio wartet, bis du den Pod stoppst oder der Start verfällt.
