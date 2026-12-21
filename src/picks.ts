import { copyFile, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Model } from './types';

const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie');
const path = join(dir, 'providers.json');
type Provider = {
  id: string;
  models?: string[];
  pickedFrom?: string[];
  noModels?: boolean;
  bestInFamily?: boolean;
  freeOnly?: boolean;
  match?: string[];
};
async function providers(): Promise<Provider[]> {
  return JSON.parse(await readFile(path, 'utf8')).providers;
}
export async function expandCatalog(
  list: Model[],
  gateway: string,
  keyed: boolean,
): Promise<Model[]> {
  const addr =
    process.env.MAGPIE_ADDR?.replace(/^(0\.0\.0\.0|\[::\]):/, '127.0.0.1:') || '127.0.0.1:3425';
  if (
    keyed ||
    gateway !== `http://${addr}` ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(gateway).hostname) ||
    !Bun.which('magpie')
  )
    return list;
  let entries: Provider[];
  try {
    entries = await providers();
  } catch {
    return list;
  }
  const models = [...list];
  const seen = new Set(list.map((m) => m.id));
  for (const p of entries) {
    if (
      !p.models?.length ||
      p.noModels ||
      p.freeOnly ||
      p.bestInFamily ||
      p.match?.length ||
      !list.some((m) => m.provider === p.id)
    )
      continue;
    for (const name of p.pickedFrom || []) {
      const id = `${p.id}/${name}`;
      if (seen.has(id) || p.models.includes(name)) continue;
      const model = extraModel(list, id);
      if (model) {
        models.push({ ...model, temporary: true });
        seen.add(id);
      }
    }
  }
  return models;
}

export async function changePicks(ids: string[], enable: boolean, attempted: string[] = []) {
  if (!ids.length) return;
  const entries = await providers();
  if (enable) {
    const settings = Bun.file(join(dir, 'settings.json'));
    if ((await settings.exists()) && (await settings.json()).picksJoin?.length)
      throw new Error(
        'Automatic agent selection (picksJoin) is enabled. Disable it before temporary tests.',
      );
    await copyFile(path, path + '.bak_fingerprint');
  }
  const failed: string[] = [];
  for (const provider of new Set(ids.map((id) => id.split('/')[0]))) {
    const p = entries.find((p) => p.id === provider);
    const names = ids
      .filter((id) => id.startsWith(provider + '/'))
      .map((id) => id.slice(provider.length + 1))
      .filter((n) => enable || p?.models?.includes(n));
    if (!names.length) continue;
    if (
      !p?.models?.length ||
      p.bestInFamily ||
      p.freeOnly ||
      p.noModels ||
      p.match?.length ||
      (enable && names.some((n) => p.models!.includes(n) || !p.pickedFrom?.includes(n))) ||
      (!enable && p.models.every((n) => names.includes(n)))
    ) {
      failed.push(provider);
      continue;
    }
    if (enable) attempted.push(...names.map((n) => provider + '/' + n));
    const proc = Bun.spawn(
      ['magpie', 'provider', 'models', provider, ...names.map((n) => (enable ? '+' : '-') + n)],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    if ((await proc.exited) !== 0) failed.push(provider);
  }
  if (failed.length)
    throw new Error(
      `Failed to ${enable ? 'enable' : 'restore'} models for ${failed.join(', ')}. Check Magpie provider settings.`,
    );
}
import { extraModel } from './extra-model';
