/**
 * Контакты поставщика для приглашений (ревью 22.11, M-19; T2.2): справочник
 * тендерного модуля `contacts` — не карточка контрагента БЗО (её закупщик
 * править не вправе). Правит держатель узла `tender.prospects` по своему
 * признаку: «Добавить» — `create`, «Изменить» и «Скрыть/Вернуть» — `edit`;
 * без признака кнопок нет (сервер всё равно ответит 403).
 *
 * Адрес сервер хранит нижним регистром и не даёт завести второй такой же у
 * того же контрагента (422 по полю `email`) — текст поля показывается под
 * ним. Скрытый контакт (`is_active=false`) в выборе адреса не участвует, но
 * его можно вернуть; приглашения хранят копию адреса и правкой не задеваются.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Pencil, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { fieldErrorsOf, reportFormError } from '../core/fieldErrors';
import { tendersApi, type ContactInput, type SupplierContact } from './api';

interface Props {
  counterpartyId: string;
  contacts: SupplierContact[];
  canCreate: boolean;
  canEdit: boolean;
  /** Справочник изменился — перечитать список; новый контакт — выбрать его. */
  onChanged: (saved?: SupplierContact) => void;
}

const EMPTY: ContactInput = { email: '', name: '', phone: '', is_primary: false };

function ContactForm({
  initial, busy, errors, onSubmit, onCancel,
}: {
  initial: ContactInput;
  busy: boolean;
  errors: Record<string, string>;
  onSubmit: (value: ContactInput) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const set = (patch: Partial<ContactInput>) => setValue((current) => ({ ...current, ...patch }));
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3" data-testid="contact-form">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="contact-email">{t('tender.contacts.email', 'E-mail')}</Label>
          <Input id="contact-email" type="email" value={value.email} autoComplete="off"
            aria-invalid={Boolean(errors.email)}
            onChange={(event) => set({ email: event.target.value })} />
          {errors.email && <p className="text-xs text-destructive">{errors.email}</p>}
        </div>
        <div className="space-y-1">
          <Label htmlFor="contact-name">{t('tender.contacts.name', 'Контактное лицо')}</Label>
          <Input id="contact-name" value={value.name}
            onChange={(event) => set({ name: event.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="contact-phone">{t('tender.contacts.phone', 'Телефон')}</Label>
          <Input id="contact-phone" value={value.phone}
            onChange={(event) => set({ phone: event.target.value })} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={Boolean(value.is_primary)}
          onCheckedChange={(checked) => set({ is_primary: checked === true })} />
        {t('tender.contacts.primary', 'Основной контакт')}
      </label>
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={busy || !value.email.trim()}
          onClick={() => onSubmit(value)}>
          {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
          {t('tender.contacts.save', 'Сохранить контакт')}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {t('tender.common.cancel', 'Отмена')}
        </Button>
      </div>
    </div>
  );
}

export function ContactsEditor({ counterpartyId, contacts, canCreate, canEdit, onChanged }: Props) {
  const { t } = useTranslation();
  /** `new` — форма нового контакта, иначе ключ правимого. */
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const run = async (work: () => Promise<SupplierContact>) => {
    setBusy(true);
    setErrors({});
    try {
      const saved = await work();
      setEditing(null);
      onChanged(saved);
    } catch (error) {
      const typeText = t('tender.contacts.badValue', 'Проверьте значение поля');
      const fields = fieldErrorsOf(error, typeText);
      setErrors(fields);
      if (Object.keys(fields).length === 0) {
        reportFormError(error, t('tender.contacts.saveFailed', 'Не удалось сохранить контакт.'), typeText);
      }
    } finally {
      setBusy(false);
    }
  };

  const start = (key: string | null) => { setErrors({}); setEditing(key); };

  if (!canCreate && !canEdit) return null;
  return (
    <div className="space-y-2">
      {canEdit && contacts.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label={t('tender.contacts.title', 'Контакты поставщика')}>
          {contacts.map((row) => (
            editing === row.id ? (
              <li key={row.id}>
                <ContactForm
                  initial={{ email: row.email, name: row.name, phone: row.phone, is_primary: row.is_primary }}
                  busy={busy} errors={errors} onCancel={() => start(null)}
                  onSubmit={(value) => { void run(() => tendersApi.updateContact(row.id, value)); }}
                />
              </li>
            ) : (
              <li key={row.id} className="flex flex-wrap items-center gap-2">
                <span className={row.is_active ? '' : 'text-muted-foreground line-through'}>{row.email}</span>
                {row.name && <span className="text-muted-foreground">{row.name}</span>}
                {row.is_primary && (
                  <span className="rounded border px-1 text-xs">{t('tender.contacts.primaryShort', 'основной')}</span>
                )}
                <span className="ml-auto flex gap-1">
                  <Button type="button" size="sm" variant="ghost" disabled={busy || editing !== null}
                    aria-label={t('tender.contacts.edit', 'Изменить {{email}}', { email: row.email })}
                    onClick={() => start(row.id)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={busy || editing !== null}
                    onClick={() => { void run(() => tendersApi.updateContact(row.id, { is_active: !row.is_active })); }}>
                    {row.is_active
                      ? t('tender.contacts.hide', 'Скрыть')
                      : t('tender.contacts.restore', 'Вернуть')}
                  </Button>
                </span>
              </li>
            )
          ))}
        </ul>
      )}
      {canCreate && (editing === 'new' ? (
        <ContactForm
          initial={EMPTY} busy={busy} errors={errors} onCancel={() => start(null)}
          onSubmit={(value) => {
            void run(() => tendersApi.addContact({ ...value, counterparty_id: counterpartyId }));
          }}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" disabled={busy || editing !== null}
          onClick={() => start('new')}>
          <Plus className="mr-1.5 h-4 w-4" />
          {t('tender.contacts.add', 'Добавить контакт')}
        </Button>
      ))}
    </div>
  );
}

export default ContactsEditor;
