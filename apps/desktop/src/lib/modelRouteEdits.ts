import type { ModelRouteDto } from '@/api'

/**
 * Preflight every affected route before issuing any writes. Identity includes the provider.
 * Candidates pointing at providers that no longer exist cannot pass Core's SaveRoute validation,
 * so on an affected route they are dropped alongside the removed model instead of failing the write.
 */
export function routesAfterModelRemoval(
  routes: ModelRouteDto[],
  providerId: string,
  model: string,
  liveProviderIds?: ReadonlySet<string>,
) {
  const keep = (candidate: { provider_instance_id: string; model?: string | null }) =>
    (candidate.provider_instance_id !== providerId || candidate.model !== model)
    && (!liveProviderIds || liveProviderIds.has(candidate.provider_instance_id))
  return routes.filter(route => route.candidates.some(candidate => candidate.provider_instance_id === providerId && candidate.model === model))
    .map(route => {
      const candidates = route.candidates.filter(keep)
      if (candidates.length === 0) throw new Error('model_route_requires_replacement')
      return { purpose: route.purpose, revision: route.revision, candidates: candidates.map(candidate => ({ provider_instance_id: candidate.provider_instance_id, model: candidate.model ?? null })) }
    })
}
