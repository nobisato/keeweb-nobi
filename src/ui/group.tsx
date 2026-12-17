import { useState } from 'preact/hooks';
import * as V from '../core/vault';
import { t } from '../i18n';
import { ask, Dialog } from './parts';

interface Props {
    db: V.Db;
    groups: V.GroupInfo[];
    /** The group to change, or nothing to make a new one. */
    group?: V.GroupInfo;
    /** Where a new group goes unless something else is chosen. */
    inside?: string;
    onClose: () => void;
    onSave: (name: string, parentId: string | undefined) => void;
    onTrash: (final: boolean) => void;
}

export function GroupDialog({ db, groups, group, inside, onClose, onSave, onTrash }: Props) {
    const [name, setName] = useState(group?.name ?? '');
    const [parent, setParent] = useState(inside ?? '');
    const title = t(group ? 'editGroup' : 'newGroup');
    const filled = !!group && V.items(db).some((i) => group.ids.has(i.groupId));
    const final = !filled || !db.meta.recycleBinEnabled;
    return (
        <Dialog label={title} onClose={onClose}>
            <h2>{title}</h2>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    if (name.trim()) onSave(name.trim(), parent || undefined);
                }}
            >
                <div class="pass"><input autofocus value={name} placeholder={t('groupName')} aria-label={t('groupName')} onInput={(e) => setName(e.currentTarget.value)} spellcheck={false} /></div>
                {!group && groups.length > 0 && (
                    <label class="opt">
                        {t('groupInside')}
                        <select value={parent} onChange={(e) => setParent(e.currentTarget.value)}>
                            <option value="">{t('noGroup')}</option>
                            {groups.map((g) => <option value={g.id} key={g.id}>{'\u2003'.repeat(g.depth) + g.name}</option>)}
                        </select>
                    </label>
                )}
                <div class="btns">
                    {group && (
                        <button
                            type="button" class="link err"
                            onClick={async () => (await ask(t('askDelete', group.name), t(final ? 'askFinal' : 'askGroupBin'), t('delete'))) && onTrash(final)}
                        >
                            {t(final ? 'deleteGroup' : 'binGroup')}
                        </button>
                    )}
                    <button type="button" class="sec" onClick={onClose}>{t('cancel')}</button>
                    <button class="pri" disabled={!name.trim()}>{t('save')}</button>
                </div>
            </form>
        </Dialog>
    );
}
