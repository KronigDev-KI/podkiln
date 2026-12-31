# Einstellungen

## Speicher

| Einstellung            | Standard                    | Bedeutung                                                                                         |
| ---------------------- | --------------------------- | ------------------------------------------------------------------------------------------------- |
| Bei Speichermangel     | Nur unbenutzte Pods stoppen | Gilt für Apps ohne eigene Regel, siehe [die drei Regeln](memory.md#die-drei-regeln)               |
| Reserve für das System | 8 GB                        | Diesen Speicher bekommen Pods nie. Erhöhe ihn, wenn auf dem Rechner noch andere Programme laufen. |

## Wartezeiten

| Einstellung                     | Standard     | Bedeutung                                                                                   |
| ------------------------------- | ------------ | ------------------------------------------------------------------------------------------- |
| Programme warten höchstens      | 240 Sekunden | So lange wartet eine Anfrage an eine App auf ihr Modell. Höchstens eine Stunde.             |
| Eine Rückfrage verfällt nach    | 5 Minuten    | Dann wird nicht gestartet, und nichts stoppt                                                |
| Ein Start per API verfällt nach | 15 Minuten   | Wenn bis dahin kein Speicher frei wird. Gilt auch für Starts von Hand.                      |
| Eine Adresse benachrichtigen    | aus          | Dorthin meldet Podkiln, wenn es deine Entscheidung braucht, siehe [Webhook](api.md#webhook) |

## Hugging Face

Ein Zugriffstoken für Modelle, die ein Konto verlangen. Podkiln speichert es verschlüsselt, zeigt es nie wieder an und schickt es nur an Hugging Face.

## Registrys

Anmeldungen für private Images. Podkiln speichert das Passwort verschlüsselt, zeigt es nie wieder an und schickt es nur an die jeweilige Registry. Was du eintragen musst, steht unter [Private Images](images.md#private-images).

## API-Schlüssel

Mit Schlüsseln benutzen Programme die [API](api.md).

- Ein Schlüssel für **alles** darf, was du in der Oberfläche darfst. Gib ihn nur Programmen, die Pods verwalten.
- Ein Schlüssel für **eine App** sieht und wechselt nur diese App.

Ein Schlüssel wird nur einmal angezeigt, direkt nach dem Anlegen. An **zuletzt benutzt** erkennst du Schlüssel, die niemand mehr braucht. Löschst du einen, verlieren Programme mit diesem Schlüssel sofort den Zugriff.

## Konto

Es gibt ein Konto, das des Besitzers. Ein neues Passwort meldet alle anderen Geräte ab. Eine Anmeldung gilt 30 Tage.

Passwort vergessen? Siehe [Hilfe bei Problemen](troubleshooting.md#passwort-vergessen).

## Sprache

Podkiln richtet sich zuerst nach der Sprache deines Browsers. Oben auf jeder Seite wechselst du zwischen Deutsch und Englisch; die Wahl gilt für diesen Browser.
