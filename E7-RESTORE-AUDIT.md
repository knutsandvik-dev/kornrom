# Kornrom E7 - samlet sikkerhetsrevisjon

Denne leveransen er en lesebasert integrasjon av eksisterende gjenopprettingsdiagnostikk.
Den endrer ikke katalogdatabasen, lager ikke gjenopprettingsforespørsler og starter ikke appen på nytt.

## Inkludert
- Samordnet Rust/Tauri-status for oppstart og avbrutte gjenopprettinger.
- Synlige sikkerhetssperrer i sikkerhetskopipanelet.
- Automatiske tester for manglende katalog, korrupt tilstand, forespørsel og restfiler.
- Git-versjonskontroll og kildekodebackup ved installasjon.

## Ikke ferdig
- Kontrollert lukking av alle SQLite-tilkoblinger.
- Robust filutskifting med strømbruddsikker tilstandshåndtering.
- Verifisert automatisk tilbakerulling i produksjon.
- Tauri-kommando for aktiv kølegging og kontrollert omstart.
- Ende-til-ende-godkjenning mot en isolert realistisk katalog.

Produksjonsutskifting forblir deaktivert.