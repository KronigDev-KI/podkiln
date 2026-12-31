# Hilfe bei Problemen

## Ein Pod startet nicht

Der Grund steht am Pod. Reicht das nicht, öffne den Pod und dort den Reiter **Logs**; das Log bleibt bis zum nächsten Start stehen.

| Was du siehst                                        | Was du tun kannst                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Das Image ließ sich nicht herunterladen              | Prüfe Name und Version des Images. Ein privates Image braucht eine [Anmeldung](images.md#private-images).    |
| Er wurde nicht rechtzeitig bereit                    | Große Modelle brauchen länger. Erhöhe im Template **Start aufgeben nach** und übernimm die Änderung.         |
| Er ist mit einem Fehler beendet worden               | Lies das Log. Oft ist der Kontext zu groß für den Speicher oder ein Argument falsch.                         |
| Er braucht mehr Speicher, als der Rechner geben kann | Nimm ein kleineres Modell oder weniger Kontext, oder verringere die Reserve in den Einstellungen.            |
| Er wartet und startet nicht                          | Andere Pods benutzen den Speicher. Siehe [Wenn ein Start warten muss](memory.md#wenn-ein-start-warten-muss). |

## Ein Programm bekommt keine Antwort

| Was du siehst                     | Was du tun kannst                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `404` mit `not_found`             | Die Adresse stimmt nicht oder wurde ersetzt. Kopiere sie noch einmal aus der App.                                  |
| `503` mit `pod_starting`          | Das Modell lädt noch. Erhöhe das Zeitlimit des Programms oder **Programme warten höchstens** in den Einstellungen. |
| `503` mit `awaiting_confirmation` | Podkiln wartet in der Oberfläche auf deine Entscheidung.                                                           |
| `503` mit `memory_busy`           | Andere Pods benutzen den Speicher, und die Regel erlaubt nicht, sie zu stoppen.                                    |
| `503` mit `pod_asleep`            | Der Pod ist aus, und die App startet nicht bei der ersten Anfrage, oder es ist kein Pod gewählt.                   |
| Ein Fehler zum Zertifikat         | Das Programm vertraut dem Zertifikat nicht, siehe [HTTPS](https.md#dem-zertifikat-vertrauen).                      |

## Der Server

| Was du siehst                              | Was du prüfen kannst                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Podkiln erreicht Docker nicht              | `DOCKER_GID` in `.env` muss die Gruppe von `/var/run/docker.sock` sein: `stat -c %g /var/run/docker.sock` |
| Ein Pod meldet fehlende Rechte für die GPU | `PODKILN_GPU_GROUPS` muss zu `getent group video render` passen                                           |
| Modelle lassen sich nicht speichern        | Der Datenordner muss der Benutzer-ID 1000 gehören                                                         |
| ROCm startet in einem Pod nicht            | Sieh nach, ob es auf dem Rechner `/dev/kfd` gibt, und lies dann das Log des Pods                          |
| Weniger Speicher als erwartet              | [Prozessoren mit eingebauter AMD-Grafik](install.md#prozessoren-mit-eingebauter-amd-grafik)               |

Mehr zeigt das Log von Podkiln selbst:

```bash
docker compose logs --tail 100 podkiln
```

## Passwort vergessen

Lösche das Konto auf dem Server. Alles andere bleibt: Templates, Pods, Apps, Modelle und Schlüssel. Nach dem Neustart steht im Log ein neuer Einrichtungscode, und du kannst ein neues Passwort wählen.

```bash
docker compose exec db psql -U podkiln podkiln -c "delete from sessions; delete from admin;"
docker compose restart podkiln
docker compose logs --tail 20 podkiln | grep "Setup code"
```

## Alle Fehlercodes

Programme sehen diese Codes, die Oberfläche zeigt ihre Bedeutung.

| Code                        | Status | Bedeutung                                                                                                                        |
| --------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_input`             | 400    | Einige Werte sind nicht gültig.                                                                                                  |
| `unknown_placeholder`       | 400    | Eine Variable benutzt einen Platzhalter, den es nicht gibt.                                                                      |
| `path_not_allowed`          | 400    | Dieser Ordner liegt außerhalb der Ordner, die Pods benutzen dürfen.                                                              |
| `not_a_model`               | 400    | Unter dieser Adresse liegt keine Modelldatei.                                                                                    |
| `not_an_image`              | 400    | In dieser Datei ist kein Container-Image.                                                                                        |
| `unauthorized`              | 401    | Bitte melde dich neu an.                                                                                                         |
| `invalid_credentials`       | 401    | Das Passwort ist falsch.                                                                                                         |
| `invalid_setup_code`        | 401    | Der Code ist falsch. Den aktuellen findest du im Log.                                                                            |
| `forbidden`                 | 403    | Das ist nicht erlaubt.                                                                                                           |
| `bad_origin`                | 403    | Die Anfrage kam von einer anderen Website und wurde abgelehnt.                                                                   |
| `pod_not_allowed`           | 403    | Diese App darf den Pod nicht benutzen.                                                                                           |
| `not_found`                 | 404    | Das gibt es nicht mehr.                                                                                                          |
| `pod_not_found`             | 404    | Diesen Pod gibt es nicht mehr.                                                                                                   |
| `app_not_found`             | 404    | Diese App gibt es nicht mehr.                                                                                                    |
| `template_not_found`        | 404    | Das Template dieses Pods wurde gelöscht.                                                                                         |
| `request_not_found`         | 404    | Diese Anfrage gibt es nicht mehr.                                                                                                |
| `model_not_found`           | 404    | Die Datei dieses Modells gibt es nicht mehr.                                                                                     |
| `volume_not_found`          | 404    | Dieses Volume gibt es nicht mehr.                                                                                                |
| `download_not_found`        | 404    | Diesen Download gibt es nicht mehr.                                                                                              |
| `image_not_found`           | 404    | Dieses Image gibt es nicht mehr.                                                                                                 |
| `build_not_found`           | 404    | Diesen Build gibt es nicht mehr.                                                                                                 |
| `registry_not_found`        | 404    | Diese Anmeldung gibt es nicht mehr.                                                                                              |
| `already_set_up`            | 409    | Podkiln ist schon eingerichtet. Bitte melde dich an.                                                                             |
| `conflict`                  | 409    | Das hat sich inzwischen geändert, oder der Name ist schon vergeben.                                                              |
| `needs_confirmation`        | 409    | Andere Pods müssen vorher stoppen.                                                                                               |
| `pod_running`               | 409    | Stoppe zuerst den Pod.                                                                                                           |
| `model_in_use`              | 409    | Ein Pod benutzt dieses Modell.                                                                                                   |
| `model_exists`              | 409    | Dieses Modell ist schon da oder wird gerade geladen.                                                                             |
| `volume_in_use`             | 409    | Ein Pod benutzt dieses Volume.                                                                                                   |
| `image_in_use`              | 409    | Ein Pod oder ein Template benutzt dieses Image.                                                                                  |
| `path_taken`                | 409    | Unter diesem Pfad liegen die Modelle. Wähle für das Volume einen anderen.                                                        |
| `disk_full`                 | 409    | Auf der Festplatte ist nicht genug Platz.                                                                                        |
| `no_free_port`              | 409    | Alle Ports für Pods sind vergeben. Lösche einen Pod oder erlaube mehr Ports.                                                     |
| `folder_not_available`      | 409    | Ein Ordner dieses Pods ist auf dem Server nicht verfügbar.                                                                       |
| `insufficient_total_memory` | 409    | Der Pod braucht mehr Speicher, als dieser Rechner geben kann.                                                                    |
| `too_large`                 | 413    | Die Anfrage ist zu groß.                                                                                                         |
| `rate_limited`              | 429    | Zu viele Versuche. Warte eine Minute und versuche es erneut.                                                                     |
| `internal`                  | 500    | Etwas ist schiefgegangen. Einzelheiten stehen im Server-Log.                                                                     |
| `image_pull_failed`         | 502    | Das Image ließ sich nicht herunterladen. Prüfe Name und Verbindung. Private Images brauchen eine Anmeldung in den Einstellungen. |
| `registry_refused`          | 502    | Die Registry hat die Anmeldung abgelehnt. Prüfe Benutzername und Passwort.                                                       |
| `source_unreachable`        | 502    | Die Quelle ist nicht erreichbar. Prüfe Adresse und Verbindung.                                                                   |
| `source_forbidden`          | 502    | Die Quelle verweigert den Zugriff. Prüfe die Adresse. Geschützte Modelle brauchen ein Token in den Einstellungen.                |
| `source_not_found`          | 502    | Unter dieser Adresse gibt es nichts.                                                                                             |
| `checksum_mismatch`         | 502    | Die Datei kam beschädigt an. Versuche es erneut.                                                                                 |
| `source_changed`            | 502    | Die Datei an der Quelle hat sich geändert. Entferne diesen Download und füge ihn neu hinzu.                                      |
| `gpu_not_found`             | 503    | Auf dem Server wurde keine GPU gefunden.                                                                                         |
| `memory_busy`               | 503    | Der Speicher wird von anderen Pods benutzt.                                                                                      |
| `awaiting_confirmation`     | 503    | Der Start wartet auf deine Bestätigung.                                                                                          |
| `pod_asleep`                | 503    | Der Pod läuft nicht.                                                                                                             |
| `pod_starting`              | 503    | Der Pod startet noch.                                                                                                            |
| `pod_failed`                | 503    | Der Pod ist mit einem Fehler beendet worden. Einzelheiten stehen in seinem Log.                                                  |
| `start_timeout`             | 503    | Der Pod wurde nicht rechtzeitig bereit. Einzelheiten stehen in seinem Log.                                                       |
| `cancelled`                 | 503    | Der Start wurde abgebrochen.                                                                                                     |

## Um Hilfe bitten

Öffne ein [Issue auf GitHub](https://github.com/KronigDev-KI/podkiln/issues). Schreib, was du gemacht hast und was passiert ist, und häng das Log an. Entferne vorher die Adressen von Apps und alle Schlüssel.
