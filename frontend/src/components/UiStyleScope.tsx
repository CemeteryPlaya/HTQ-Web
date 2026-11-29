import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { applyUiStyle } from '@/lib/ux/uiStyle';

/** Ставит на `<html>` признак вида по текущему адресу (см. `lib/ux/uiStyle`). */
export const UiStyleScope = () => {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    applyUiStyle(pathname);
  }, [pathname]);
  return null;
};
