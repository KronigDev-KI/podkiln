import type { EnvVar } from '@podkiln/shared';
import { decryptSecret, encryptSecret } from './secrets.ts';

export type MaskedEnvVar = EnvVar & { set?: boolean };

/** Encrypts secret values. A secret sent without a value keeps the stored one. */
export function sealEnv(env: EnvVar[], stored: EnvVar[], key: Buffer): EnvVar[] {
  return env.map((e) => {
    if (e.kind !== 'secret') return e;
    if (e.value === '') return { name: e.name, kind: e.kind };
    if (e.value !== undefined) return { ...e, value: encryptSecret(e.value, key) };
    const old = stored.find((s) => s.name === e.name && s.kind === 'secret')?.value;
    return old === undefined ? { name: e.name, kind: e.kind } : { ...e, value: old };
  });
}

export function openEnv(env: EnvVar[], key: Buffer): EnvVar[] {
  return env.map((e) =>
    e.kind === 'secret' && e.value !== undefined ? { ...e, value: decryptSecret(e.value, key) } : e,
  );
}

export function maskEnv(env: EnvVar[]): MaskedEnvVar[] {
  return env.map((e) => (e.kind === 'secret' ? { name: e.name, kind: e.kind, set: e.value !== undefined } : e));
}
