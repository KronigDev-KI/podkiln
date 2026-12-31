import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { Route, Switch } from 'wouter';
import { useI18n } from './i18n/index.tsx';
import { api, errorText, whenSignedOut } from './lib/api.ts';
import { Activity } from './pages/Activity.tsx';
import { AppPage } from './pages/AppForm.tsx';
import { Apps } from './pages/Apps.tsx';
import { Gate, Login, Setup } from './pages/Auth.tsx';
import { Images } from './pages/Images.tsx';
import { Models } from './pages/Models.tsx';
import { Overview } from './pages/Overview.tsx';
import { PodPage } from './pages/PodForm.tsx';
import { Pods } from './pages/Pods.tsx';
import { Settings } from './pages/Settings.tsx';
import { TemplatePage } from './pages/TemplateForm.tsx';
import { Templates } from './pages/Templates.tsx';
import { Volumes } from './pages/Volumes.tsx';
import { Button, ButtonLink, Empty } from './ui/kit.tsx';
import { Page, Shell } from './ui/Shell.tsx';
import { AppState } from './ui/state.tsx';

// Read now and then, so they are loaded only when somebody opens them.
const Reference = lazy(async () => ({ default: (await import('./pages/Reference.tsx')).Reference }));
const Wiki = lazy(async () => ({ default: (await import('./pages/Wiki.tsx')).Wiki }));

type Status = { setUp: boolean; signedIn: boolean };

function NotFound() {
  const { t } = useI18n();
  return (
    <Page title={t.common.notFound}>
      <Empty title="404" lead={t.common.notFound}>
        <ButtonLink href="/">{t.nav.overview}</ButtonLink>
      </Empty>
    </Page>
  );
}

export function App() {
  const { t } = useI18n();
  const client = useQueryClient();
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<Status>('/auth/status') });
  useEffect(
    () =>
      whenSignedOut(() => {
        if (client.getQueryData<Status>(['status'])?.signedIn === false) return;
        // Dialogs live outside of the page and would cover the login.
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        client.setQueryData<Status>(['status'], (old) => old && { ...old, signedIn: false });
      }),
    [client],
  );
  const opened = useRef(false);
  const done = () => client.invalidateQueries();

  if (!status.data) {
    if (!status.error) return null;
    return (
      <Gate title={t.common.offline} lead={errorText(status.error, t)}>
        <Button onClick={() => status.refetch()}>{t.common.retry}</Button>
      </Gate>
    );
  }
  if (!status.data.setUp) return <Setup onDone={done} />;
  const { signedIn } = status.data;
  if (!signedIn && !opened.current) return <Login onDone={done} />;
  opened.current = true;
  return (
    <>
      {!signedIn && <Login onDone={done} />}
      {/* Kept while signed out, so a half filled form survives. */}
      <div className="inside" hidden={!signedIn}>
        <Inside active={signedIn} />
      </div>
    </>
  );
}

function Inside({ active }: { active: boolean }) {
  return (
    <AppState>
      <Shell active={active}>
        <Suspense fallback={<p className="empty wait" />}>
          <Switch>
            <Route path="/" component={Overview} />
            <Route path="/apps" component={Apps} />
            <Route path="/apps/new">
              <AppPage />
            </Route>
            <Route path="/apps/:id">{({ id }) => <AppPage id={id} />}</Route>
            <Route path="/pods" component={Pods} />
            <Route path="/pods/new">
              <PodPage />
            </Route>
            <Route path="/pods/:id">{({ id }) => <PodPage id={id} />}</Route>
            <Route path="/activity" component={Activity} />
            <Route path="/templates" component={Templates} />
            <Route path="/templates/new">
              <TemplatePage />
            </Route>
            <Route path="/templates/:id">{({ id }) => <TemplatePage id={id} />}</Route>
            <Route path="/models" component={Models} />
            <Route path="/volumes" component={Volumes} />
            <Route path="/images" component={Images} />
            <Route path="/wiki">
              <Wiki />
            </Route>
            <Route path="/wiki/:page">{({ page }) => <Wiki page={page} />}</Route>
            <Route path="/reference">
              <Reference />
            </Route>
            <Route path="/reference/:id">{({ id }) => <Reference id={id} />}</Route>
            <Route path="/settings" component={Settings} />
            <Route component={NotFound} />
          </Switch>
        </Suspense>
      </Shell>
    </AppState>
  );
}
