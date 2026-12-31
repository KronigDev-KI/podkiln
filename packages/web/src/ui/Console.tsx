import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText } from '../lib/api.ts';
import type { PodView } from '../lib/data.ts';
import type { ExecResult } from '../lib/types.ts';
import { Button } from './kit.tsx';

type Run = { id: number; line: string; container: string; result?: ExecResult; error?: string };
let runId = 0;

/** Runs one command after another in a container. Each starts a shell of its own, so nothing carries over. */
export function Console({ pod, container }: { pod: PodView; container: string }) {
  const { t } = useI18n();
  const [line, setLine] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  /** Which earlier command the arrow keys are at. */
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const up = pod.state === 'ready' || pod.state === 'starting';

  useEffect(() => {
    box.current?.scrollTo(0, box.current.scrollHeight);
  }, [runs]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!line.trim() || busy) return;
    const run: Run = { id: runId++, line, container };
    setRuns((old) => [...old, run].slice(-50));
    setAt(Math.min(runs.length + 1, 50));
    setLine('');
    setBusy(true);
    let end: Partial<Run>;
    try {
      const input = { command: ['/bin/sh', '-c', line], container };
      end = { result: await api.post<ExecResult>(`/admin/pods/${pod.id}/exec`, input) };
    } catch (e) {
      end = { error: errorText(e, t) };
    }
    setRuns((old) => old.map((r) => (r.id === run.id ? { ...r, ...end } : r)));
    setBusy(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step || runs.length === 0) return;
    e.preventDefault();
    const next = Math.min(runs.length, Math.max(0, at + step));
    setAt(next);
    setLine(runs[next]?.line ?? '');
  };

  return (
    <>
      <div className="out" ref={box} role="log">
        {runs.length === 0 && <p className="empty">{up ? t.pods.consoleLead : t.pods.consoleOff}</p>}
        {runs.map((r) => (
          <pre key={r.id}>
            <b>
              {pod.template.sidecars.length > 0 && `${r.container} `}$ {r.line}
            </b>
            {r.result?.output}
            {r.error && <small className="bad">{r.error}</small>}
            {r.result && !r.result.output && r.result.exitCode === 0 && <small>{t.pods.noOutput}</small>}
            {r.result?.truncated && <small>{t.pods.cut}</small>}
            {r.result?.exitCode === null && <small className="warn">{t.pods.goesOn}</small>}
            {Boolean(r.result?.exitCode) && <small className="bad">{t.pods.exit(r.result?.exitCode ?? 0)}</small>}
          </pre>
        ))}
      </div>
      <form className="line" noValidate onSubmit={submit}>
        <input
          type="text"
          className="mono"
          aria-label={t.pods.command}
          placeholder={t.pods.command}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={line}
          disabled={!up}
          onKeyDown={onKeyDown}
          onChange={(e) => setLine(e.target.value)}
        />
        <Button type="submit" busy={busy} disabled={!up || !line.trim()}>
          {t.pods.run}
        </Button>
      </form>
    </>
  );
}
