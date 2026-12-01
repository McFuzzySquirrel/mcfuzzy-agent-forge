# ADR-082: Experimental Copilot SDK integration

**Status:** Accepted

## Context

MyForge invokes harness CLIs for interactive requirements and autonomous tasks.
The Copilot SDK offers structured sessions, events, skills and tool permissions,
but does not by itself prove a better authoring experience or replace MyForge's
workflow and review gates.

## Decision

Add opt-in SDK paths for one interactive PRD interview in the Console Terminal
and one workflow-engine task adapter. Use a spawned SDK runtime; preserve the
existing harnesses, defaults, manifest, verification and human review. The
interactive path asks for tool permissions, while explicit selection of the
autonomous adapter auto-approves them, matching unattended Copilot CLI behavior.
No BYOK configuration or harness retirement is included.

## Consequences

The SDK requires Node.js `^20.19.0 || >=22.12.0`, compatible native runtime
packages and Copilot authentication. Existing paths continue to support Node
18. Spawned-process isolation is not a sandbox. The experiment needs live
evaluation of interactive quality, task reliability, operational cost and
session behavior before any broader migration. SDK usage is not yet surfaced
as token or cost statistics.

## References

- [Copilot SDK](https://github.com/microsoft/copilot-sdk)
- [Workflow engine SDK operation](../workflow-engine.md#experimental-copilot-sdk)
- [Interactive authoring](060-interactive-requirements-authoring.md)
