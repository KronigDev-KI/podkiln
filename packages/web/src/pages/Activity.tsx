import { useI18n } from '../i18n/index.tsx';
import { useAudit } from '../lib/data.ts';
import type { AuditEntry } from '../lib/types.ts';
import { Events } from '../ui/Events.tsx';
import { Button, Empty, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';

export function Activity() {
  const { t, f } = useI18n();
  const audit = useAudit();
  const entries = audit.data?.pages.flat() ?? [];
  const days = new Map<string, AuditEntry[]>();
  for (const e of entries) {
    const day = f.day(e.at);
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  return (
    <Page title={t.nav.activity}>
      <Loaded query={audit}>
        {entries.length === 0 && <Empty title={t.activity.empty} lead={t.activity.emptyLead} />}
        {[...days].map(([day, list]) => (
          <section className="day" key={day}>
            <h2>{day}</h2>
            <Events entries={list} />
          </section>
        ))}
        {audit.hasNextPage && (
          <Button busy={audit.isFetchingNextPage} onClick={() => audit.fetchNextPage()}>
            {t.activity.more}
          </Button>
        )}
      </Loaded>
    </Page>
  );
}
