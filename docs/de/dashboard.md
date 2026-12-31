# Die Oberfläche

## Übersicht

Die große Zahl ist der Speicher, den ein neuer Pod noch bekommen kann. Der Chip darunter zeigt den ganzen Rechner: Jede Zelle steht für gleich viel Speicher, meist 1 GB, und hat die Farbe des Pods, der sie benutzt. Blasse Zellen gehören dem System und der Reserve. Klick auf eine farbige Fläche, um diesen Pod zu öffnen.

Daneben stehen Auslastung, Temperatur, Leistung und freier Plattenplatz, dazu ein Verlauf über eine Stunde, 24 Stunden oder 30 Tage. Weiter unten findest du die laufenden Pods, deine Apps und die letzten Ereignisse. **Öffnen** neben einem Pod führt zur Webseite seines Programms, bei wenig Platz ist es der Pfeil.

## Zustände eines Pods

| Zustand  | Bedeutung                                                                              |
| -------- | -------------------------------------------------------------------------------------- |
| Aus      | Läuft nicht und belegt keinen Speicher                                                 |
| Wartet   | Soll starten, aber der Speicher reicht noch nicht, oder sein Image wird gerade geladen |
| Startet  | Der Container läuft, das Modell wird geladen                                           |
| Bereit   | Beantwortet Anfragen, hat aber gerade nichts zu tun                                    |
| Arbeitet | Bearbeitet gerade eine Anfrage                                                         |
| Stoppt   | Wird beendet                                                                           |
| Fehler   | Ist nicht gestartet oder hat sich selbst beendet. Der Grund steht darunter.            |

## Einzelheiten zu einem Pod

Klick auf den Namen eines Pods. Die Seitenleiste zeigt **Details**, **Logs**, eine [**Konsole**](pods.md#befehle-ausführen) für Befehle und **Umgebung**, also seine eigenen Variablen. **Öffnen** führt zur Webseite des Programms, falls es eine hat. Es steht auch an einem Pod, der aus ist, wenn der Aufruf der Seite ihn startet. Im Menü mit den drei Punkten stehen **Änderungen am Template übernehmen** und **Löschen**. Für beides muss der Pod gestoppt sein.

## Suche

`Strg K` (auf dem Mac `⌘ K`) öffnet von überall die Suche. Wähle einen Pod, um ihn zu starten, oder eine Seite, um sie zu öffnen. Sobald du etwas eingibst, findet sie auch Seiten dieses Wikis.

## Rückfragen

Braucht ein Start Speicher, den andere benutzen, fragt Podkiln dich unter Umständen, welche Pods stoppen. Die Frage erscheint oben auf jeder Seite. Mehr dazu unter [Speicher und Regeln](memory.md#wenn-podkiln-nachfragt).

## Aktivität

**Aktivität** listet jeden Start, Stopp und Fehlschlag auf, mit Auslöser und Grund, und wann jemand einen Befehl in einem Pod ausgeführt hat. Die Einträge bleiben ein Jahr lang erhalten.

## Auf dem Handy

Das Menü wandert nach unten. **Mehr** öffnet die Suche, und von dort kommst du auf alle anderen Seiten.
