import { Plus } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { usePodViews } from '../lib/data.ts';
import { ButtonLink, Empty, Loaded } from '../ui/kit.tsx';
import { PodTable } from '../ui/PodTable.tsx';
import { Page } from '../ui/Shell.tsx';

export function Pods() {
  const { t } = useI18n();
  const { list, host, ...query } = usePodViews();
  const sorted = [...list].sort((a, b) => Number(b.live !== null) - Number(a.live !== null));
  return (
    <Page
      title={t.nav.pods}
      actions={
        <ButtonLink href="/pods/new" icon={Plus} kind="primary">
          {t.pods.new}
        </ButtonLink>
      }
    >
      <Loaded query={query}>
        {list.length === 0 ? (
          <Empty title={t.pods.empty} lead={t.pods.emptyLead}>
            <ButtonLink href="/templates">{t.nav.templates}</ButtonLink>
          </Empty>
        ) : (
          <PodTable pods={sorted} totalMB={host?.memory.totalMB ?? 0} />
        )}
      </Loaded>
    </Page>
  );
}
