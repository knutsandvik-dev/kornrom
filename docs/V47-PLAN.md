# Kornrom v4.7: kvalitet og stabilitet

Denne pakken er **fase 1**, ikke en ferdig v4.7-utgivelse.

## 4.7A: Historikk og identifikasjon
Plan: migrer negative_export_items med nullable file_id, source_path_full,
source_mtime, settings_hash. Historiske rader beholdes uendret; ikke gjett
bilde-ID fra bare filnavn. Ny eksport skal lagre identifikatorene.
Før migrasjon: backup og tester for eldre database.

## 4.7B: Tester
Levert: tester for SQLite-integritet, backup og sidecar-validering.
Neste: Rust-tester for feil ved TIFF-koding, avbrutt batch og duplikatnavn.

## 4.7C: Ytelse
Plan: mål peak RSS, tid per RAW og antall dekodinger for 1/10/100 bilder.
Ikke optimaliser uten baseline. Behold 2048px rask preview og full eksport.

## 4.7D: Kameraer
Plan: test ekte ARW, Canon 5D II CR2, EOS 60D CR2, Fuji Bayer/X-Trans RAF og DNG.
Kontroller orientering, sidecar, TIFF-dimensjoner, farge og metadata.
Fujifilm negativarbeidsflyt er ikke godkjent ennå.

## 4.7E: Backup og integritet
Levert: konsistent SQLite-backup med sqlite3 backup API, read-only health check,
sidecar JSON-validering. Backup av sidecar/bilder er ikke implementert.
Gjenoppretting må testes på en kopi, aldri direkte i aktiv katalog.

## 4.7F: Plattformutgivelser
Levert: kvalitetstester for Windows, Linux, macOS i GitHub Actions.
Installerbygg, signering, notarization og installasjonstester gjenstår.

## Kvalitetsport
Ingen release før alle seks delene er implementert, plattformbygg er grønne,
100-bilders batch er testet og RAF-kameratest er bestått.
