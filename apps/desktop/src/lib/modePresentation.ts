import type { Component } from 'vue'
import { Boxes, ClipboardList, Crosshair, Crown, FileText, Infinity as InfinityIcon, Lightbulb, Network, Radar, ScanSearch, Sparkles, User, Users, Workflow } from '@lucide/vue'

/**
 * How a published agent mode looks in the mode pickers: its icon and its place in the list.
 *
 * Why this exists: every mode rendered with the same Sparkles icon, in whatever order Core
 * returned the rows, so the modes read as interchangeable names. Presentation is the Desktop's
 * job; what a mode does (roster, tools, prompts) stays in the pack and in Core.
 *
 * Keyed by the slug Core sends. For the bundled GraphSeedPack that slug is the manifest
 * resource_key, and `modePresentation.test.ts` pins every key here to a mode the manifest really
 * declares, so a renamed mode cannot silently fall back to the generic icon. A mode this table
 * does not know (user-authored, cloned, or from another pack) keeps the generic icon and sorts
 * after the known ones, in Core's order.
 *
 * Order: modes people already know from other agents come first (Solo, Assistant, Plan), then the
 * multi-agent & long-horizon modes (Team, Orchestrator, Swarm, Persistent, Review, Spec, Correction),
 * then declared-graph and autonomous-exploration modes (Graph, Workflow, ArtEx).
 */
const PRESENTATION = new Map<string, { icon: Component; order: number }>([
  ['solo', { icon: User, order: 0 }],
  ['assistant', { icon: Lightbulb, order: 1 }],
  ['plan', { icon: ClipboardList, order: 2 }],
  ['team', { icon: Users, order: 3 }],
  ['orchestrator', { icon: Crown, order: 4 }],
  ['swarm', { icon: Boxes, order: 5 }],
  ['persistent', { icon: InfinityIcon, order: 6 }],
  ['review', { icon: ScanSearch, order: 7 }],
  ['spec', { icon: FileText, order: 8 }],
  ['correction', { icon: Crosshair, order: 9 }],
  ['graph', { icon: Network, order: 10 }],
  ['workflow', { icon: Workflow, order: 11 }],
  ['artex', { icon: Radar, order: 12 }],
])

export const KNOWN_MODE_SLUGS: readonly string[] = [...PRESENTATION.keys()]

export function modeIcon(slug?: string | null): Component {
  return (slug ? PRESENTATION.get(slug)?.icon : undefined) ?? Sparkles
}

function rank(slug?: string | null): number {
  return (slug ? PRESENTATION.get(slug)?.order : undefined) ?? Number.MAX_SAFE_INTEGER
}

/** Known modes in their fixed order, then everything else in the order it arrived (sort is stable). */
export function sortModes<T extends { slug?: string | null }>(modes: readonly T[]): T[] {
  return [...modes].sort((a, b) => rank(a.slug) - rank(b.slug))
}
