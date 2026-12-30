# Sicherheit

## Das Wichtigste

Wer Podkiln steuert, steuert Docker und damit den ganzen Rechner. Lass Podkiln im Heimnetz oder hinter einem VPN und öffne seine Ports nicht ins Internet. Wähle ein langes Passwort.

## Wer was darf

| Zugang                     | Darf                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------- |
| Passwort der Oberfläche    | Alles                                                                               |
| API-Schlüssel für alles    | Alles in der API                                                                    |
| API-Schlüssel für eine App | Diese App sehen und wechseln, den freien Speicher sehen                             |
| Adresse einer App          | Den gewählten Pod benutzen und starten, wenn die App bei der ersten Anfrage startet |

Ist eine Adresse oder ein Schlüssel in falsche Hände geraten, ersetze die Adresse an der App oder lösche den Schlüssel in den Einstellungen. Beides wirkt sofort. Verbindungen, die schon offen sind, enden innerhalb einer halben Minute.

## Was Podkiln schützt

- Passwörter und Schlüssel werden nur als Hash gespeichert. Geheime Variablen und das Token von Hugging Face sind verschlüsselt; der Schlüssel dafür steht in `.env`, nicht in der Datenbank.
- Nach fünf falschen Anmeldungen innerhalb einer Minute lehnt Podkiln weitere Versuche von diesem Gerät eine Zeit lang ab.
- Pods haben keine eigenen offenen Ports. Podkiln prüft jeden Zugriff.
- Pods binden nur erlaubte Ordner ein, laufen nie privilegiert und bekommen nie den Docker-Socket. Einen Ordner innerhalb eines anderen, den dieser oder ein anderer Pod ändern darf, lehnt Podkiln ab.
- Zum Messen und Löschen von Volumes startet Podkiln kurz einen Helfer aus seinem eigenen Image. Er läuft als root, sieht aber nur den Ordner der Volumes und hat kein Netz.
- Beim Import zeigt ein Template sein Image, seine Ordner und Geräte, bevor etwas gespeichert wird.

## Was es nicht schützen kann

- Container-Images sind fremde Programme. Ein Pod kann die Ordner, die du ihm gibst, lesen und ändern, und er erreicht dein Netz, das Internet und andere laufende Pods. Die Programme darin fragen meist nach keinem Passwort. Nimm Images aus Quellen, denen du vertraust, und binde Ordner nach Möglichkeit nur zum Lesen ein.
- Modelldateien in den alten Formaten `ckpt`, `pt`, `pth` und `bin` können Programmcode enthalten. Nimm lieber `gguf` und `safetensors`.
- Ohne [HTTPS](https.md) können andere im selben Netz mitlesen.
- Manche Programme öffnen von sich aus einen Weg ins Internet. Das Image von KoboldCpp tut das, solange `KCPP_DONT_TUNNEL` nicht gesetzt ist, siehe [Templates](templates.md#beispiel-koboldcpp).

## Ein Problem melden

Bitte öffne dafür kein öffentliches Issue. In [SECURITY.md](../../SECURITY.md) steht, wie du es vertraulich meldest.
