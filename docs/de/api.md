# Die API benutzen

Es gibt drei Wege, Podkiln aus eigenen Programmen zu benutzen. Für die meisten reicht der erste.

Diese Seite erklärt das Zusammenspiel. Jeden einzelnen Aufruf mit Feldern, Antworten und Fehlern findest du in der Oberfläche unter **API**, wo du ihn auch ausprobieren kannst. `/api/openapi.json` beschreibt dasselbe für Werkzeuge.

Willst du die API einer anderen Person oder einer KI geben, nimm dort **Als Datei speichern**. Die Datei erklärt alles in einem Text, für den ganzen Server oder für eine App. Für eine App kannst du Zugangsdaten mitgeben: ihre Adresse und einen neuen Schlüssel nur für sie.

## 1. Die Adresse einer App

Für Programme, die nur eine Basisadresse kennen. Leg eine [App](apps.md) an, wähle ihre Pods und kopiere ihre Adresse:

```
http://<Rechner>:7070/e/<Geheimnis>
```

Alles, was dahinter steht, geht unverändert an den gewählten Pod, auch Streaming und WebSockets. KoboldCpp antwortet zum Beispiel unter `/e/<Geheimnis>/api/v1/generate`.

- Das Geheimnis ersetzt ein Passwort. Du kannst es in der Oberfläche erneuern, und Podkiln schreibt es nicht in sein Log.
- Ist der Pod aus, startet ihn die Anfrage und wartet bis zu 240 Sekunden. Danach kommt `503` mit `Retry-After`. Stell das Zeitlimit deines Programms passend ein oder wiederhole die Anfrage.
- Fragen nach dem Zustand, etwa nach dem Modellnamen von KoboldCpp, starten nie einen Pod.

## 2. Der Port eines Pods

Für Webseiten wie die von ComfyUI. Jeder Pod mit Webseite hat einen eigenen Port. Er akzeptiert den Browser, der in der Oberfläche angemeldet ist, oder einen API-Schlüssel als `Authorization: Bearer <Schlüssel>`. Mit **Seite ohne Podkiln-Anmeldung** im Formular des Pods verlangt er keins von beidem.

Ist der Pod aus, startet ihn nur ein Mensch, der die Seite im Browser aufruft, und auch das nur, wenn der Pod es [erlaubt](pods.md#die-webseite-des-pods-öffnen). Ein Programm bekommt `503` mit `pod_asleep`. Um einen Pod aus einem Programm zu starten, nimmst du die Adresse einer App oder die Steuer-API.

## 3. Die Steuer-API

Für Programme, die das Modell selbst auswählen. Leg unter **Einstellungen → API-Schlüssel** einen Schlüssel an. Ein Schlüssel für eine App sieht nur diese App; die Pods der anderen erscheinen als belegter Speicher ohne Namen. Ein Schlüssel für alles darf auch Templates, Pods, Volumes, Images und Modelle verwalten.

```bash
export PODKILN=http://<Rechner>:7070/api/v1
export KEY=<Schlüssel>

# Was steht der App zur Auswahl, und was ist gewählt?
curl -H "Authorization: Bearer $KEY" $PODKILN/apps/storyteller

# Zu einem anderen Modell wechseln, per Name oder ID
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"pod":"Ember 24B"}' $PODKILN/apps/storyteller/activate

# Den Start mit der ID aus der Antwort verfolgen
curl -H "Authorization: Bearer $KEY" $PODKILN/requests/<ID>

# Fertig: Andere dürfen den Speicher jetzt haben
curl -X POST -H "Authorization: Bearer $KEY" $PODKILN/apps/storyteller/release
```

Ein Start kann Minuten dauern. **activate** antwortet deshalb sofort mit einer Anfrage, die du verfolgst.

## Zustände einer Anfrage

| Zustand                          | Bedeutung                                                               |
| -------------------------------- | ----------------------------------------------------------------------- |
| `waiting`                        | Noch nicht genug freier Speicher; `blockedBy` sagt, wie viel belegt ist |
| `needs_confirmation`             | Der Besitzer muss in der Oberfläche zustimmen                           |
| `starting`                       | Der Pod startet. Ab jetzt führt die App zu ihm.                         |
| `ready`                          | Der Pod antwortet                                                       |
| `failed`, `cancelled`, `expired` | Vorbei; der Grund steht in `error`                                      |

`GET /events` schickt alle Änderungen als Ereignisstrom, du musst also nicht ständig nachfragen. `GET /memory` sagt, wie viel frei ist.

## Fehler

Fehler haben einen festen `code`. Die `message` ist für Menschen gedacht und kann sich ändern. Alle Codes stehen unter [Hilfe bei Problemen](troubleshooting.md#alle-fehlercodes).

```json
{ "error": { "code": "pod_not_allowed", "message": "This app may not use that pod" } }
```

Warte, bevor du eine Anfrage nach `429` oder `503` wiederholst. Bei `503` einer App-Adresse nennt der Header `Retry-After` die Sekunden.

## Webhook

Mit einer Adresse in den Einstellungen meldet Podkiln, wenn es deine Entscheidung braucht. Die Nachricht enthält Namen, aber keine Adressen oder Schlüssel.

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
