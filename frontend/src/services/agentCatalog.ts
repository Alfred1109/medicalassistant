import { API_COLLECTION_PATHS } from '../config/apiPaths';
import type { Agent } from '../store/slices/agentSlice';
import http from './httpClient';

// Both the picker and the catalog must include custom agents beyond page one.
export async function loadAgentCatalog(signal?: AbortSignal) {
  const agents = new Map<string, Agent>();
  const limit = 100;
  for (let skip = 0; ; skip += limit) {
    const { data } = await http.get<Agent[]>(API_COLLECTION_PATHS.AGENTS, {
      signal, params: { skip, limit },
    });
    if (!Array.isArray(data)) throw Error('Invalid agents');
    const before = agents.size;
    for (const agent of data) {
      if (/^(?:[a-f0-9]{24}|builtin-[a-z]+)$/i.test(agent?._id) && typeof agent.name === 'string' && agent.name.trim()) {
        agents.set(agent._id, agent);
      }
    }
    if (data.length < limit) return [...agents.values()];
    if (agents.size === before) throw Error('Agent page did not advance');
  }
}
