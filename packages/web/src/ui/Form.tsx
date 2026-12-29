import type { ReactNode } from 'react';
import { useI18n } from '../i18n/index.tsx';
import type { Errors } from '../lib/validate.ts';
import { Button, ButtonLink } from './kit.tsx';

export function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="sec">
      <div>
        <h2>{title}</h2>
        {lead && <p>{lead}</p>}
      </div>
      <div className="fields">{children}</div>
    </section>
  );
}

/** Goes to the first field with a problem, also when it sits in a closed section. */
export function showFirstError(): void {
  requestAnimationFrame(() => {
    const field = document.querySelector<HTMLElement>('form [aria-invalid=true], form .bad');
    field?.closest('details')?.setAttribute('open', '');
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
  });
}

export function Form({
  back,
  busy,
  errors,
  submit,
  onSubmit,
  extra,
  children,
}: {
  back: string;
  busy: boolean;
  errors: Errors;
  submit: string;
  onSubmit(): void;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <form
      className="form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      {children}
      <footer className="bottom">
        {extra}
        <p className="bad g" role="alert">
          {Object.keys(errors).length > 0 && t.invalid.summary}
        </p>
        <ButtonLink href={back}>{t.common.cancel}</ButtonLink>
        <Button type="submit" kind="primary" busy={busy}>
          {submit}
        </Button>
      </footer>
    </form>
  );
}
