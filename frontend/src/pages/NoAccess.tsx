/**
 * Экран «Нет доступа» (H-20).
 *
 * Раньше гейт маршрута молча уводил на `/myprofile` с `state.accessDenied`,
 * который никто не читал: человек открывал ссылку на счёт или реестр и
 * оказывался в своём профиле без единого слова о причине. Теперь
 * `RequireAuth` рисует этот экран на месте закрытой страницы — адрес в
 * строке остаётся тем, что открывали, и «Назад» возвращает туда, откуда
 * пришли.
 *
 * Это UX-рубеж, а не защита: настоящий отказ выдаёт сервер на каждом вызове
 * API. Поэтому экран называет раздел и нужный уровень — этого хватает, чтобы
 * попросить доступ у администратора, — но не перечисляет роли.
 */
import { ShieldOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { Header } from '@/components/Header';
import { Button } from '@/components/ui/button';
import type { RouteRequirement } from '@/app/routing/types';

import { HOME_PATH, LEVEL_FALLBACK, sectionFor } from './noAccessSections';

interface NoAccessProps {
  /** Гейт, который не пропустил; нет — страница закрыта ролью целиком. */
  requires?: RouteRequirement;
}

export function NoAccess({ requires }: NoAccessProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();

  const section = sectionFor(location.pathname);
  const sectionName = section
    ? t(`noAccess.sections.${section.key}`, section.fallback)
    : null;

  const goBack = () => {
    // Пришли по прямой ссылке — «назад» вывел бы из приложения или на пустую
    // вкладку. Тогда ведём на главную. Ключ `default` у react-router — ровно
    // первая запись истории этой загрузки страницы.
    if (location.key !== 'default') navigate(-1);
    else navigate(HOME_PATH, { replace: true });
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main
        data-testid="no-access"
        className="container mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center"
      >
        <ShieldOff className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-2xl font-semibold">{t('noAccess.title', 'Нет доступа')}</h1>
        <p className="text-muted-foreground">
          {sectionName
            ? t('noAccess.section', 'У вас нет доступа к разделу «{{section}}».', { section: sectionName })
            : t('noAccess.page', 'У вас нет доступа к этой странице.')}
        </p>
        {requires ? (
          <p className="text-sm text-muted-foreground">
            {t('noAccess.level', 'Нужен уровень доступа «{{level}}». Если он нужен вам для работы, обратитесь к администратору.', {
              level: t(`noAccess.levels.${requires.level}`, LEVEL_FALLBACK[requires.level] ?? requires.level),
            })}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('noAccess.hidden', 'Страница закрыта для вашей роли. Если она нужна вам для работы, обратитесь к администратору.')}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          <Button variant="outline" onClick={goBack}>
            {t('noAccess.back', 'Назад')}
          </Button>
          <Button asChild>
            <Link to={HOME_PATH}>{t('noAccess.home', 'На главную')}</Link>
          </Button>
        </div>
      </main>
    </div>
  );
}

export default NoAccess;
