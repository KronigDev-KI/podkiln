import { request } from 'undici';
import type { StartRequest } from './coordinator/coordinator.ts';
import type { AppService } from './services/apps.ts';
import type { PodService } from './services/pods.ts';
import type { SettingsService } from './services/settings.ts';

/** Tells the configured address that a request needs an answer. Failures only end up in the log. */
export async function sendAskWebhook(
  r: StartRequest,
  d: { settings: SettingsService; pods: PodService; apps: AppService },
): Promise<void> {
  const { webhookUrl } = await d.settings.get();
  if (!webhookUrl) return;
  const name = async (id: string) => (await d.pods.row(id)).name;
  const body = {
    event: 'confirmation_needed',
    requestId: r.id,
    pod: await name(r.podId),
    app: r.appId ? (await d.apps.get(r.appId)).name : null,
    wouldStop: await Promise.all(r.proposal.map(name)),
    expiresAt: r.expiresAt,
  };
  const res = await request(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  await res.body.dump();
}
