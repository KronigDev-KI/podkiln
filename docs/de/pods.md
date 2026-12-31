# Pods

Ein Pod ist ein Programm aus einem Template mit eigenen Einstellungen, zum Beispiel KoboldCpp mit einem bestimmten Modell.

## Einen Pod anlegen

Wähle an einem Template **Pod anlegen** oder **Pods → Neuer Pod**. Gib ihm einen Namen, such seine Modelle aus und ändere Variablen, falls dieser Pod andere Werte braucht als das Template.

Soll der Pod gleich zu einer App gehören, öffne die App und wähle dort **Neuer Pod**. Die App darf ihn dann sofort benutzen.

## Starten und stoppen

**Starten** und **Stoppen** stehen neben jedem Pod. Ist das Image noch nicht auf dem Server, lädt Podkiln es zuerst; den Fortschritt siehst du am Pod. Reicht der Speicher nicht, fragt Podkiln, welche Pods stoppen, siehe [Speicher und Regeln](memory.md#wenn-podkiln-nachfragt).

Arbeitet ein Pod gerade, musst du das Stoppen bestätigen, denn die laufende Arbeit geht verloren.

Pods starten auch von selbst, wenn eine Anfrage an die Adresse einer [App](apps.md#start-bei-bedarf) kommt.

## Speicherbedarf

| Anzeige          | Bedeutung                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| geschätzt        | Wert des Templates plus Größe der Modelle und 8 %                                         |
| gemessen         | Höchster Verbrauch, den Podkiln gesehen hat, während dieser Pod allein lief und arbeitete |
| von Hand gesetzt | Dein eigener Wert. Er gilt immer.                                                         |

Lass es zuerst auf automatisch. Podkiln lernt aus jedem Lauf. Setz den Wert von Hand, wenn ein Programm später mehr Speicher braucht, als Podkiln sehen konnte.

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

Nach einem Neustart des Servers sind alle Pods aus. Die erste Anfrage an die App startet den Pod wieder.

## Modelle und Variablen ändern

Stoppe zuerst den Pod und wähle dann **Bearbeiten**. Der Pod ist eine Kopie seines Templates. Wie du Änderungen von dort übernimmst, steht unter [Ein Template ändern](templates.md#ein-template-ändern).

## Dateien behalten

Was ein Programm in seinem Container speichert, ist weg, sobald der Pod stoppt. Damit es erhalten bleibt, wähle im Formular des Pods ein [Volume](volumes.md) aus.

## Logs

Der Reiter **Logs** in den Einzelheiten zeigt, was das Programm schreibt. Schlägt ein Start fehl, bleibt das Log bis zum nächsten Start stehen, damit du den Grund nachlesen kannst.

## Die Webseite des Pods öffnen

Hat im Template der erste Port eine Webseite, bekommt der Pod einen eigenen Port auf dem Server, und **Öffnen** führt dorthin. Der Knopf steht bei jedem laufenden Pod in der Liste und in der Übersicht, außerdem in den Einzelheiten des Pods. Die Seite funktioniert in dem Browser, der bei Podkiln angemeldet ist, oder mit einem API-Schlüssel. Sie zu öffnen startet den Pod nicht.

## Einen Pod löschen

Stoppe ihn und wähle im Menü seiner Einzelheiten **Löschen**. Seine Volumes und die Dateien in seinen Ordnern bleiben auf dem Server.
