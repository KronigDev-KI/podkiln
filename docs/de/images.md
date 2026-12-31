# Images und Registrys

Ein Image enthält ein Programm mit allem, was es braucht, und aus ihm entsteht jeder Container. Startet ein Pod, lädt Podkiln sein Image aus einer Registry, falls es noch nicht auf dem Server ist. Was in keiner Registry liegt, baust oder lädst du hier.

## Die Liste

**Images** zeigt alle Images, die Docker auf diesem Rechner hat, wie groß sie sind und welche Pods und Templates sie benutzen. Auch Images anderer Programme stehen in der Liste, sogar das von Podkiln selbst.

Löschen kannst du ein Image, sobald es kein Pod und kein Template mehr benutzt. Kam es aus einer Registry, lädt Podkiln es wieder, wenn ein Pod es braucht. Hast du es selbst gebaut oder geladen, ist es endgültig weg.

## Ein Image hinzufügen

**Image hinzufügen** kennt drei Quellen:

| Quelle         | Was passiert                                                                  |
| -------------- | ----------------------------------------------------------------------------- |
| Git            | Podkiln holt ein Repository und baut das Image aus dessen Dockerfile          |
| Dateien        | Du schickst ein Archiv, und Podkiln baut das Image aus dem Dockerfile darin   |
| Fertiges Image | Du schickst ein Image, das woanders gebaut wurde, als Datei von `docker save` |

Gib dem Image einen Namen mit Tag, zum Beispiel `my-tool:1`, und trag denselben Namen im [Template](templates.md) ein. Baust du später noch einmal unter demselben Namen, benutzt ein Pod das neue Image ab seinem nächsten Start.

## Aus einem Git-Repository

Gib die Adresse mit `https://` ein. Dahinter kann ein Branch, ein Tag oder ein Ordner stehen:

| Adresse                                       | Gebaut wird aus                     |
| --------------------------------------------- | ----------------------------------- |
| `https://github.com/name/tool.git`            | dem Haupt-Branch                    |
| `https://github.com/name/tool.git#dev`        | dem Branch `dev`                    |
| `https://github.com/name/tool.git#dev:docker` | dem Ordner `docker` dieses Branches |

Für ein privates Repository setzt du ein Token vor den Hostnamen: `https://<Token>@github.com/name/tool.git`. Podkiln benutzt es nur für diesen Build. Es wird nicht gespeichert und steht nicht im Log. Enthält ein Passwort `@` oder `/`, schreib dafür `%40` und `%2F`.

## Aus Dateien

Pack den Ordner mit dem Dockerfile und schick das Archiv. Die Dateien müssen darin ganz oben liegen, nicht in einem weiteren Ordner:

```bash
tar czf tool.tgz -C ordner .
```

Ein fertiges Image holst du auf einem anderen Rechner so aus Docker heraus:

```bash
docker save my-tool:1 -o my-tool.tar
```

## Einen Build verfolgen

**Log anzeigen** neben einem Build zeigt, was er schreibt, auch während er läuft. Das Kreuz bricht einen laufenden Build ab und nimmt einen beendeten von der Liste. Die Liste behält die letzten zehn beendeten Builds und ist nach einem Neustart von Podkiln leer; die Images bleiben.

## Private Images

Öffentliche Images brauchen keine Anmeldung. Für private legst du unter **Einstellungen → Registrys** eine an:

| Feld                        | Beispiel für GitHub                                                |
| --------------------------- | ------------------------------------------------------------------ |
| Registry                    | `ghcr.io`, der Anfang des Image-Namens; `docker.io` für Docker Hub |
| Benutzername                | dein Konto bei GitHub                                              |
| Passwort oder Zugriffstoken | ein Token vom Typ _classic_, das nur `read:packages` darf          |

Podkiln fragt die Registry, bevor es die Anmeldung speichert. Ein falsches Passwort fällt also sofort auf. Es speichert das Passwort verschlüsselt, zeigt es nie wieder an und schickt es nur an diese Registry. Auch Builds benutzen die Anmeldungen, und zwar für die Images, auf denen ein Dockerfile aufbaut.

## Über die API

Mit einem [Schlüssel für alles](api.md#3-die-steuer-api) können Programme dasselbe, zum Beispiel nach jeder Änderung an deinem Code:

```bash
export ADMIN=http://<Rechner>:7070/api/admin

# Aus Git bauen; die Id des Builds steht in der Antwort
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"image":"my-tool:2","git":"https://github.com/name/tool.git#main"}' $ADMIN/images/builds

# Aus einem Archiv bauen
curl -T tool.tgz -X POST -H "Authorization: Bearer $KEY" \
  "$ADMIN/images/builds/files?image=my-tool:2"

# Ein fertiges Image laden
curl -T my-tool.tar -X POST -H "Authorization: Bearer $KEY" $ADMIN/images/import

# Einen Build bis zu seinem Ende verfolgen
curl -N -H "Authorization: Bearer $KEY" $ADMIN/images/builds/<id>/log
```

Ein Build antwortet sofort mit `running`. Ob er `done` oder `failed` ist und warum, sagt später `GET /images`.
