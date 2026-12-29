import { Menu } from '@base-ui/react/menu';
import { TemplateExport } from '@podkiln/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Ellipsis, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { useI18n } from '../i18n/index.tsx';
import { about } from '../lib/about.ts';
import { api } from '../lib/api.ts';
import { refresh, useTemplates } from '../lib/data.ts';
import type { Template } from '../lib/types.ts';
import { ImportDialog } from '../ui/ImportDialog.tsx';
import { Button, ButtonLink, Confirm, Empty, Glyph, IconButton, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';

export function Templates() {
  const { t, f } = useI18n();
  const client = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const templates = useTemplates();
  const [gone, setGone] = useState<Template | null>(null);
  const [incoming, setIncoming] = useState<TemplateExport | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = async (picked: File) => {
    const parsed = TemplateExport.safeParse(
      await picked
        .text()
        .then(JSON.parse)
        .catch(() => null),
    );
    if (!parsed.success) return toast.error(t.templates.badFile);
    setIncoming(parsed.data);
  };
  const accept = async () => {
    try {
      await api.post('/admin/templates/import', incoming);
      await refresh(client, ['templates']);
      toast.info(t.templates.imported);
    } catch (e) {
      toast.error(e);
    }
  };
  const save = async (x: Template) => {
    try {
      const text = JSON.stringify(await api.get(`/admin/templates/${x.id}/export`), null, 2);
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const name = x.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
      Object.assign(document.createElement('a'), { href: url, download: `${name}.podkiln.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <Page
      title={t.nav.templates}
      actions={
        <>
          <Button icon={Upload} onClick={() => file.current?.click()}>
            {t.templates.import}
          </Button>
          <ButtonLink href="/templates/new" icon={Plus} kind="primary">
            {t.templates.new}
          </ButtonLink>
        </>
      }
    >
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = '';
          if (picked) void load(picked);
        }}
      />
      <Loaded query={templates}>
        {templates.data?.length === 0 ? (
          <Empty title={t.templates.empty} lead={t.templates.emptyLead} />
        ) : (
          <>
            <p className="lead">{t.templates.lead}</p>
            <ul className="list">
              {templates.data?.map((x) => (
                <li key={x.id}>
                  <Glyph icon={x.spec.icon ?? null} adapter={x.spec.adapter} />
                  <div className="g">
                    <h3>{about(x, t).name}</h3>
                    {about(x, t).text && <p>{about(x, t).text}</p>}
                    <small>
                      <code>{x.spec.image.replace(/@sha256:.*/, '')}</code>
                      {x.spec.memoryMB > 0 && <span>{f.gb(x.spec.memoryMB)}</span>}
                      {x.spec.env.length > 0 && <span>{t.templates.vars(x.spec.env.length)}</span>}
                      {x.builtin && <span>{t.templates.builtin}</span>}
                      {x.builtin && x.builtin !== 'blank' && !x.tested && (
                        <span className="warn">{t.templates.untested}</span>
                      )}
                    </small>
                  </div>
                  <ButtonLink href={`/pods/new?template=${x.id}`}>{t.templates.use}</ButtonLink>
                  <Menu.Root>
                    <Menu.Trigger render={<IconButton icon={Ellipsis} label={`${t.common.actions}: ${x.name}`} />} />
                    <Menu.Portal>
                      <Menu.Positioner align="end" sideOffset={6} className="pos">
                        <Menu.Popup className="menu">
                          <Menu.Item onClick={() => navigate(`/templates/${x.id}`)}>
                            <Pencil className="ic" aria-hidden />
                            {t.common.edit}
                          </Menu.Item>
                          <Menu.Item onClick={() => void save(x)}>
                            <Download className="ic" aria-hidden />
                            {t.templates.export}
                          </Menu.Item>
                          <Menu.Item className="bad" onClick={() => setGone(x)}>
                            <Trash2 className="ic" aria-hidden />
                            {t.common.delete}
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.Root>
                </li>
              ))}
            </ul>
          </>
        )}
      </Loaded>
      {incoming && <ImportDialog file={incoming} onClose={() => setIncoming(null)} onConfirm={accept} />}
      <Confirm
        open={gone !== null}
        title={t.templates.deleteTitle(gone?.name ?? '')}
        text={t.templates.deleteText}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={async () => {
          try {
            await api.remove(`/admin/templates/${gone?.id}`);
          } catch (e) {
            toast.error(e);
          }
          await refresh(client, ['templates', 'pods']);
        }}
      />
    </Page>
  );
}
