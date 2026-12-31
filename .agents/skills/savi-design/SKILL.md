---
name: savi-design
description: "Design a Savi feature or refactor that changes a shared contract, identity, persistence, or multiple clients. Use when choosing ownership or boundaries."
---

# Design for the next change

Use pstack’s architecture and blast-radius passes together with Matt Pocock’s deep modules. Start from the user action. Walk a real caller to the durable effect and back through a second reader. Use Savi’s names and the local ADRs where present. Follow repository workspace rules before making edits.

Apply the [structure rules](../../../AGENTS.md) when choosing boundaries.
Name the public entry point, one responsibility per module, the owner of
mutable state and the canonical controls to reuse. Check for circular
imports. Explain any file that needs a reviewed size exception.

1. State what the learner must still see after a retry or restart. Find the owner of each fact and each copy. Search for indirect readers such as deserializers, existing installations, offline queues and the other apps. Include absence and defaults in the contract. Check what already exists before proposing a new API.
2. At a shared boundary, sketch two feasible shapes. Compare how much a caller needs to know, where the next policy change would land and how a public test would reach it. Keep one source of policy. Separate platform IO from that policy. For example, start at the shared reader, then trace the actual desktop, browser and mobile adapters. Check the Rust or service boundary only when the call crosses it.
3. Model meaningful distinctions in a type or transition table when they remove branches. Name identity, lifetime, authorized writers and the operation that commits. For persistent changes decide what happens with existing bytes, a partial write, an older client and a retry. Specify which directions of compatibility the release actually needs.
4. Pick the smallest shape that hides those decisions. Imagine one realistic change of policy. If every caller needs the same edit, move the rule behind the interface. Skip speculative extension points. Keep local changes local.

Leave a concise decision with the affected callers, an invariant, one failure example, and a test through the public interface. In an implementation task continue to the first working slice. Leave unrelated clients unchanged.

## Compatibility

Identify where a reference platform differs from the target. State which rule to share and which behavior to preserve, citing an existing caller or test. For example, a native input limit alone says nothing about the language tags a shared reader must accept. Use the context command in docs/development/repair.md to look for the other consumers.

## Persistence

Before choosing a cache, state who can invalidate it and how a later writer becomes visible. A known key, file size, or successful earlier restore cannot by itself establish current contents. Trace the high-frequency caller. Decide how many large reads and writes a small update justifies and how to measure them. Preserve the last durable checkpoint on ambiguous data. Make that policy enforceable through the public interface.
