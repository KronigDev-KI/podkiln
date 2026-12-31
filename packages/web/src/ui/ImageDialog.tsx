import { Dialog } from '@base-ui/react/dialog';
import { BuildInput, GitBuildInput } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api, errorText, upload } from '../lib/api.ts';
import { refresh } from '../lib/data.ts';
import type { Build } from '../lib/types.ts';
import { type Errors, validate } from '../lib/validate.ts';
import { Button, Field } from './kit.tsx';
import { useToast } from './toast.tsx';

const SOURCES = ['git', 'files', 'image'] as const;

/** Three ways to an image that does not come from a registry. */
export function ImageDialog({ onClose, onBuild }: { onClose(): void; onBuild(build: Build): void }) {
  const { t, f } = useI18n();
  const m = t.images;
  const client = useQueryClient();
  const toast = useToast();
  const [source, setSource] = useState<(typeof SOURCES)[number]>('git');
  const [git, setGit] = useState('');
  const [image, setImage] = useState('');
  const [dockerfile, setDockerfile] = useState('Dockerfile');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Share of the file that arrived; null while nothing is sent. */
  const [sent, setSent] = useState<number | null>(null);
  const abort = useRef<AbortController>(null);
  // Closing the dialog stops the upload.
  useEffect(() => () => abort.current?.abort(), []);

  const send = <T,>(path: string, body: File) => {
    abort.current = new AbortController();
    setSent(0);
    return upload<T>(path, body, setSent, abort.current.signal);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFailed(undefined);
    const input = { image: image.trim(), dockerfile, ...(source === 'git' && { git }) };
    const checked =
      source === 'image' ? null : source === 'git' ? validate(GitBuildInput, input, t) : validate(BuildInput, input, t);
    const wrong: Errors = {
      ...(checked && 'errors' in checked && checked.errors),
      ...(source !== 'git' && !file && { file: t.invalid.file }),
    };
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    setBusy(true);
    try {
      if (source === 'image') {
        const { images } = await send<{ images: string[] }>('/admin/images/import', file as File);
        toast.info(m.loaded(images.join(', ')));
        await refresh(client, ['images']);
      } else {
        const build =
          source === 'git'
            ? await api.post<Build>('/admin/images/builds', input)
            : await send<Build>(
                `/admin/images/builds/files?${new URLSearchParams({ image: input.image, dockerfile })}`,
                file as File,
              );
        await refresh(client, ['images']);
        onBuild(build);
      }
      onClose();
    } catch (e) {
      if (abort.current?.signal.aborted) return;
      setFailed(errorText(e, t));
      setSent(null);
      setBusy(false);
    }
  };

  return (
    // A click next to it must not end an upload of many gigabytes.
    <Dialog.Root open onOpenChange={(open) => !open && onClose()} disablePointerDismissal={busy}>
      <Dialog.Portal>
        <Dialog.Backdrop className="veil" />
        <Dialog.Popup className="dlg">
          <form noValidate onSubmit={submit}>
            <header>
              <div>
                <Dialog.Title>{m.add}</Dialog.Title>
                <Dialog.Description>{m.about[source]}</Dialog.Description>
              </div>
            </header>
            <div className="body">
              <fieldset className="seg" aria-label={m.source} disabled={busy}>
                {SOURCES.map((s) => (
                  <button key={s} type="button" aria-pressed={s === source} onClick={() => setSource(s)}>
                    {m.sources[s]}
                  </button>
                ))}
              </fieldset>
              {source === 'git' ? (
                <Field label={m.git} hint={m.gitHint} error={errors.git}>
                  {(p) => (
                    <input
                      {...p}
                      type="text"
                      inputMode="url"
                      className="mono"
                      placeholder="https://github.com/name/tool.git"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      disabled={busy}
                      value={git}
                      onChange={(e) => setGit(e.target.value)}
                    />
                  )}
                </Field>
              ) : (
                <Field
                  key={source}
                  label={source === 'files' ? m.archive : m.file}
                  hint={source === 'files' ? m.archiveHint : m.fileHint}
                  error={errors.file}
                >
                  {(p) => (
                    <input
                      {...p}
                      type="file"
                      accept=".tar,.tgz,.gz,.bz2,.xz,.zst"
                      disabled={busy}
                      onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                    />
                  )}
                </Field>
              )}
              {source !== 'image' && (
                <>
                  <Field label={m.name} hint={m.nameHint} error={errors.image}>
                    {(p) => (
                      <input
                        {...p}
                        type="text"
                        className="mono"
                        placeholder="my-tool:1"
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        disabled={busy}
                        value={image}
                        onChange={(e) => setImage(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label={m.dockerfile} error={errors.dockerfile}>
                    {(p) => (
                      <input
                        {...p}
                        type="text"
                        className="mono"
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        disabled={busy}
                        value={dockerfile}
                        onChange={(e) => setDockerfile(e.target.value)}
                      />
                    )}
                  </Field>
                </>
              )}
              {sent !== null && (
                <div className="load">
                  <div
                    className="track"
                    role="progressbar"
                    aria-label={file?.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.floor(sent * 100)}
                  >
                    <i style={{ transform: `scaleX(${sent})` }} />
                  </div>
                  <small>{sent < 1 ? m.sent(f.num(Math.floor(sent * 100))) : m.unpacking}</small>
                </div>
              )}
              {failed && (
                <p className="bad" role="alert">
                  {failed}
                </p>
              )}
            </div>
            <footer>
              <span className="g" />
              <Button onClick={onClose}>{t.common.cancel}</Button>
              <Button type="submit" kind="primary" busy={busy}>
                {source === 'image' ? m.load : m.build}
              </Button>
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
