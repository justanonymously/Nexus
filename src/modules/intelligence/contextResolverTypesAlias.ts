/**
 * NEXUS Phase 4.6 — Context Resolver Re-export Alias
 *
 * Breaks circular clarity cleanly by typing resolved contextual outcomes for Intelligence Core.
 */

import type { ContextualResolution } from '../conversation/contextResolver';

export type { ContextualResolution };

export type ResolvedApprovalAction = Extract<ContextualResolution, { handled: true }>;
