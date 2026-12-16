import { useLayoutEffect } from 'react';

interface LegacyMarkupProps {
  container: HTMLElement;
  markup: string;
}

export function LegacyMarkup({ container, markup }: LegacyMarkupProps) {
  useLayoutEffect(() => {
    container.innerHTML = markup;
  }, [container, markup]);

  return null;
}
