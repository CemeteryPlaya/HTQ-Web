import { Link, useLocation } from "react-router-dom";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Header } from "@/components/Header";
import { Button } from "@/components/ui/button";
import { useLanguageTransition } from "@/hooks/use-language-transition";
import { getAccessToken } from "@/lib/auth/profileStorage";

const NotFound = () => {
  const { t } = useTranslation();
  const location = useLocation();
  const isChanging = useLanguageTransition();
  // Вошедшего — на его посадочную страницу, гостя — на лендинг.
  const home = getAccessToken() ? "/myprofile" : "/";

  useEffect(() => {
    console.error("404 Error: User attempted to access non-existent route:", location.pathname);
  }, [location.pathname]);

  return (
    <div className={`min-h-screen bg-muted language-transition ${isChanging ? 'language-changing' : ''}`}>
      <Header />
      <main className="flex min-h-screen items-center justify-center px-4 pt-24">
        <div className="max-w-md text-center" data-testid="not-found">
          <p className="mb-2 text-4xl font-bold">404</p>
          <h1 className="mb-3 text-xl font-semibold">{t("notFound.title", "Страница не найдена")}</h1>
          <p className="mb-6 text-muted-foreground">
            {t("notFound.text", "Такой страницы нет: возможно, ссылка устарела или в адресе опечатка.")}
          </p>
          <Button asChild>
            <Link to={home}>{t("notFound.home", "На главную")}</Link>
          </Button>
        </div>
      </main>
    </div>
  );
};

export default NotFound;
