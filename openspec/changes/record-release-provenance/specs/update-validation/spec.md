## ADDED Requirements

### Requirement: Identify the tested source and release asset

Nightshift SHALL associate release evidence with an update attempt ID, version, deterministic tested-source manifest digest, preinstall result, asset SHA-256, and a smoke result for the staged asset of that digest. Evidence eligible for publication SHALL also identify the installed candidate confirmed by restart. The asset path list SHALL be derived from tracked release inputs and recorded so the asset can be rebuilt from the candidate checkout.

#### Scenario: The candidate is reproducible

- **WHEN** the same path-and-byte manifest matches before testing and before installation, the asset was built from that snapshot, and staged smoke and restart succeed
- **THEN** a release verifier can reproduce the asset SHA-256 from the candidate checkout and associate it with the recorded update attempt

#### Scenario: A prerequisite is absent or differs

- **WHEN** a manifest differs, packaging is unavailable, smoke fails, or the candidate fails to restart
- **THEN** no publication-ready record is issued
- **AND** the existing local update gate and idle installation rules continue to apply

#### Scenario: The updater is interrupted while retaining evidence

- **WHEN** the app stops after moving the verified asset into retention and before recording the retained path and success notice
- **THEN** the next successful startup resumes from the retained asset and checks its digest
- **AND** the retained path, notice and completed attempt are committed together
