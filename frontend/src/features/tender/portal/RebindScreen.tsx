/**
 * «Ссылка открыта на другом устройстве» → код на e-mail → ввод кода (T4.2;
 * мастер-план T-22). Верный код переносит ссылку на это устройство: сервер
 * ставит cookie, прежнее устройство больше не пускается. Работает и после
 * итога тендера — поставщик со сменённым телефоном видит результат (M-03).
 *
 * Отказы: неверный или устаревший код — текст сервера под полем (сколько
 * попыток осталось); 429 — «повторите через N с»; 503 — письмо не ушло;
 * 404 — ссылка умерла, это экран целиком (`onFatal`).
 */
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MailCheck, Smartphone } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { PortalError, portalApi } from './client';
import { PortalShell } from './PortalScreens';

const CODE = /^\d{6}$/;

export function RebindScreen({ token, onDone, onFatal }: {
  token: string;
  /** Устройство привязано — открыть предложение. */
  onDone: () => void;
  /** Ссылка недействительна — экран отказа целиком. */
  onFatal: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const explain = (failure: unknown): string => {
    if (failure instanceof PortalError) {
      if (failure.status === 429) {
        return failure.retryAfter
          ? t('tender.portal.otp.rate', 'Слишком много попыток, повторите через {{seconds}} с', { seconds: failure.retryAfter })
          : t('tender.portal.otp.rateLater', 'Слишком много попыток, повторите чуть позже');
      }
      if (failure.status === 503) {
        return t('tender.portal.otp.notSent', 'Не удалось отправить код. Повторите попытку позже.');
      }
      if (failure.detail) return failure.detail;
    }
    return t('tender.portal.otp.failed', 'Не получилось. Повторите попытку.');
  };

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      if (failure instanceof PortalError && failure.status === 404) {
        onFatal(failure);
        return;
      }
      setError(explain(failure));
    } finally {
      setPending(false);
    }
  };

  const send = () => run(async () => {
    const sent = await portalApi.sendCode(token);
    setEmail(sent.email);
    setCode('');
  });

  const verify = (event: FormEvent) => {
    event.preventDefault();
    if (!CODE.test(code)) {
      setError(t('tender.portal.otp.format', 'Код — шесть цифр из письма'));
      return;
    }
    void run(async () => {
      await portalApi.verifyCode(token, code);
      onDone();
    });
  };

  return (
    <PortalShell>
      <div className="space-y-4 rounded-2xl border bg-card p-6">
        <div className="mx-auto flex w-fit text-muted-foreground">
          {email ? <MailCheck className="h-10 w-10" /> : <Smartphone className="h-10 w-10" />}
        </div>
        <h1 className="text-center text-xl font-semibold">
          {t('tender.portal.deviceTitle', 'Ссылка открыта на другом устройстве')}
        </h1>
        {email === null ? (
          <>
            <p className="text-base text-muted-foreground">
              {t('tender.portal.otp.intro',
                'Чтобы открыть предложение на этом устройстве, получите код подтверждения на адрес, на который пришло приглашение. На прежнем устройстве ссылка перестанет работать.')}
            </p>
            <Button type="button" size="lg" className="w-full" disabled={pending} onClick={() => { void send(); }}>
              {t('tender.portal.otp.send', 'Получить код по e-mail')}
            </Button>
          </>
        ) : (
          <form className="space-y-3" onSubmit={verify} noValidate>
            <p className="text-base text-muted-foreground">
              {t('tender.portal.otp.sentTo', 'Код отправлен на {{email}}. Он действует 10 минут.', { email })}
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="tender-otp-code">{t('tender.portal.otp.code', 'Код из письма')}</Label>
              <Input
                id="tender-otp-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                className="h-12 text-center text-2xl tracking-[0.5em]"
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'tender-otp-error' : undefined}
              />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={pending}>
              {t('tender.portal.otp.verify', 'Подтвердить')}
            </Button>
            <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={() => { void send(); }}>
              {t('tender.portal.otp.resend', 'Отправить код ещё раз')}
            </Button>
          </form>
        )}
        {error && (
          <p id="tender-otp-error" role="alert" className="text-sm text-destructive">{error}</p>
        )}
        <p className="text-sm text-muted-foreground">
          {t('tender.portal.otp.orBuyer', 'Нет доступа к почте — попросите закупщика сбросить привязку устройства.')}
        </p>
      </div>
    </PortalShell>
  );
}
