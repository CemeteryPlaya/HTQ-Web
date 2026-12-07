/**
 * Сторож белого списка шаблонов страниц (волна 6, п.4; спека §2.1, AC-1…AC-7).
 *
 * `PAGE_ROUTES` — статический литерал, а не вычисление: манифесты подмодулей
 * БЗО и тендера собираются `import.meta.glob(..., { eager: true })`, и импорт
 * их из главного чанка затащил бы туда оба раздела. Поэтому список держит
 * этот тест: он вычисляет ожидаемое из `protectedRoutes` и манифестов и
 * сравнивает с литералом. При расхождении сообщение отказа печатает готовый
 * к вставке литерал. Тем же регулярным выражением файл разбирает
 * pytest-зеркало `backend/apps/users/tests/test_page_routes_mirror.py`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { protectedRoutes, publicRoutes } from '@/app/routing/routeDefinitions';
import { bppMenuHref, bppModules } from '@/features/bpp/modules';
import { tenderMenuHref, tenderModules } from '@/features/tender/modules';

import { PAGE_ROUTES } from '../pageRoutes';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.resolve(HERE, '../pageRoutes.ts'), 'utf-8');

/** Одно выражение для обеих полос (спека §2.1 п.1). */
const LITERAL_RE = /export const PAGE_ROUTES[^=]*=\s*\[(.*?)\];/gs;

function parseLiteral(text: string): { routes: string[]; residue: string; matches: number } {
  const found = [...text.matchAll(LITERAL_RE)];
  const body = found[0]?.[1] ?? '';
  const routes = [...body.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]);
  const residue = body.replace(/'([^'\n]*)'/g, '');
  return { routes, residue, matches: found.length };
}

/** Защищённые маршруты, которые страницей не считаются (спека §2.1 п.2). */
const EXCLUDED: Record<string, string> = {
  '/bpp/*': 'раздел БЗО — считаются его подстраницы',
  '/tender/*': 'раздел тендеров — считаются его подстраницы',
  '/tasks': 'только переадресация на последнюю доску',
  '/conference/history': 'только переадресация',
  '/hr/vacancies': 'только переадресация в рекрутинг',
  '/hr/applications': 'только переадресация в рекрутинг',
  '/hr/offers': 'только переадресация в рекрутинг',
  '/email/oauth/callback': 'служебный возврат OAuth, не страница',
  '/companies/choose': 'голый домен — без компании сервер не пишет',
};

function expectedRoutes(): string[] {
  return [
    ...new Set([
      ...protectedRoutes.map((r) => r.path).filter((p) => !(p in EXCLUDED)),
      ...bppModules.flatMap((m) => m.routes.map((r) => bppMenuHref(r.path))),
      ...tenderModules.flatMap((m) => m.routes.map((r) => tenderMenuHref(r.path))),
    ]),
  ].sort();
}

function toLiteral(list: string[]): string {
  return list.map((p) => `  '${p}',\n`).join('');
}

const TEMPLATE_RE = /^(\/([a-z0-9-]+|:[A-Za-z]+))+$/;

describe('PAGE_ROUTES', () => {
  it('равен защищённым маршрутам без исключений плюс все подстраницы /bpp и /tender', () => {
    const expected = expectedRoutes();
    expect([...PAGE_ROUTES], 'вставьте литерал:\n' + toLiteral(expected)).toEqual(expected);
  });

  it('ровно девять исключений, у каждого причина', () => {
    expect(Object.keys(EXCLUDED).sort()).toEqual(
      [
        '/bpp/*',
        '/tender/*',
        '/tasks',
        '/conference/history',
        '/hr/vacancies',
        '/hr/applications',
        '/hr/offers',
        '/email/oauth/callback',
        '/companies/choose',
      ].sort(),
    );
    for (const reason of Object.values(EXCLUDED)) {
      expect(reason.trim()).not.toBe('');
    }
  });

  it('исключения не гниют', () => {
    const paths = new Set(protectedRoutes.map((r) => r.path));
    const stale = Object.keys(EXCLUDED).filter((p) => !paths.has(p));
    expect(stale, `устаревшее исключение: ${stale.join(', ')}`).toEqual([]);
  });

  it('отсортирован и без повторов', () => {
    expect([...PAGE_ROUTES].sort()).toEqual([...PAGE_ROUTES]);
    expect(new Set(PAGE_ROUTES).size).toBe(PAGE_ROUTES.length);
  });

  it('каждый шаблон — по форме, короче 201 знака, без *', () => {
    const bad = PAGE_ROUTES.filter((p) => !TEMPLATE_RE.test(p) || p.length >= 201 || p.includes('*'));
    expect(bad).toEqual([]);
  });

  it('публичных маршрутов нет, общий шаблон автоматизации — шаблоном', () => {
    const pub = new Set(publicRoutes.map((r) => r.path));
    expect(PAGE_ROUTES.filter((p) => pub.has(p))).toEqual([]);
    for (const p of ['/supplier/:token', '/s/f/:token', '/join/:token', '/room/:roomId']) {
      expect(PAGE_ROUTES).not.toContain(p);
    }
    expect(PAGE_ROUTES).toContain('/tasks/automation/shared/:token');
  });

  it('подстраницы без пункта меню на месте, разделов целиком нет', () => {
    for (const p of ['/bpp/requests/:id', '/bpp/exports/:id', '/bpp/budgets/new', '/tender/requests/:id/edit']) {
      expect(PAGE_ROUTES).toContain(p);
    }
    for (const p of ['/bpp', '/bpp/*', '/tender', '/tender/*']) {
      expect(PAGE_ROUTES).not.toContain(p);
    }
  });

  it('файл — только литерал', () => {
    expect(SOURCE).not.toMatch(/^\s*import\s/m);
    const parsed = parseLiteral(SOURCE);
    expect(parsed.matches).toBe(1);
    expect(parsed.residue).toMatch(/^[\s,]*$/);
    expect(parsed.routes).toEqual([...PAGE_ROUTES]);
  });

  it('шапка со словом PAGE_ROUTES = [ не ломает разбор', () => {
    const header =
      "// пример: PAGE_ROUTES = ['/x'];\nexport const PAGE_ROUTES: readonly string[] = [\n  '/a',\n  '/b',\n];\n";
    const parsed = parseLiteral(header);
    expect(parsed.matches).toBe(1);
    expect(parsed.routes).toEqual(['/a', '/b']);
    expect(parsed.residue).toMatch(/^[\s,]*$/);

    const commented =
      "export const PAGE_ROUTES: readonly string[] = [\n  // комментарий\n  '/a',\n];\n";
    expect(parseLiteral(commented).residue).not.toMatch(/^[\s,]*$/);
  });
});
