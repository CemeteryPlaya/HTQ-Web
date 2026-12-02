/**
 * Скрытые пункты сайдбара (волна 5, п.3, спека §2.3 AC-11, AC-12, AC-15):
 * чтение настроек, сборка записи `settings_patch`, сравнение «без
 * изменений» и сторож «ключ читает только sidebarPrefs».
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  MENU_ITEM_ID,
  NON_HIDEABLE,
  SIDEBAR_HIDDEN_KEY,
  buildSidebarPatch,
  isUnchanged,
  nextHidden,
  readHidden,
} from '../sidebarPrefs';

describe('readHidden', () => {
  it.each([
    [undefined, []],
    [null, []],
    ['calendar', []],
    [[1, 2], []],
    [[null], []],
    [['Calendar', 'ok-1'], ['ok-1']],
    [['profile'], []],
  ])('%j → %j', (value, expected) => {
    const settings = value === undefined ? {} : { [SIDEBAR_HIDDEN_KEY]: value };
    expect([...readHidden(settings)]).toEqual(expected);
  });

  it('не объект настроек — пусто', () => {
    expect(readHidden(undefined).size).toBe(0);
    expect(readHidden(null).size).toBe(0);
    expect(readHidden([]).size).toBe(0);
  });
});

describe('nextHidden', () => {
  const available = ['profile', 'settings', 'calendar', 'files', 'tasks'];

  it('сохранённые вне availableIds — в прежнем порядке, затем черновик в порядке availableIds', () => {
    expect(nextHidden(['hr-x', 'calendar', 'hr-a'], available, new Set(['tasks', 'files'])))
      .toEqual(['hr-x', 'hr-a', 'files', 'tasks']);
  });

  it('без повторов и без profile/settings', () => {
    expect(nextHidden(['hr-x', 'hr-x', 'profile'], available, new Set(['settings', 'profile', 'files'])))
      .toEqual(['hr-x', 'files']);
  });

  it('id черновика вне availableIds отброшен', () => {
    expect(nextHidden([], available, new Set(['ghost', 'files']))).toEqual(['files']);
  });

  it('пусто — null', () => {
    expect(nextHidden([], available, new Set())).toBeNull();
    expect(nextHidden(['calendar'], available, new Set())).toBeNull();
  });

  it('база [] не несёт id вне availableIds', () => {
    const next = nextHidden([], available, new Set(['calendar']));
    expect(next).toEqual(['calendar']);
    expect(next!.every((id) => available.includes(id))).toBe(true);
  });
});

describe('buildSidebarPatch', () => {
  it('ровно один ключ SIDEBAR_HIDDEN_KEY со значением nextHidden, в т.ч. null', () => {
    const available = ['calendar', 'files'];
    const patch = buildSidebarPatch(['hr-x'], available, new Set(['files']));
    expect(Object.keys(patch)).toEqual([SIDEBAR_HIDDEN_KEY]);
    expect(patch[SIDEBAR_HIDDEN_KEY]).toEqual(['hr-x', 'files']);
    expect(buildSidebarPatch([], available, new Set())).toEqual({ [SIDEBAR_HIDDEN_KEY]: null });
  });
});

describe('isUnchanged', () => {
  it.each([
    [['calendar', 'files'], ['files', 'calendar'], true],
    [['calendar', 'files'], ['calendar', 'files'], true],
    [[], null, true],
    [['hr-employees'], null, false],
    [['calendar'], ['calendar', 'files'], false],
  ] as const)('%j и %j → %s', (stored, next, expected) => {
    expect(isUnchanged(new Set(stored), next === null ? null : [...next])).toBe(expected);
  });
});

describe('MENU_ITEM_ID', () => {
  it('source равен шаблону сервера', () => {
    expect(MENU_ITEM_ID.source).toBe('^[a-z0-9][a-z0-9-]{0,63}$');
  });

  it('несъёмные — «Мой профиль» и «Настройки»', () => {
    expect(NON_HIDEABLE).toEqual(['profile', 'settings']);
  });
});

describe('sidebar_hidden читает только sidebarPrefs', () => {
  const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name === '__tests__' || name === 'node_modules') continue;
        out.push(...sourceFiles(path));
      } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
        out.push(path);
      }
    }
    return out;
  }

  const rel = (path: string) => relative(srcRoot, path).split(sep).join('/');

  it('литерал встречается только в sidebarPrefs.ts и types/userProfile.ts', () => {
    const literal = ['sidebar', 'hidden'].join('_');
    const holders = sourceFiles(srcRoot)
      .filter((path) => readFileSync(path, 'utf8').includes(literal))
      .map(rel)
      .sort();
    expect(holders).toEqual(['components/profile/sidebarPrefs.ts', 'types/userProfile.ts']);
  });

  it('ProfileSidebar импортирует readHidden и buildSidebarPatch из ./sidebarPrefs', () => {
    const text = readFileSync(join(srcRoot, 'components', 'profile', 'ProfileSidebar.tsx'), 'utf8');
    const match = text.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/sidebarPrefs'/);
    expect(match, 'нет импорта из ./sidebarPrefs').not.toBeNull();
    const names = match![1].split(',').map((name) => name.trim());
    expect(names).toEqual(expect.arrayContaining(['readHidden', 'buildSidebarPatch']));
  });
});
