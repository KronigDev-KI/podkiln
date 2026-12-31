# Volumes

Ein Volume ist ein Ordner auf dem Server, der zu keinem einzelnen Pod gehört. Was ein Programm dort speichert, bleibt erhalten, auch wenn der Pod stoppt, ein neues Image bekommt oder gelöscht wird. Alles andere, was ein Programm in seinem Container speichert, ist weg, sobald der Pod stoppt.

## Ein Volume anlegen

Wähle **Volumes → Neues Volume** und gib ihm einen Namen, zum Beispiel den des Programms. Du kannst es auch im Formular eines Pods anlegen, der es dann gleich benutzt.

## Ein Volume in einem Pod benutzen

Stoppe den Pod und wähle **Bearbeiten**. Unter **Volumes** wählst du **Volume einbinden** und gibst den Pfad ein, unter dem das Programm seine Dateien erwartet. Meist steht er in der Anleitung des Images, oft als `VOLUME` oder hinter `-v`.

| Beispiel   | Pfad im Container   |
| ---------- | ------------------- |
| Open WebUI | `/app/backend/data` |
| Gitea      | `/data`             |

- Mit **Nur lesen** kann das Programm die Dateien lesen, aber nicht ändern.
- Ein Pod kann mehrere Volumes benutzen, jedes unter einem eigenen Pfad.
- Hat der Pod [mehrere Container](templates.md#weitere-container), wählst du, welcher das Volume bekommt.
- Mehrere Pods können dasselbe Volume benutzen. Ändern zwei Programme gleichzeitig dieselben Dateien, können diese kaputtgehen. Prüfe vorher, ob die Programme dafür gemacht sind.
- Pfade wie `/proc`, `/sys` und `/dev` gehören dem System und gehen nicht.

## Volumes und die Ordner eines Templates

Die [Ordner eines Templates](templates.md#ordner) sind für alle Pods daraus gleich. Ein Volume wählst du pro Pod. Nimm Volumes, wenn zwei Pods aus einem Template ihre Dateien nicht teilen sollen.

Hat ein Volume denselben Pfad wie ein Ordner des Templates, tritt es an dessen Stelle. Der Ordner des Templates und seine Dateien bleiben unverändert auf dem Server, kopiert wird nichts. Nur den Pfad der gemeinsamen Modelle kannst du nicht ersetzen.

## Größe

Die Liste zeigt, wie viel in jedem Volume liegt. Podkiln misst höchstens alle 30 Sekunden. Ein Strich heißt, dass sich die Größe nicht messen ließ oder dass das Messen länger dauert; schau dann etwas später noch einmal. Eine Obergrenze gibt es nicht, ein Volume kann wachsen, bis die Festplatte voll ist.

## Umbenennen und löschen

Ein neuer Name ändert für Pods nichts, denn der Ordner auf dem Server behält den, den er am Anfang bekommen hat.

Löschen kannst du ein Volume, sobald es kein Pod mehr benutzt. **Dabei werden alle seine Dateien vom Server entfernt, und das lässt sich nicht rückgängig machen.** Wenn du einen Pod löschst, bleiben seine Volumes immer erhalten.

## Wo die Dateien liegen

Jedes Volume ist ein Ordner unterhalb von `volumes` im Datenordner, normalerweise `/srv/podkiln/volumes`. Den genauen Namen zeigt die Liste. Die Dateien gehören dem Benutzer, unter dem das Programm läuft, oft `root`. Um sie auf dem Server anzusehen oder zu kopieren, brauchst du deshalb vielleicht `sudo`.

Volumes sind Teil des Datenordners und gehören in jede [Sicherung](updates.md#sicherungen). Stoppe den Pod, bevor du eine Datenbank kopierst.

## Über die API

Mit einem [Schlüssel für alles](api.md#3-die-steuer-api) kannst du Volumes anlegen und in Pods benutzen. Ein neuer Pod kann sie im Feld `volumes` gleich mitbekommen.

```bash
export ADMIN=http://<Rechner>:7070/api/admin

# Ein Volume anlegen; seine Id steht in der Antwort
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Chat"}' $ADMIN/volumes

# In einem gestoppten Pod benutzen. Das ersetzt die ganze Liste des Pods.
curl -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"volumes":[{"volumeId":"<id>","container":"/data"}]}' $ADMIN/pods/<pod>/volumes

# Alle Volumes mit Größe und Pods
curl -H "Authorization: Bearer $KEY" $ADMIN/volumes
```

Für einen anderen Container des Pods gibst du im Eintrag dessen Namen mit an, zum Beispiel `"sidecar":"db"`.

`DELETE /volumes/<id>` entfernt ein Volume mit allen Dateien und antwortet mit `volume_in_use`, solange ein Pod es benutzt.
