/**
 * Сторож оболочки маршрутов (волна 5, п.1; спека §2.2 п.7, AC-1…AC-7).
 *
 * С любой защищённой страницы на компьютере должно быть видно, как вернуться
 * в профиль или пройти по меню своего модуля. Правило держится по исходникам:
 * - маршрут с адресом модуля (`MODULE_SHELLS`) рендерит JSX своего layout,
 *   а у `/bpp/*` и `/tender/*` файл маршрута и есть layout; `<BackToProfile>`
 *   здесь не засчитывается — своя оболочка с кнопкой на адресе модуля (класс
 *   `/hr/logs`) теряет меню раздела;
 * - прочие защищённые маршруты несут один из восьми layout или
 *   `<BackToProfile>`, либо стоят в `ROUTE_SHELL_EXEMPT` с причиной;
 * - после каждой `<Header>` до следующей стоит `<BackToProfile>`, и не в
 *   чужой ветке `?:`/`&&`/`||`/`??` (класс `AdminChats`: кнопка лишь в ветке
 *   списка, а открытый чат — без неё);
 * - диспетчеры (`DISPATCH_TARGETS`) проверяются вместе со страницами, которые
 *   они рендерят;
 * - в восьми layout кнопка идёт раньше заголовка и меню.
 *
 * Исходники разбирает компилятор `typescript`, а не регулярки: `<id>` в
 * JSDoc, дженерики (`useState<Foo>()`) и `<Header` в комментарии или строке в
 * дерево JSX не попадают.
 *
 * До правок волны (дерево `2d21f6fa`) сторож падал ровно так — номера строк
 * те, что напечатал прогон; после правок комментарий не меняется:
 * - «адрес модуля»: `/hr/logs` (pages/hr/HRLogs.tsx), `/tasks/list`
 *   (features/tasks/board/TasksTablePage.tsx), `/tasks/:id`
 *   (components/tasks/TaskDetailRouter.tsx);
 * - «оболочка вне модулей»: `/employee/me` (pages/MyEmployeeCard.tsx),
 *   `/conference/history/:sessionId` (pages/conference/ConferenceSessionDetail.tsx);
 * - «шапка — с кнопкой»: pages/AdminContacts.tsx:70 и :92 (ошибка и «нет
 *   данных»), pages/MyEmployeeCard.tsx:32,
 *   pages/conference/ConferenceSessionDetail.tsx:215 (`PageShell`),
 *   pages/AdminUsers.tsx:73, pages/AdminChats.tsx:90 и :103 (вторая — только
 *   по правилу чужой ветки), pages/AdminInfrastructure.tsx:324 и :335;
 *   исключённый `/myprofile` (pages/MyProfile.tsx) в список не входит.
 * Остальные проверки (синтетика, файлы маршрутов, переадресации, диспетчеры,
 * восемь layout) были зелёными и тогда.
 *
 * Граница статики — что сторож не видит и чем это закрыто: (а) состояние без
 * `<Header>` — голый `div` загрузки, отдельный `return` без шапки (активный
 * звонок на `/conference` — без кнопки намеренно); (б) кнопка, спрятанная
 * условием вне JSX этого `return` (`if` выше по функции, проп, вычисленный
 * флаг); (в) диспетчер, не внесённый в `DISPATCH_TARGETS`. Их закрывают
 * проверки рендера (`pages/__tests__/PageBackToProfileStates.test.tsx`,
 * `TaskDetailRouter.test.tsx`, `TasksTablePage.test.tsx`, `RequireAuth.test.tsx`,
 * `DepartmentFiles.test.tsx`) и обход в браузере (спека AC-19).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { lazyPages } from '../lazyPages';
import { protectedRoutes } from '../routeDefinitions';
import type { RouteConfig } from '../types';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '../../..');

// ─── Константы ──────────────────────────────────────────────────────────────

interface ModuleShell {
  prefix: string;
  /** Только сам путь, без подпутей. */
  exact?: boolean;
  /** Тег layout, который файл маршрута обязан рендерить. */
  layoutTag?: string;
  /** Файл маршрута сам и есть layout (путь от `src/`). */
  layoutFile?: string;
}

/** Адрес модуля → его layout. Порядок важен: берётся первое совпадение. */
const MODULE_SHELLS: ReadonlyArray<ModuleShell> = [
  { prefix: '/tasks', layoutTag: 'TasksLayout' },
  { prefix: '/manage/projects', exact: true, layoutTag: 'TasksLayout' },
  { prefix: '/hr', layoutTag: 'HRLayout' },
  { prefix: '/requests', layoutTag: 'RequestsLayout' },
  { prefix: '/signoff', layoutTag: 'SignoffShell' },
  { prefix: '/contracts', layoutTag: 'ContractsShell' },
  { prefix: '/email', layoutTag: 'EmailLayout' },
  { prefix: '/bpp', layoutFile: 'features/bpp/BppLayout.tsx' },
  { prefix: '/tender', layoutFile: 'features/tender/TenderLayout.tsx' },
];

/** Восемь layout модулей (пути от `src/`). */
const LAYOUT_FILES: ReadonlyArray<string> = [
  'components/tasks/TasksLayout.tsx',
  'components/hr/HRLayout.tsx',
  'features/requests/RequestsLayout.tsx',
  'components/signoff/SignoffShell.tsx',
  'components/contracts/ContractsShell.tsx',
  'pages/Email/layout/EmailLayout.tsx',
  'features/bpp/BppLayout.tsx',
  'features/tender/TenderLayout.tsx',
];

/** Имена компонентов восьми layout. */
const LAYOUT_TAGS: ReadonlyArray<string> = [
  'TasksLayout',
  'HRLayout',
  'RequestsLayout',
  'SignoffShell',
  'ContractsShell',
  'EmailLayout',
  'BppLayout',
  'TenderLayout',
];

type ExemptKind = 'profile' | 'picker' | 'oauth' | 'redirect';
type Exemptions = Record<string, { kind: ExemptKind; reason: string }>;

/** Маршруты без оболочки — с причиной. Снимают все правила, кроме своего. */
const ROUTE_SHELL_EXEMPT: Exemptions = {
  '/myprofile': { kind: 'profile', reason: 'сама страница профиля — возвращаться некуда' },
  '/companies/choose': {
    kind: 'picker',
    reason: 'голый домен до выбора компании: RequireAuth увёл бы с /myprofile сюда же',
  },
  '/email/oauth/callback': {
    kind: 'oauth',
    reason: 'служебный возврат OAuth — сам уводит на /email, на ошибке кнопка «в почту»',
  },
  '/tasks': { kind: 'redirect', reason: 'переадресация на последнюю открытую доску' },
  '/conference/history': { kind: 'redirect', reason: 'переадресация на вкладку «История» /conference' },
  '/hr/vacancies': { kind: 'redirect', reason: 'старый адрес подбора — на «Рекрутинг»' },
  '/hr/applications': { kind: 'redirect', reason: 'старый адрес подбора — на кандидатов «Рекрутинга»' },
  '/hr/offers': { kind: 'redirect', reason: 'старый адрес подбора — на кандидатов «Рекрутинга»' },
};

/** Диспетчер → страницы, которые он рендерит (пути от `src/`). */
const DISPATCH_TARGETS: Record<string, string[]> = {
  '/tasks/list': ['pages/hr/HRTasks.tsx'],
  '/tasks/:id': ['pages/hr/HRTaskDetail.tsx', 'pages/hr/EmployeeTaskDetail.tsx'],
};

// ─── Разбор ─────────────────────────────────────────────────────────────────

interface Tag {
  name: string;
  node: ts.Node;
  pos: number;
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** JSX-теги и `{mobileNav}` по порядку в файле. */
function jsxTags(sf: ts.SourceFile): Tag[] {
  const tags: Tag[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      tags.push({ name: node.tagName.getText(sf), node, pos: node.getStart(sf) });
    } else if (
      ts.isJsxExpression(node)
      && node.expression
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'mobileNav'
    ) {
      tags.push({ name: '{mobileNav}', node, pos: node.getStart(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return tags.sort((a, b) => a.pos - b.pos);
}

function line(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

// ─── Маршруты ───────────────────────────────────────────────────────────────

/** Ключ `lazyPages` → строка первого `import(...)` в его инициализаторе. */
function lazyImportSpecs(sf: ts.SourceFile): Record<string, string> {
  const firstImport = (node: ts.Node): string | undefined => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) return arg.text;
    }
    return ts.forEachChild(node, firstImport);
  };
  const specs: Record<string, string> = {};
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === 'lazyPages'
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
        const spec = firstImport(prop.initializer);
        if (spec) specs[prop.name.text] = spec;
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

const EXTENSIONS = ['.tsx', '.ts', '/index.tsx', '/index.ts'];

/** Путь без расширения (от `src/`) → первое существующее из `EXTENSIONS`. */
function withExtension(base: string, exists: (p: string) => boolean): string | null {
  const candidates = ['.ts', '.tsx'].includes(path.posix.extname(base)) ? [''] : EXTENSIONS;
  for (const ext of candidates) {
    const rel = `${base}${ext}`;
    if (exists(path.join(SRC, rel))) return rel;
  }
  return null;
}

/** `@/x` → путь от `src/` с первым существующим расширением. */
function resolveAlias(spec: string, exists: (p: string) => boolean = fs.existsSync): string | null {
  if (!spec.startsWith('@/')) return null;
  return withExtension(spec.slice(2), exists);
}

/** Импорт из файла `fromRel` (`@/…` или относительный) → путь от `src/`. */
function resolveImport(spec: string, fromRel: string, exists: (p: string) => boolean): string | null {
  if (spec.startsWith('@/')) return resolveAlias(spec, exists);
  if (!spec.startsWith('.')) return null;
  return withExtension(path.posix.join(path.posix.dirname(fromRel), spec), exists);
}

// ─── Правила ────────────────────────────────────────────────────────────────

function moduleShellOf(routePath: string): ModuleShell | undefined {
  return MODULE_SHELLS.find((shell) => (
    shell.exact
      ? routePath === shell.prefix
      : routePath === shell.prefix || routePath.startsWith(`${shell.prefix}/`)
  ));
}

/** Адрес модуля рендерит свой layout; `<BackToProfile>` не засчитывается. */
function checkModuleShell(routePath: string, relFile: string, sf: ts.SourceFile): string[] {
  const shell = moduleShellOf(routePath);
  if (!shell) return [];
  if (shell.layoutFile) {
    return relFile === shell.layoutFile
      ? []
      : [`${routePath} → ${relFile}:1: адрес модуля — файл маршрута не ${shell.layoutFile}`];
  }
  return jsxTags(sf).some((tag) => tag.name === shell.layoutTag)
    ? []
    : [`${routePath} → ${relFile}:1: адрес модуля — нет <${shell.layoutTag}>`];
}

/** Вне модулей: один из восьми layout или `<BackToProfile>`. */
function checkOutsideShell(routePath: string, relFile: string, sf: ts.SourceFile): string[] {
  if (moduleShellOf(routePath)) return [];
  const ok = jsxTags(sf).some((tag) => tag.name === 'BackToProfile' || LAYOUT_TAGS.includes(tag.name));
  return ok ? [] : [`${routePath} → ${relFile}:1: оболочка вне модулей — нет layout и <BackToProfile>`];
}

/** Переадресация: все JSX-теги — `Navigate`, и хотя бы один есть. */
function checkRedirectOnly(routePath: string, relFile: string, sf: ts.SourceFile): string[] {
  const tags = jsxTags(sf).filter((tag) => tag.name !== '{mobileNav}');
  if (!tags.some((tag) => tag.name === 'Navigate')) {
    return [`${routePath} → ${relFile}:1: переадресация — нет <Navigate>`];
  }
  return tags
    .filter((tag) => tag.name !== 'Navigate')
    .map((tag) => `${routePath} → ${relFile}:${line(sf, tag.node)}: переадресация — лишний тег <${tag.name}>`);
}

const FOREIGN_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/**
 * Кнопка в чужой ветке: на пути от неё вверх до первого общего с шапкой
 * предка есть ребро в `whenTrue`/`whenFalse` тернарного оператора или в правый
 * операнд `&&`, `||`, `??`.
 */
function inForeignBranch(button: ts.Node, header: ts.Node): boolean {
  const headerAncestors = new Set<ts.Node>();
  for (let node: ts.Node | undefined = header; node; node = node.parent) headerAncestors.add(node);
  let child: ts.Node = button;
  for (let parent = button.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isConditionalExpression(parent) && (parent.whenTrue === child || parent.whenFalse === child)) {
      return true;
    }
    if (ts.isBinaryExpression(parent) && parent.right === child && FOREIGN_OPERATORS.has(parent.operatorToken.kind)) {
      return true;
    }
    if (headerAncestors.has(parent)) return false;
  }
  return false;
}

/** После каждой `<Header>` до следующей — `<BackToProfile>` не из чужой ветки. */
function checkHeaderButton(routePath: string, relFile: string, sf: ts.SourceFile): string[] {
  const tags = jsxTags(sf);
  const headers = tags.filter((tag) => tag.name === 'Header');
  const violations: string[] = [];
  headers.forEach((header, i) => {
    const end = headers[i + 1]?.pos ?? Number.POSITIVE_INFINITY;
    const ok = tags.some((tag) => (
      tag.name === 'BackToProfile'
      && tag.pos > header.pos
      && tag.pos < end
      && !inForeignBranch(tag.node, header.node)
    ));
    if (!ok) {
      violations.push(`${routePath} → ${relFile}:${line(sf, header.node)}: шапка без <BackToProfile>`);
    }
  });
  return violations;
}

const LAYOUT_ORDER_TAGS = new Set([
  'BackToProfile', 'h1', 'h2', 'nav', 'aside', 'SectionNav', 'SectionRibbon', 'Header', '{mobileNav}',
]);

/** Layout: кнопка есть и после каждой шапки идёт раньше заголовка и меню. */
function checkLayoutOrder(relFile: string, sf: ts.SourceFile): string[] {
  const tags = jsxTags(sf);
  if (!tags.some((tag) => tag.name === 'BackToProfile')) return [`${relFile}:1: layout без <BackToProfile>`];
  const violations: string[] = [];
  for (const header of tags.filter((tag) => tag.name === 'Header')) {
    const next = tags.find((tag) => tag.pos > header.pos && LAYOUT_ORDER_TAGS.has(tag.name));
    if (next?.name !== 'BackToProfile') {
      const found = next ? `<${next.name}>` : 'ничего';
      violations.push(`${relFile}:${line(sf, header.node)}: после шапки первым идёт ${found}, а не <BackToProfile>`);
    }
  }
  return violations;
}

/** Целевые страницы диспетчера существуют и импортированы в файле маршрута. */
function checkDispatchMap(
  routeRelFile: string,
  routeSf: ts.SourceFile,
  targets: string[],
  exists: (p: string) => boolean = fs.existsSync,
): string[] {
  const imported = new Set<string>();
  for (const stmt of routeSf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const rel = resolveImport(stmt.moduleSpecifier.text, routeRelFile, exists);
    if (rel) imported.add(rel);
  }
  return targets.flatMap((target) => {
    if (!exists(path.join(SRC, target))) return [`${routeRelFile}: устаревшая запись — файла ${target} нет`];
    if (!imported.has(target)) return [`${routeRelFile}: устаревшая запись — ${target} не импортирован`];
    return [];
  });
}

/** Исключение — путь существующего защищённого маршрута и непустая причина. */
function checkExemptions(exempt: Exemptions, routePaths: ReadonlyArray<string>): string[] {
  const known = new Set(routePaths);
  return Object.entries(exempt).flatMap(([routePath, entry]) => {
    const violations: string[] = [];
    if (!known.has(routePath)) violations.push(`${routePath}: устаревшее исключение — маршрута нет`);
    if (!entry.reason.trim()) violations.push(`${routePath}: исключение без причины`);
    return violations;
  });
}

// ─── Синтетика (AC-6) ───────────────────────────────────────────────────────

const src = (text: string) => parse('synthetic.tsx', text);

describe('правила на синтетических исходниках', () => {
  it('вне модулей без оболочки — отказ с путём маршрута', () => {
    const sf = src('export default () => <div><h1>Страница</h1></div>;');
    const violations = checkOutsideShell('/x/page', 'pages/X.tsx', sf);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('/x/page');
    expect(checkOutsideShell('/x/page', 'pages/X.tsx', src('export default () => <BackToProfile />;'))).toEqual([]);
    expect(checkOutsideShell('/x/page', 'pages/X.tsx', src('export default () => <HRLayout title="x" />;'))).toEqual([]);
  });

  it('/hr/x с Header и BackToProfile без HRLayout — отказ; тот же файл на /admin/x — проходит', () => {
    const sf = src('export default () => <div><Header /><main><BackToProfile /></main></div>;');
    expect(checkModuleShell('/hr/x', 'pages/hr/X.tsx', sf)).toHaveLength(1);
    expect(checkModuleShell('/admin/x', 'pages/X.tsx', sf)).toEqual([]);
    expect(checkOutsideShell('/admin/x', 'pages/X.tsx', sf)).toEqual([]);
    expect(checkModuleShell('/hr/x', 'pages/hr/X.tsx', src('export default () => <HRLayout title="x" />;'))).toEqual([]);
    // `/manage/projects` — точный путь: соседние адреса `/manage/*` к нему не относятся.
    const plain = src('export default () => <div />;');
    expect(checkModuleShell('/manage/projects', 'pages/hr/HRProjects.tsx', plain)).toHaveLength(1);
    expect(checkModuleShell('/manage/projects-x', 'pages/X.tsx', plain)).toEqual([]);
    expect(checkModuleShell('/hrx', 'pages/X.tsx', plain)).toEqual([]);
  });

  it('/bpp/x с файлом не BppLayout.tsx — отказ', () => {
    const sf = src('export default () => <BppLayout />;');
    expect(checkModuleShell('/bpp/x', 'features/bpp/Other.tsx', sf)).toHaveLength(1);
    expect(checkModuleShell('/bpp/*', 'features/bpp/BppLayout.tsx', src('export default () => <div />;'))).toEqual([]);
    expect(checkModuleShell('/tender/*', 'features/tender/Other.tsx', sf)).toHaveLength(1);
  });

  it('Header … h1 без кнопки — отказ', () => {
    const sf = src('export default () => <div><Header /><main><h1>x</h1></main></div>;');
    expect(checkHeaderButton('/x', 'pages/X.tsx', sf)).toHaveLength(1);
    expect(checkHeaderButton('/x', 'pages/X.tsx', sf)[0]).toContain('pages/X.tsx:1');
  });

  it('две шапки и одна кнопка между ними — отказ на второй', () => {
    const sf = src([
      'export default function X({ a }) {',
      '  if (a) return <div><Header /><BackToProfile /></div>;',
      '  return <div><Header /><h1 /></div>;',
      '}',
    ].join('\n'));
    const violations = checkHeaderButton('/x', 'pages/X.tsx', sf);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('pages/X.tsx:3');
  });

  it('кнопка в чужой ветке ?:, &&, ?? — отказ', () => {
    const cases = [
      'export default () => <div><Header />{open ? <div /> : <BackToProfile />}</div>;',
      'export default () => <div><Header />{open && <BackToProfile />}</div>;',
      'export default () => <div><Header />{a ?? <BackToProfile />}</div>;',
      'export default () => <div><Header />{a || <BackToProfile />}</div>;',
      'export default () => <div><Header />{open ? (<><BackToProfile /></>) : <p />}</div>;',
    ];
    for (const text of cases) {
      expect(checkHeaderButton('/x', 'pages/X.tsx', src(text))).toHaveLength(1);
    }
  });

  it('кнопка над тернарным под той же шапкой — проходит', () => {
    const sf = src('export default () => <div><Header /><main><BackToProfile />{open ? <div /> : <p />}</main></div>;');
    expect(checkHeaderButton('/x', 'pages/X.tsx', sf)).toEqual([]);
  });

  it('шапка и кнопка в одной ветке — проходит', () => {
    const sf = src(
      'export default () => <div>{open ? <><Header /><BackToProfile /></> : <><Header /><BackToProfile /></>}</div>;',
    );
    expect(checkHeaderButton('/x', 'pages/X.tsx', sf)).toEqual([]);
  });

  it('теги в комментариях и строках не засчитываются', () => {
    const sf = src([
      '// <BackToProfile />',
      '/* <HRLayout> */',
      "const s = '<BackToProfile />';",
      'const tpl = `<HRLayout>`;',
      'export default () => <div><Header /><main>{s}{tpl}</main></div>;',
    ].join('\n'));
    expect(checkHeaderButton('/x', 'pages/X.tsx', sf)).toHaveLength(1);
    expect(checkOutsideShell('/x', 'pages/X.tsx', sf)).toHaveLength(1);
    expect(checkModuleShell('/hr/x', 'pages/hr/X.tsx', sf)).toHaveLength(1);
  });

  it('переадресация с div — отказ', () => {
    const sf = src('export default () => <div><Navigate to="/x" /></div>;');
    expect(checkRedirectOnly('/r', 'pages/R.tsx', sf)).toHaveLength(1);
    expect(checkRedirectOnly('/r', 'pages/R.tsx', src('export const x = 1;'))).toHaveLength(1);
  });

  it('переадресация с <id> в JSDoc и useState<Foo>() — проходит', () => {
    const sf = src([
      '/** /tasks?card=<id> */',
      'export default function R() {',
      '  const [v] = useState<Foo>();',
      '  const p = useParams<{ id: string }>();',
      '  return <Navigate replace to={`/x/${v}${p.id}`} />;',
      '}',
    ].join('\n'));
    expect(checkRedirectOnly('/r', 'pages/R.tsx', sf)).toEqual([]);
  });

  it('layout с h1 раньше кнопки — отказ', () => {
    const sf = src('export const L = () => <div><Header /><h1>t</h1><BackToProfile /><nav /></div>;');
    expect(checkLayoutOrder('components/L.tsx', sf)).toHaveLength(1);
    const ok = src('export const L = () => <div><Header /><BackToProfile /><h1>t</h1>{mobileNav}<nav /></div>;');
    expect(checkLayoutOrder('components/L.tsx', ok)).toEqual([]);
    const ribbon = src('export const L = () => <div><Header />{mobileNav}<BackToProfile /></div>;');
    expect(checkLayoutOrder('components/L.tsx', ribbon)).toHaveLength(1);
  });

  it('layout без кнопки — отказ', () => {
    const sf = src('export const L = () => <div><Header /><h1>t</h1></div>;');
    expect(checkLayoutOrder('components/L.tsx', sf).length).toBeGreaterThan(0);
    expect(checkLayoutOrder('components/L.tsx', src('export const L = () => <div />;'))).toHaveLength(1);
  });

  it('исключение на несуществующий путь — отказ', () => {
    const exempt: Exemptions = {
      '/a': { kind: 'redirect', reason: 'есть' },
      '/gone': { kind: 'redirect', reason: 'маршрута уже нет' },
      '/b': { kind: 'profile', reason: '  ' },
    };
    const violations = checkExemptions(exempt, ['/a', '/b']);
    expect(violations).toHaveLength(2);
    expect(violations.join('\n')).toContain('/gone');
    expect(violations.join('\n')).toContain('/b');
  });

  it('DISPATCH_TARGETS с неимпортированным файлом — отказ', () => {
    const route = 'features/tasks/board/X.tsx';
    const imports = src("import HRTasks from '@/pages/hr/HRTasks';\nimport { y } from './boardRoutes';\n");
    expect(checkDispatchMap(route, imports, ['pages/hr/HRTasks.tsx'])).toEqual([]);
    expect(checkDispatchMap(route, imports, ['pages/hr/HRTaskDetail.tsx'])).toHaveLength(1);
    expect(checkDispatchMap(route, imports, ['pages/hr/Gone.tsx'])).toHaveLength(1);
  });

  it('lazyPages: запись на несколько строк и с .then(...) дают путь файла', () => {
    const sf = src([
      "import React from 'react';",
      'export const lazyPages = {',
      "  Plain: React.lazy(() => import('@/pages/Plain')),",
      '  Multi: React.lazy(',
      "    () => import('@/pages/conference/Multi'),",
      '  ),',
      "  Named: React.lazy(() => import('@/features/x/legacy').then((m) => ({ default: m.X }))),",
      '};',
    ].join('\n'));
    expect(lazyImportSpecs(sf)).toEqual({
      Plain: '@/pages/Plain',
      Multi: '@/pages/conference/Multi',
      Named: '@/features/x/legacy',
    });
  });

  it('@/x разрешается в x.tsx, без него — в x.ts', () => {
    const both = new Set([path.join(SRC, 'lib/x.tsx'), path.join(SRC, 'lib/x.ts')]);
    expect(resolveAlias('@/lib/x', (p) => both.has(p))).toBe('lib/x.tsx');
    const onlyTs = new Set([path.join(SRC, 'lib/x.ts')]);
    expect(resolveAlias('@/lib/x', (p) => onlyTs.has(p))).toBe('lib/x.ts');
    const index = new Set([path.join(SRC, 'lib/x/index.ts')]);
    expect(resolveAlias('@/lib/x', (p) => index.has(p))).toBe('lib/x/index.ts');
    expect(resolveAlias('@/lib/x', () => false)).toBeNull();
    expect(resolveAlias('./x', () => true)).toBeNull();
  });
});

// ─── Дерево ─────────────────────────────────────────────────────────────────

const cache = new Map<string, ts.SourceFile>();

function source(relFile: string): ts.SourceFile {
  let sf = cache.get(relFile);
  if (!sf) {
    sf = parse(relFile, fs.readFileSync(path.join(SRC, relFile), 'utf8'));
    cache.set(relFile, sf);
  }
  return sf;
}

let specs: Record<string, string> | null = null;

/** Файл маршрута (путь от `src/`): ключ по тождеству компонента, путь — из `import(...)`. */
function routeFile(route: RouteConfig): string {
  specs ??= lazyImportSpecs(source('app/routing/lazyPages.ts'));
  const pages = lazyPages as Record<string, unknown>;
  const key = Object.keys(pages).find((k) => pages[k] === route.component);
  if (!key) throw new Error(`${route.path}: компонент не найден среди lazyPages`);
  const spec = specs[key];
  if (!spec) throw new Error(`${route.path}: у lazyPages.${key} нет import(...)`);
  const rel = resolveAlias(spec);
  if (!rel) throw new Error(`${route.path}: файл ${spec} не найден`);
  return rel;
}

describe('lazyPages и маршруты', () => {
  it('каждый защищённый маршрут находит свой файл', () => {
    const failures: string[] = [];
    for (const route of protectedRoutes) {
      try {
        routeFile(route);
      } catch (err) {
        failures.push((err as Error).message);
      }
    }
    expect(failures).toEqual([]);
  });

  it('семь пар кадровых документов, записи на несколько строк и четыре записи с .then разрешены', () => {
    const docs = ['orders', 'bonuses', 'awards', 'reprimands', 'leave-requests', 'business-trips', 'vacation-schedules']
      .flatMap((doc) => [`/hr/${doc}`, `/hr/${doc}/:id`]);
    const expected: Record<string, string> = {
      ...Object.fromEntries(docs.map((p) => [p, 'features/hr/hrDocs/HrDocsPage.tsx'])),
      '/hr/personnel-file/settings': 'features/hr/personnelFile/PersonnelFileSettingsPage.tsx',
      '/conference/history/:sessionId': 'pages/conference/ConferenceSessionDetail.tsx',
      '/hr/vacancies': 'features/hr/recruitment/legacyRedirects.tsx',
      '/hr/applications': 'features/hr/recruitment/legacyRedirects.tsx',
      '/hr/offers': 'features/hr/recruitment/legacyRedirects.tsx',
      '/tasks/:id': 'components/tasks/TaskDetailRouter.tsx',
    };
    const actual = Object.fromEntries(
      protectedRoutes.filter((r) => r.path in expected).map((r) => [r.path, routeFile(r)]),
    );
    expect(actual).toEqual(expected);
  });
});

describe('оболочка маршрутов', () => {
  it('адрес модуля — свой layout, остальные — оболочка или исключение', () => {
    const violations: string[] = [];
    for (const route of protectedRoutes) {
      if (ROUTE_SHELL_EXEMPT[route.path]) continue;
      const rel = routeFile(route);
      violations.push(...checkModuleShell(route.path, rel, source(rel)));
      violations.push(...checkOutsideShell(route.path, rel, source(rel)));
    }
    expect(violations).toEqual([]);
  });

  it('ровно восемь исключений с причинами', () => {
    expect(
      Object.fromEntries(Object.entries(ROUTE_SHELL_EXEMPT).map(([p, e]) => [p, e.kind])),
    ).toEqual({
      '/myprofile': 'profile',
      '/companies/choose': 'picker',
      '/email/oauth/callback': 'oauth',
      '/tasks': 'redirect',
      '/conference/history': 'redirect',
      '/hr/vacancies': 'redirect',
      '/hr/applications': 'redirect',
      '/hr/offers': 'redirect',
    });
    expect(Object.values(ROUTE_SHELL_EXEMPT).filter((e) => !e.reason.trim())).toEqual([]);
  });

  it('переадресации — только Navigate', () => {
    const violations: string[] = [];
    const files = new Set<string>();
    for (const route of protectedRoutes) {
      if (ROUTE_SHELL_EXEMPT[route.path]?.kind !== 'redirect') continue;
      const rel = routeFile(route);
      files.add(rel);
      violations.push(...checkRedirectOnly(route.path, rel, source(rel)));
    }
    expect([...files].sort()).toEqual([
      'features/hr/recruitment/legacyRedirects.tsx',
      'features/tasks/board/TasksHome.tsx',
      'pages/conference/ConferenceHistory.tsx',
    ]);
    expect(violations).toEqual([]);
  });

  it('каждая шапка — с кнопкой', () => {
    const violations: string[] = [];
    const seen = new Set<string>();
    for (const route of protectedRoutes) {
      if (ROUTE_SHELL_EXEMPT[route.path]) continue;
      for (const rel of [routeFile(route), ...(DISPATCH_TARGETS[route.path] ?? [])]) {
        if (seen.has(rel)) continue;
        seen.add(rel);
        violations.push(...checkHeaderButton(route.path, rel, source(rel)));
      }
    }
    expect(violations).toEqual([]);
  });

  it('исключения не гниют', () => {
    expect(checkExemptions(ROUTE_SHELL_EXEMPT, protectedRoutes.map((r) => r.path))).toEqual([]);
  });
});

describe('диспетчеры', () => {
  it('целевые страницы /tasks/list и /tasks/:id — в TasksLayout и с кнопкой у шапки', () => {
    const violations: string[] = [];
    for (const [routePath, targets] of Object.entries(DISPATCH_TARGETS)) {
      for (const rel of targets) {
        violations.push(...checkModuleShell(routePath, rel, source(rel)));
        violations.push(...checkOutsideShell(routePath, rel, source(rel)));
        violations.push(...checkHeaderButton(routePath, rel, source(rel)));
      }
    }
    expect(violations).toEqual([]);
  });

  it('карта совпадает с импортами TasksTablePage.tsx и TaskDetailRouter.tsx', () => {
    const violations: string[] = [];
    const byPath = new Map(protectedRoutes.map((r) => [r.path, r]));
    const routeFiles: Record<string, string> = {};
    for (const [routePath, targets] of Object.entries(DISPATCH_TARGETS)) {
      const route = byPath.get(routePath);
      if (!route) {
        violations.push(`${routePath}: устаревшая запись DISPATCH_TARGETS — маршрута нет`);
        continue;
      }
      const rel = routeFile(route);
      routeFiles[routePath] = rel;
      violations.push(...checkDispatchMap(rel, source(rel), targets).map((v) => `${routePath} → ${v}`));
    }
    expect(routeFiles).toEqual({
      '/tasks/list': 'features/tasks/board/TasksTablePage.tsx',
      '/tasks/:id': 'components/tasks/TaskDetailRouter.tsx',
    });
    expect(violations).toEqual([]);
  });
});

describe('восемь layout', () => {
  it('файлы существуют, кнопка раньше заголовка и меню', () => {
    const violations: string[] = [];
    for (const rel of LAYOUT_FILES) {
      if (!fs.existsSync(path.join(SRC, rel))) {
        violations.push(`${rel}: файла нет`);
        continue;
      }
      violations.push(...checkLayoutOrder(rel, source(rel)));
    }
    expect(violations).toEqual([]);
  });

  it('в TasksLayout ровно два Header, оба проходят', () => {
    const rel = 'components/tasks/TasksLayout.tsx';
    const sf = source(rel);
    expect(jsxTags(sf).filter((t) => t.name === 'Header')).toHaveLength(2);
    expect(checkLayoutOrder(rel, sf)).toEqual([]);
  });
});
