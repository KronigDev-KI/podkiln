import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { type PodView, useApps, usePodViews } from '../lib/data.ts';
import type { App } from '../lib/types.ts';
import { AppHead, activePod, ModelPicker } from '../ui/AppCard.tsx';
import { ButtonLink, CopyButton, Empty, Loaded } from '../ui/kit.tsx';
import { PodAction } from '../ui/PodTable.tsx';
import { Page } from '../ui/Shell.tsx';

export const useEndpoint = (appId: string) =>
  useQuery({
    queryKey: ['endpoint', appId],
    queryFn: () => api.get<{ path: string }>(`/admin/apps/${appId}/endpoint`),
  });

function Card({ app, pods, freeMB }: { app: App; pods: PodView[]; freeMB: number }) {
  const { t } = useI18n();
  const { data } = useEndpoint(app.id);
  const active = activePod(app, pods);
  return (
    <article className="app">
      <AppHead app={app} pods={pods} />
      <ModelPicker app={app} pods={pods} freeMB={freeMB} />
      <div className="kv">
        <span>{t.apps.address}</span>
        {/* The part after /e/ is secret, so the page shows only its start. */}
        <code>{data ? `${location.host}${data.path.slice(0, 7)}••••••••` : '…'}</code>
        <CopyButton text={data && `${location.origin}${data.path}`} label={t.apps.copyAddress} />
      </div>
      <div className="kv">
        <span>{t.apps.rule}</span>
        <p>{t.policy[app.policy ?? 'global']}</p>
      </div>
      <footer>
        {active && <PodAction pod={active} />}
        <ButtonLink href={`/apps/${app.id}`} icon={Pencil}>
          {t.common.edit}
        </ButtonLink>
      </footer>
    </article>
  );
}

export function Apps() {
  const { t } = useI18n();
  const apps = useApps();
  const { list, host } = usePodViews();
  return (
    <Page
      title={t.nav.apps}
      actions={
        <ButtonLink href="/apps/new" icon={Plus} kind="primary">
          {t.apps.new}
        </ButtonLink>
      }
    >
      <Loaded query={apps}>
        {apps.data?.length === 0 ? (
          <Empty title={t.apps.empty} lead={t.apps.emptyLead} />
        ) : (
          <>
            <p className="lead">{t.apps.lead}</p>
            <div className="apps full">
              {apps.data?.map((a) => (
                <Card key={a.id} app={a} pods={list} freeMB={host?.memory.freeMB ?? 0} />
              ))}
            </div>
          </>
        )}
      </Loaded>
    </Page>
  );
}
