import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import {
  AudioLines,
  Box,
  Check,
  ChevronDown,
  Clapperboard,
  CodeXml,
  Copy,
  Image,
  LoaderCircle,
  type LucideIcon,
  MessageSquareText,
} from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  type SelectHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { copyText } from '../lib/clipboard.ts';
import type { PodView } from '../lib/data.ts';
import { duration } from '../lib/format.ts';
import { useToast } from './toast.tsx';

export const ICONS: Record<string, LucideIcon> = {
  message: MessageSquareText,
  image: Image,
  video: Clapperboard,
  audio: AudioLines,
  code: CodeXml,
  box: Box,
};

type Look = { icon?: LucideIcon; kind?: 'primary' | 'ghost' | 'danger' | undefined; small?: boolean; busy?: boolean };
const look = ({ kind, small }: Look, more = '') =>
  ['b', kind === 'primary' && 'pri', kind === 'ghost' && 'ghost', kind === 'danger' && 'danger', small && 'sm', more]
    .filter(Boolean)
    .join(' ');

export function Button({
  icon: Icon,
  kind,
  small,
  busy,
  children,
  className,
  disabled,
  ...rest
}: Look & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={look({ kind, ...(small && { small }) }, className)}
    >
      {busy ? <LoaderCircle className="ic spin" aria-hidden /> : Icon && <Icon className="ic" aria-hidden />}
      <span>{children}</span>
    </button>
  );
}

/** Forwards what it gets, so menus and dialogs can use it as their trigger. */
export function IconButton({
  icon: Icon,
  label,
  className = '',
  ...rest
}: { icon: LucideIcon; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={`b ghost only ${className}`} aria-label={label} title={label}>
      <Icon className="ic" aria-hidden />
    </button>
  );
}

export function ButtonLink({ href, icon: Icon, kind, small, children }: Look & { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={look({ kind, ...(small && { small }) })}>
      {Icon && <Icon className="ic" aria-hidden />}
      <span>{children}</span>
    </Link>
  );
}

export function Glyph({
  icon,
  adapter,
  color,
}: {
  icon?: string | null;
  adapter?: string;
  color?: string | undefined;
}) {
  const Icon = ICONS[icon ?? ''] ?? (adapter === 'comfyui' ? Image : adapter === 'koboldcpp' ? MessageSquareText : Box);
  return (
    <span className="glyph" style={color ? ({ '--c': color } as CSSProperties) : undefined}>
      <Icon className="ic" aria-hidden />
    </span>
  );
}

export function State({ pod }: { pod: PodView | undefined }) {
  const { t } = useI18n();
  const status = pod?.status ?? 'off';
  return (
    <span className={`state ${status}`}>
      <i />
      {t.state[status]}
    </span>
  );
}

/** What a pod is doing beyond its state, in words. */
export function useStateNote(): (pod: PodView, pull?: number) => string | null {
  const { t, f } = useI18n();
  return (pod, pull) => {
    if (pull !== undefined) return t.pulling(f.num(pull));
    if (pod.status === 'error')
      return (t.errors as Record<string, string>)[pod.error ?? ''] ?? pod.error ?? t.errors.pod_failed;
    if (pod.status === 'idle' && pod.live && pod.live.idleSec >= 60) return t.unusedFor(duration(pod.live.idleSec, t));
    return null;
  };
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  children: (props: { id: string; 'aria-describedby': string; 'aria-invalid': boolean }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': `${id}-hint`, 'aria-invalid': Boolean(error) })}
      <small id={`${id}-hint`} className={error ? 'bad' : ''}>
        {error ?? hint}
      </small>
    </div>
  );
}

export function Select({
  options,
  ...rest
}: { options: Record<string, string> } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="select">
      <select {...rest}>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown className="ic" aria-hidden />
    </span>
  );
}

export function NumberInput({
  value,
  onChange,
  unit,
  scale = 1,
  ...rest
}: {
  value: number | null;
  onChange(value: number | null): void;
  unit?: string;
  /** How many of the stored unit make one of the shown unit, such as 1024 MB for a GB. */
  scale?: number;
  id?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const show = (v: number | null) =>
    v === null || Number.isNaN(v) ? '' : String(scale === 1 ? v : Math.round((v / scale) * 100) / 100);
  const [text, setText] = useState(() => show(value));
  const own = useRef(value);
  if (own.current !== value) {
    // Changed by something else than typing here.
    own.current = value;
    setText(show(value));
  }
  return (
    <span className="number">
      <input
        type="number"
        inputMode="decimal"
        {...rest}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          own.current = e.target.value === '' ? null : Number(e.target.value) * scale;
          if (own.current !== null && scale !== 1) own.current = Math.round(own.current);
          onChange(own.current);
        }}
      />
      {unit && <span>{unit}</span>}
    </span>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange(checked: boolean): void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="toggle">
      <span>
        <b id={id}>{label}</b>
        {hint && <small id={`${id}-hint`}>{hint}</small>}
      </span>
      <BaseSwitch.Root
        className="switch"
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled ?? false}
        aria-labelledby={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
      >
        <BaseSwitch.Thumb className="thumb" />
      </BaseSwitch.Root>
    </div>
  );
}

export function CopyButton({ text, label }: { text: string | undefined; label: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <IconButton
      icon={done ? Check : Copy}
      label={done ? t.common.copied : label}
      disabled={text === undefined}
      onClick={async () => {
        if (await copyText(text ?? '')) setDone(true);
        else toast.error(t.common.copyFailed);
      }}
    />
  );
}

export function Empty({ title, lead, children }: { title: string; lead: string; children?: ReactNode }) {
  return (
    <div className="blank">
      <h2>{title}</h2>
      <p>{lead}</p>
      {children && <div className="row">{children}</div>}
    </div>
  );
}

/** Shows the content once it is there, and says so when it cannot be loaded. */
export function Loaded({
  query,
  children,
}: {
  query: { isPending: boolean; error: unknown; data?: unknown; refetch?: () => unknown };
  children: ReactNode;
}) {
  const { t } = useI18n();
  if (query.isPending) return <p className="empty wait">{t.common.loading}</p>;
  // A refresh that failed must not take away what is there, least of all a half filled form.
  if (query.error && query.data === undefined)
    return (
      <div className="blank">
        <p>{t.common.failed}</p>
        {query.refetch && <Button onClick={() => query.refetch?.()}>{t.common.retry}</Button>}
      </div>
    );
  return children;
}

/** Asks before something is gone for good. */
export function Confirm({
  open,
  title,
  text,
  action,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  text: string;
  action: string;
  onClose(): void;
  onConfirm(): Promise<unknown>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="veil" />
        <AlertDialog.Popup className="dlg narrow">
          <header>
            <div>
              <AlertDialog.Title>{title}</AlertDialog.Title>
              <AlertDialog.Description>{text}</AlertDialog.Description>
            </div>
          </header>
          <footer>
            <span className="g" />
            <Button onClick={onClose}>{t.common.cancel}</Button>
            <Button
              kind="danger"
              busy={busy}
              onClick={async () => {
                setBusy(true);
                await onConfirm().finally(() => setBusy(false));
                onClose();
              }}
            >
              {action}
            </Button>
          </footer>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
