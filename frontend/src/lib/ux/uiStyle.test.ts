import { describe, expect, it } from 'vitest';

import { isSitePage, uiStyleFor } from './uiStyle';

describe('uiStyleFor', () => {
  it('оставляет прежний вид модулям БЗО, тендера, согласований и архива договоров', () => {
    for (const path of ['/bpp', '/bpp/invoices', '/tender/42', '/supplier/abc', '/signoff', '/signoff/processes/1', '/contracts/budgets']) {
      expect(uiStyleFor(path)).toBe('classic');
    }
  });

  it('даёт новый вид остальным разделам', () => {
    for (const path of ['/', '/myprofile', '/tasks/board', '/hr/employees', '/requests', '/bppx', '/contractsfoo']) {
      expect(uiStyleFor(path)).toBe('calm');
    }
  });

  it('отличает страницы сайта от рабочих экранов', () => {
    expect(isSitePage('/')).toBe(true);
    expect(isSitePage('/news/slug')).toBe(true);
    expect(isSitePage('/myprofile')).toBe(false);
    expect(isSitePage('/newsroom')).toBe(false);
  });
});
