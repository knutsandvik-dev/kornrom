# Skimre / Kornrom E7 – samlet sikkerhetsrevisjon for kataloggjenoppretting

Denne leveransen holder **produksjonsutskifting av `katalog.sqlite` eksplisitt deaktivert**
(`PRODUCTION_RESTORE_ENABLED = false` i `src-tauri/src/library/restore_workflow_command.rs`)
mens alle underliggende sikkerhetsmekanismer er isolert og enhetstestet.

## Inkludert og verifisert i kode
- Eksplisitt utgivelsessperre (`PRODUCTION_RESTORE_ENABLED = false`) med dedikert enhetstest som feiler hvis flagget skrus på utilsiktet.
- Når sperren er aktiv (`false`):
  - `get_restore_workflow` rapporterer `can_queue = false` og `can_replace = false`.
  - `queue_catalog_restore` avviser nye gjenopprettingsforespørsler.
  - `run_on_startup_in` klargjør **ikke** (`prepare_queued` kjøres ikke) og bytter **ikke** ut (`execute_prepared_on_startup` kjøres ikke) katalogfiler.
- Sikkerhetsvern ved avbrutt bytte (`ManualReview`): dersom `katalog.sqlite` mangler ved oppstart mens en gyldig `katalog-restore-moved.sqlite` finnes, gjenopprettes `katalog.sqlite` fra den flyttede originalen (med forensisk kopi beholdt) i stedet for at `db::open` oppretter en tom database.
- Blokkerende `lock_db()` + kontroll av `(busy, log, checkpointed)` på `PRAGMA wal_checkpoint(TRUNCATE)` ved kontrollert nedstenging, samt reell feilpropagering fra `PRAGMA foreign_key_check` i `validate_backup`.
- Isolerte swap-/tilbakerullingstester kjører mot egne parametriserte hjelpefunksjoner (`enabled: bool`) i midlertidige testmapper.

## Gjenstår før produksjonsgjenoppretting kan aktiveres
- Ende-til-ende strømbrudds- og filsystemverifikasjon på Windows (inkl. låste filer / sky-synkroniserte mapper), macOS og Linux.
- Manuell akseptansetest mot realistisk kopi av storkatalog og eksplisitt frigivelsesbeslutning.

Produksjonsutskifting forblir deaktivert (`PRODUCTION_RESTORE_ENABLED = false`).
