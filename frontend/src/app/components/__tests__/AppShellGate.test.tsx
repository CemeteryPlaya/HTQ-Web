/**
 * Оболочка приложения на странице ссылки `/s/f/<token>` не монтируется
 * (спека волны 2, §2.6 п.8, AC-22, AC-23).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { AppShellGate } from '@/app/components/AppShellGate';
import { isBareAppPath } from '@/app/routing/bareRoutes';

function renderAt(pathname: string) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <AppShellGate>
        <span>оболочка</span>
      </AppShellGate>
    </MemoryRouter>,
  );
}

describe('AppShellGate', () => {
  it.each(['/s/f/abc', '/s/f'])('без детей на %s', (pathname) => {
    renderAt(pathname);
    expect(screen.queryByText('оболочка')).toBeNull();
  });

  it.each(['/files', '/s/files', '/supplier/abc', '/'])('с детьми на %s', (pathname) => {
    renderAt(pathname);
    expect(screen.getByText('оболочка')).toBeInTheDocument();
  });

  it('isBareAppPath — префикс или ровно /s/f', () => {
    expect(isBareAppPath('/s/f/abc')).toBe(true);
    expect(isBareAppPath('/s/f')).toBe(true);
    expect(isBareAppPath('/s/fx')).toBe(false);
    expect(isBareAppPath('/s/files')).toBe(false);
  });

  it('App.tsx: оболочка внутри ворот, тосты и маршруты — снаружи', () => {
    const HERE = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.resolve(HERE, '../../../App.tsx'), 'utf-8');
    const gated: string[] = [];
    const outside: string[] = [];
    let rest = source;
    for (;;) {
      const open = rest.indexOf('<AppShellGate>');
      if (open < 0) {
        outside.push(rest);
        break;
      }
      const close = rest.indexOf('</AppShellGate>', open);
      expect(close).toBeGreaterThan(open);
      outside.push(rest.slice(0, open));
      gated.push(rest.slice(open, close));
      rest = rest.slice(close + '</AppShellGate>'.length);
    }
    expect(gated.length).toBeGreaterThan(0);
    const inGate = gated.join('\n');
    const outOfGate = outside.join('\n');
    for (const name of ['NotificationsChrome', 'PageViewTracker', 'BottomNav', 'ConferenceNotifier', 'MailboxPasswordPrompt']) {
      expect(inGate, name).toContain(`<${name}`);
      expect(outOfGate, name).not.toContain(`<${name}`);
    }
    for (const name of ['DeferredToaster', 'DeferredSonner', 'AppRoutes', 'ServiceUnavailableListener', 'UiStyleScope', 'ScrollToTop', 'BodyPointerEventsGuard']) {
      expect(outOfGate, name).toContain(`<${name}`);
      expect(inGate, name).not.toContain(`<${name}`);
    }
  });
});
