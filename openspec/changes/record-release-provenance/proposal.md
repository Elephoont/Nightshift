# Record release provenance

## Why

Release validation needs a reproducible link between the source snapshot that passed preinstall and the release asset. The update notice lacks a tested-source digest, and installed metadata points to a source folder whose contents may change.

## What changes

- Record a deterministic manifest digest of the private source snapshot used by preinstall and verify it again before installation.
- Derive the release asset from the same snapshot using an explicit, recorded set of tracked release paths. Record the asset SHA-256 and verify smoke against a fresh staging of those exact bytes.
- Associate the evidence with the attempt and successful restart, and include it in the update evidence for release verification.
- Keep local-only updates usable if release packaging is unavailable. Mark release evidence incomplete in that case.

GitHub publishing and live GitHub update verification are separate work. Existing historical attempts without source digests cannot establish this link retrospectively.
