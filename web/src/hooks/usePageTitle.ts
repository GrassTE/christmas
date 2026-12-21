import { useEffect } from 'react';

export const APP_NAME = '交换礼物';

/** Keep document.title in sync with the active view. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title === APP_NAME ? APP_NAME : `${title} · ${APP_NAME}`;
  }, [title]);
}
