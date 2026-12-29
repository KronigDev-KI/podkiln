# Erste Schritte

Podkiln betreibt KI-Programme auf deinem eigenen GPU-Rechner. Es startet sie bei Bedarf, behält den Speicher im Blick und sagt dir, welches Programm stoppen muss, wenn ein neues nicht mehr passt.

## Die fünf Begriffe, die du brauchst

| Begriff      | Bedeutung                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Template** | Beschreibt, wie ein Programm läuft: Container-Image, Variablen, Ordner, Speicher. Daraus kannst du viele Pods machen.                 |
| **Modell**   | Eine Datei mit den Gewichten eines KI-Modells. Alle Pods teilen sich einen Ordner.                                                    |
| **Pod**      | Ein Programm aus einem Template mit eigenen Einstellungen, zum Beispiel KoboldCpp mit einem bestimmten Modell. Es läuft oder ist aus. |
| **App**      | Eine feste Adresse für eines deiner Programme. Dahinter kannst du zwischen mehreren Pods wechseln.                                    |
| **Regel**    | Entscheidet, was passiert, wenn der Speicher für einen weiteren Pod nicht reicht.                                                     |

## Von null zum laufenden Modell

1. **Modell besorgen.** Öffne **Modelle → Modell laden**, gib ein Repository von Hugging Face oder einen direkten Link ein und wähle eine Datei. Mehr dazu unter [Modelle](models.md).
2. **Template anlegen.** Öffne **Templates → Neues Template**. Du brauchst Image, Port und Speicherbedarf des Programms. Ein vollständiges Beispiel für KoboldCpp steht unter [Templates](templates.md).
3. **Pod anlegen.** Wähle am Template **Pod anlegen**, gib ihm einen Namen und such das Modell aus.
4. **Starten.** Wähle neben dem Pod **Starten**. Der erste Start dauert länger, weil das Image geladen werden muss.
5. **Programm verbinden.** Öffne **Apps → Neue App**, hake den Pod an, speichere und kopiere die Adresse in dein Programm. Den Rest erklärt [Apps](apps.md).

Danach brauchst du die Oberfläche nur noch selten. Eine Anfrage an die Adresse der App startet den Pod, wenn er aus ist.

## Wie es weitergeht

- Was passiert, wenn zwei Programme den Speicher wollen: [Speicher und Regeln](memory.md)
- Modelle aus deinem eigenen Programm wechseln: [Die API benutzen](api.md)
- Etwas klappt nicht: [Hilfe bei Problemen](troubleshooting.md)
