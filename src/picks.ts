import { copyFile, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Account, AccountPick, Model } from './types';
import { extraModel } from './extra-model';

const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie');
const path = join(dir, 'providers.json');
type Provider = {
  id: string;
  models?: string[];
  pickedFrom?: string[];
  accountModels?: Record<string, string[]>;
  noModels?: boolean;
  bestInFamily?: boolean;
  freeOnly?: boolean;
  match?: string[];
};
export type AttemptedPicks = {
  models: string[];
  accounts: AccountPick[];
};
async function providers(): Promise<Provider[]> {
  return JSON.parse(await readFile(path, 'utf8')).providers;
}
export async function expandCatalog(
  list: Model[],
  accountList: Account[],
  gateway: string,
  keyed: boolean,
): Promise<{ models: Model[]; accounts: Account[] }> {
  const addr =
    process.env.MAGPIE_ADDR?.replace(/^(0\.0\.0\.0|\[::\]):/, '127.0.0.1:') || '127.0.0.1:3425';
  if (
    keyed ||
    gateway !== `http://${addr}` ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(gateway).hostname) ||
    !Bun.which('magpie')
  )
    return { models: list, accounts: accountList };
  let entries: Provider[];
  try {
    entries = await providers();
  } catch {
    return { models: list, accounts: accountList };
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
  const byProvider = new Map(entries.map((p) => [p.id, p]));
  const accounts = accountList.map((a) => {
    const allowed = byProvider.get(a.provider)?.accountModels?.[a.id];
    return allowed?.length ? { ...a, allowedModels: allowed.map((n) => `${a.provider}/${n}`) } : a;
  });
  return { models, accounts };
}

export async function changePicks(
  ids: string[],
  accountItems: AccountPick[],
  enable: boolean,
  attempted: AttemptedPicks = { models: [], accounts: [] },
) {
  if (!ids.length && !accountItems.length) return;
  const entries = await providers();
  if (enable) {
    if (ids.length) {
      const settings = Bun.file(join(dir, 'settings.json'));
      if ((await settings.exists()) && (await settings.json()).picksJoin?.length)
        throw new Error(
          'Automatic agent selection (picksJoin) is enabled. Disable it before temporary tests.',
        );
    }
    await copyFile(path, path + '.bak_fingerprint');
  }
  const failed: string[] = [];
  const runModels = async () => {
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
      if (enable) attempted.models.push(...names.map((n) => provider + '/' + n));
      const proc = Bun.spawn(
        ['magpie', 'provider', 'models', provider, ...names.map((n) => (enable ? '+' : '-') + n)],
        { stdout: 'ignore', stderr: 'ignore' },
      );
      if ((await proc.exited) !== 0) failed.push(provider);
    }
  };
  const runAccounts = async () => {
    const grouped = new Map<string, { provider: string; account: string; names: string[] }>();
    for (const item of accountItems) {
      const slash = item.model.indexOf('/');
      if (slash <= 0) continue;
      const provider = item.model.slice(0, slash);
      const name = item.model.slice(slash + 1);
      const key = `${provider}\0${item.account}`;
      const entry = grouped.get(key) || { provider, account: item.account, names: [] };
      if (!entry.names.includes(name)) entry.names.push(name);
      grouped.set(key, entry);
    }
    for (const { provider, account, names } of grouped.values()) {
      const p = entries.find((p) => p.id === provider);
      const current = p?.accountModels?.[account];
      if (!current?.length) continue;
      const next = enable
        ? [...current, ...names.filter((n) => !current.includes(n))]
        : current.filter((n) => !names.includes(n));
      if (enable) {
        const added = names.filter((n) => !current.includes(n));
        if (!added.length) continue;
        attempted.accounts.push(...added.map((n) => ({ account, model: `${provider}/${n}` })));
      } else if (next.length === current.length || !next.length) {
        if (!next.length) failed.push(`${provider}/${account}`);
        continue;
      }
      const proc = Bun.spawn(['magpie', 'provider', 'account-models', provider, account, ...next], {
        stdout: 'ignore',
        stderr: 'ignore',
      });
      if ((await proc.exited) !== 0) failed.push(`${provider}/${account}`);
    }
  };
  if (enable) {
    await runModels();
    await runAccounts();
  } else {
    await runAccounts();
    await runModels();
  }
  if (failed.length)
    throw new Error(
      `Failed to ${enable ? 'enable' : 'restore'} models for ${failed.join(', ')}. Check Magpie provider settings.`,
    );
}
