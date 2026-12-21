import type { Model } from './types';
export function extraModel(list: Model[], id: string): Model | undefined {
  if (id.length > 256 || !/^[\w.-]+\/[\w][\w.:+@/-]*$/.test(id) || id.includes('..')) return;
  const provider = id.split('/')[0];
  const peer = list.find((m) => m.provider === provider && !m.temporary);
  if (!peer) return;
  return {
    id,
    provider,
    name: id.slice(provider.length + 1),
    efforts: [],
    nativeEndpoints: peer.nativeEndpoints,
  };
}
