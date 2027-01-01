# Pods

Ein Pod ist ein Programm aus einem Template mit eigenen Einstellungen, zum Beispiel KoboldCpp mit einem bestimmten Modell.

## Einen Pod anlegen

Wähle an einem Template **Pod anlegen** oder **Pods → Neuer Pod**. Gib ihm einen Namen, such seine Modelle aus und ändere Variablen, falls dieser Pod andere Werte braucht als das Template.

Soll der Pod gleich zu einer App gehören, öffne die App und wähle dort **Neuer Pod**. Die App darf ihn dann sofort benutzen.

## Starten und stoppen

**Starten** und **Stoppen** stehen neben jedem Pod. Ist das Image noch nicht auf dem Server, lädt Podkiln es zuerst; den Fortschritt siehst du am Pod. Reicht der Speicher nicht, fragt Podkiln, welche Pods stoppen, siehe [Speicher und Regeln](memory.md#wenn-podkiln-nachfragt).

Arbeitet ein Pod gerade, musst du das Stoppen bestätigen, denn die laufende Arbeit geht verloren.

Pods starten auch von selbst, wenn eine Anfrage an die Adresse einer [App](apps.md#start-bei-bedarf) kommt oder jemand ihre [Webseite](#die-webseite-des-pods-öffnen) aufruft.

## Speicherbedarf

| Anzeige          | Bedeutung                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| geschätzt        | Wert des Templates plus Größe der Modelle und 8 %                                         |
| gemessen         | Höchster Verbrauch, den Podkiln gesehen hat, während dieser Pod allein lief und arbeitete |
| von Hand gesetzt | Dein eigener Wert. Er gilt immer.                                                         |

Lass es zuerst auf automatisch. Podkiln lernt aus jedem Lauf. Hat gerade ein anderer Pod gestoppt, wartet es 30 Sekunden mit dem Messen, bis dessen Speicher frei ist. Setz den Wert von Hand, wenn ein Programm später mehr Speicher braucht, als Podkiln sehen konnte.

## Bei Speichermangel

| Einstellung                  | Wirkung                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| Diesen Pod schützen          | Apps können ihn nie stoppen. Du kannst es weiterhin.                                             |
| Gilt als unbenutzt nach      | Standard sind 10 Minuten. Ab dann dürfen andere Pods seinen Speicher bekommen. Höchstens 7 Tage. |
| Unbenutzt von selbst stoppen | Standardmäßig aus. Gibt den Speicher frei, auch wenn ihn gerade niemand braucht.                 |

Diese Einstellungen und den Namen kannst du ändern, während der Pod läuft.

## Einen Pod dauerhaft laufen lassen

Ein Pod läuft, bis ihn jemand stoppt oder ein anderer Pod seinen Speicher braucht. Damit er möglichst lange läuft, gibt es zwei Wege:

- **Diesen Pod schützen.** Dann kann ihn keine App stoppen. Auch eine App mit mehreren Pods kann von einem geschützten nicht selbst wegwechseln, wenn beide nicht gleichzeitig passen.
- **Gilt als unbenutzt nach 10080 Minuten** (7 Tage). Andere Apps bekommen den Speicher dann erst nach einer Woche ohne Nutzung. Die App dieses Pods kann weiterhin zwischen ihren eigenen Pods wechseln.

## Nach einem Neustart des Servers

Ein Neustart des Servers beendet alle Pods. Mit **Nach einem Neustart des Servers wieder starten** im Formular des Pods kommt er von selbst zurück, wenn er vorher lief. War er aus, bleibt er aus, egal ob du ihn gestoppt hast oder er einem anderen Platz gemacht hat. Aus bleibt auch ein Pod, der mehr als eine Minute vorher von selbst abgestürzt ist. Passen nicht alle in den Speicher, entscheidet die [übliche Regel](memory.md#die-drei-regeln).

Ohne diese Einstellung startet den Pod die erste Anfrage an die App oder der nächste Aufruf seiner Seite.

## Modelle und Variablen ändern

Stoppe zuerst den Pod und wähle dann **Bearbeiten**. Der Pod ist eine Kopie seines Templates. Wie du Änderungen von dort übernimmst, steht unter [Ein Template ändern](templates.md#ein-template-ändern).

## Dateien behalten

Was ein Programm in seinem Container speichert, ist weg, sobald der Pod stoppt. Damit es erhalten bleibt, wähle im Formular des Pods ein [Volume](volumes.md) aus.

## Logs

Der Reiter **Logs** in den Einzelheiten zeigt, was das Programm schreibt. Schlägt ein Start fehl, bleibt das Log bis zum nächsten Start stehen, damit du den Grund nachlesen kannst. Hat der Pod [mehrere Container](templates.md#weitere-container), wählst du über dem Log, welchen du sehen willst.

## Befehle ausführen

Der Reiter **Konsole** führt Befehle im laufenden Pod aus, zum Beispiel `ls /data`. Die Ausgabe erscheint, sobald ein Befehl fertig ist.

- Jeder Befehl bekommt eine neue Shell. `cd` gilt deshalb nur für eine Zeile: `cd /data && ls`.
- Programme, die nach einer Eingabe fragen, funktionieren nicht.
- Nach einer Minute wartet Podkiln nicht länger. Der Befehl läuft im Container weiter.
- Das Image muss `/bin/sh` enthalten. Sehr kleine Images lassen es manchmal weg.
- Was ein Befehl außerhalb von Ordnern und Volumes ändert, ist weg, sobald der Pod stoppt.

Ein Programm kann dasselbe mit einem [Schlüssel für alles](api.md#3-die-steuer-api). Die Antwort kommt, sobald der Befehl fertig ist, mit seiner Ausgabe und `exitCode`:

```bash
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"command":["ls","-la","/data"]}' http://<Rechner>:7070/api/admin/pods/<ID>/exec
```

## Die Webseite des Pods öffnen

Hat im Template der erste Port eine Webseite, bekommt der Pod einen eigenen Port auf dem Server, und **Öffnen** führt dorthin. Der Knopf steht am Pod in der Liste und in der Übersicht, außerdem in seinen Einzelheiten. Unter **Start und Zugriff** im Formular des Pods legst du fest, wie sich die Seite verhält, auch während der Pod läuft:

| Einstellung                    | Wirkung                                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seite aufrufen startet den Pod | Standardmäßig an. Bis der Pod bereit ist, erscheint eine Warteseite, danach das Programm. Ist es aus, sagt die Seite nur, dass der Pod nicht läuft.                                                 |
| Seite ohne Podkiln-Anmeldung   | Standardmäßig aus. Dann funktioniert die Seite in dem Browser, der bei Podkiln angemeldet ist, oder mit einem API-Schlüssel. Ist es an, kommt jeder, der die Adresse erreicht, direkt zum Programm. |

Nur ein Mensch, der die Seite im Browser aufruft, startet den Pod. Anfragen von Programmen und eine offen gelassene Seite tun das nicht: Stoppst du den Pod, während jemand auf ihn wartet, sagt die Warteseite das und bietet an, ihn wieder zu starten. Reicht der Speicher nicht, gilt die [Regel aus den Einstellungen](memory.md#die-drei-regeln).

> Ohne Podkiln-Anmeldung kann jeder in deinem Netz das Programm benutzen und, wenn ein Aufruf ihn startet, auch den Pod starten. Dafür dürfen unbenutzte Pods stoppen. Wer nicht bei Podkiln angemeldet ist, stoppt nie einen Pod, der gerade arbeitet, auch nicht bei der Regel **Immer wechseln**. Nimm das nur für Programme, die eine eigene Anmeldung haben.

## Einen Pod löschen

Stoppe ihn und wähle im Menü seiner Einzelheiten **Löschen**. Seine Volumes und die Dateien in seinen Ordnern bleiben auf dem Server.
