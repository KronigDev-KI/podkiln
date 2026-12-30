import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { api } from '../lib/api.ts';
import { refresh, useVolumes } from '../lib/data.ts';
import type { Volume } from '../lib/types.ts';
import { Button, Confirm, Empty, IconButton, Loaded } from '../ui/kit.tsx';
import { Page } from '../ui/Shell.tsx';
import { useToast } from '../ui/toast.tsx';
import { VolumeDialog } from '../ui/VolumeDialog.tsx';

export function Volumes() {
  const { t, f } = useI18n();
  const v = t.volumes;
  const client = useQueryClient();
  const toast = useToast();
  const volumes = useVolumes();
  const [editing, setEditing] = useState<Volume | 'new' | null>(null);
  const [gone, setGone] = useState<Volume | null>(null);
  const users = (x: Volume) => x.pods.map((p) => p.name).join(', ');

  return (
    <Page
      title={t.nav.volumes}
      actions={
        <Button icon={Plus} kind="primary" onClick={() => setEditing('new')} aria-label={v.new}>
          {v.new}
        </Button>
      }
    >
      <Loaded query={volumes}>
        {volumes.data?.length === 0 ? (
          <Empty title={v.empty} lead={v.emptyLead}>
            <Button icon={Plus} kind="primary" onClick={() => setEditing('new')}>
              {v.new}
            </Button>
          </Empty>
        ) : (
          <>
            <p className="lead">{v.lead}</p>
            <ul className="list flat" aria-label={t.nav.volumes}>
              {volumes.data?.map((x) => (
                <li key={x.id}>
                  <div className="g">
                    <h3>{x.name}</h3>
                    <small>
                      <code>{x.path}</code>
                      <span>{x.pods.length > 0 ? v.usedBy(users(x)) : v.unused}</span>
                    </small>
                  </div>
                  <span className="size">{f.bytes(x.sizeBytes)}</span>
                  <IconButton icon={Pencil} label={`${v.rename}: ${x.name}`} onClick={() => setEditing(x)} />
                  <IconButton
                    icon={Trash2}
                    label={`${t.common.delete}: ${x.name}`}
                    onClick={() => (x.pods.length ? toast.error(v.inUse(users(x))) : setGone(x))}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </Loaded>
      {editing && <VolumeDialog {...(editing !== 'new' && { volume: editing })} onClose={() => setEditing(null)} />}
      <Confirm
        open={gone !== null}
        title={v.deleteTitle(gone?.name ?? '')}
        text={v.deleteText}
        action={t.common.delete}
        onClose={() => setGone(null)}
        onConfirm={async () => {
          try {
            await api.remove(`/admin/volumes/${gone?.id}`);
          } catch (e) {
            toast.error(e);
          }
          await refresh(client, ['volumes']);
        }}
      />
    </Page>
  );
}
