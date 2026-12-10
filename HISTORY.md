# Decision history

## 2026-12-02 — Deployment config moved out

The ZimaOS deployment templates, OAuth gateway source and the 3D Printing plugin with its skill were specific to one installation, so they moved to the owner's private deployment repository. This repository keeps only the printer service. Their history stays here. No service was redeployed.

## 2026-11-26 — Orca runtime moved to the OrcaSlicer fork

The hosted Orca runtime, gateway, build recipe and qualification notes now live only in the OrcaSlicer fork under `deploy/orca` on `codex/hosted-orca-mcp`, which builds from the qualified source merge `b1b1fb3`. This repository no longer carries that copy or its build workflow; it keeps the ZimaOS placement in `deploy/zimaos` and consumes the slicer service only through its published workspace contract. The previous all-in-one Orca Dockerfile was not carried over and remains in this repository's history. No service was redeployed.

## 2026-11-24 — Mixed-nozzle X2D inspection

The selected G-code’s complete physical-extruder map determines firmware order for nozzle diameter, type and flow comparisons. A scalar first-extruder diameter requires a corroborating single-filament selection. The inspector preserves the archive bytes and checks both installed nozzle declarations at preflight. Exact Arachne and Classic TPU exports passed isolated file inspection and synthetic HS01 external-tray preflight.

## 2026-11-23 — Plate-granular Orca handoff

The upstream all-plates sliced-3MF export is not accepted as a handoff unit: its per-plate filament metadata may be incomplete even when one final plate is populated. Individual Orca exports retain their original `Metadata/plate_N` numbering and can include metadata for other plates, so the gateway validates exactly the requested plate's only G-code entry and matching JSON rather than assuming normalization. The composite, no-dispatch handoff records the same zero-based source and printer-inspection artifact plate index, waits for GUI settlement and publishes immutable receipts. It returns partial successes explicitly, and stops starting later plates if settlement cannot be proved or its 105-second request budget is reached. The pinned native gateway rejects waits over 50 seconds, so the public composite schema uses that actual per-plate ceiling instead of accepting a request it cannot forward. Printer-side inspection, material mapping, preflight and dispatch remain separate gates.

## 2026-11-21 — Printing stack checkpoint

Saved the plugin package and shared skill, configured ZimaOS deployment templates, OAuth gateway source and Orca qualification helpers on the printer MCP checkpoint branch. This makes the source for the separate services recoverable together. Credential files and service state remain in their private stores. Runtime code and service boundaries are unchanged by the checkpoint.

## 2026-11-21 — Managed account and fork checkpoint

Managed account authority supports private refresh material and journaled rotation. Authenticated account and printer reads passed for one selected printer; an actual refresh exchange remains unqualified. The Linux suite passed 1,879 tests with 39 skips, followed by five focused opaque-account tests. This checkpoint is not an upstream release.

## 2026-11-20 — Completed-job references and account expansion

Added bounded printer-filtered history pages, owned-task thumbnails, account filament operations and an explicitly confirmed completed-job reference print. The reference route requires verified ownership, original nozzle bindings, fresh printer/material/mapping checks and human confirmation; it does not reslice or claim byte inspection. Durable serial-scoped holds prevent new starts after an uncertain handoff until explicitly recovered. Cloud task, reference-print and remote write qualification remains separate from synthetic tests.

## 2026-11-20 — Direct remote networking

Replaced the proposed companion-service boundary with in-process TUTK networking and standard runtime cryptography. The remote path retains account binding, application proof, shared locking, bounded media and artifact checks. Out-of-order completed CTRL frames motivated bounded ordered reassembly without skipping gaps or replaying requests. Camera, file listing and checked download passed normal read paths on one selected printer; this is not universal device qualification.

## 2026-11-20 — Signing and cloud dispatch

Added provisioning from an exactly reviewed official Handy package while retaining manual PEM import, independent device trust and persistent counters. Optional cloud dispatch uploads a selected-plate configuration and preview with the checked print file and sends a single task POST; it does not add an MQTT dispatch or replay uncertain mutations. Automatic package acquisition, cloud dispatch and server cover processing remain unqualified by live execution.

## 2026-11-18 — Inventory and status

Separated account library data from printer-reported filament slots and represented uncertain matches and quantities explicitly. Compact status became the default; callers needing legacy detailed telemetry must request it. Fresh observed identity remains distinct from display status and print readiness.

## 2026-11-17 — Operation and workspace ownership

Superseded the earlier stateful HTTP session design with operation-scoped protocol contexts over a shared backend; continuation, cancellation and cleanup do not create per-agent printer sessions. The optional artifact store and separately owned Orca service use explicit shared workspace IDs with independent ledgers, isolated lifecycles and data-only exchange. File adoption does not authorize a print. Isolated slice, export, adoption, checkpoint and restore were exercised; fresh-client attachment handoff remains unverified.

## 2026-11-16 — Signed project route and safety

Added capability-gated internal-storage transfer and exact readback before signed MQTT project dispatch. One X2D upload and a signed-cloud MQTT job reached completion with camera evidence; physical fit and support on other configurations remain unverified. Native-helper timeouts remain uncertain without an unambiguous receipt. Fresh identity, error, hardware and material gates remain authoritative and uncertain dispatches are not automatically replayed.

## 2026-11-15 — Fork, signing and agent discovery

Forked `DMontgomery40/bambu-printer-mcp` at upstream commit `4cadc9f7c84138382f215b3e254094fa66c6a689`, preserving upstream authorship, Bambu-only scope and GPL-2.0-only licensing. Added opt-in signed MQTT control, local readiness and focused agent guidance without changing the existing `counterpart/1` setup contract. Application and device trust remain independent; counter coordination covers only participating processes sharing the same state.
