import { createContext, useEffect, useState } from 'react';
import type { Appearance } from '../../shared/ipc';

export const EditorTheme = createContext<Appearance['theme']>('light');

/** Keep CSS and both editors on the same resolved app theme, including system changes. */
export function useAppearance() {
  const [theme, setTheme] = useState<Appearance['theme']>('light');
  useEffect(() => {
    function apply(a: Appearance) {
      const el = document.documentElement;
      el.dataset.theme = a.theme;
      setTheme(a.theme);
      el.dataset.translucent = String(a.translucent);
      el.dataset.platform = a.platform;
    }
    let initialPending = true;
    const unsubscribe = window.vault.onAppearanceChange((appearance) => {
      initialPending = false;
      apply(appearance);
    });
    window.vault
      .appearance()
      .then((appearance) => {
        if (initialPending) apply(appearance);
      })
      .catch(console.error);
    return () => {
      initialPending = false;
      unsubscribe();
    };
  }, []);
  return theme;
}
