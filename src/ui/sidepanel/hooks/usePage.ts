import { useCallback } from 'react';
import { MessageType } from '../../../shared/messages';
import type { Heading, Segment } from '../../../shared/types';

export interface PageSnapshot {
  url: string;
  title: string;
  headings: Heading[];
  segments: Segment[];
}

export function usePage() {
  const getPageData = useCallback((): Promise<PageSnapshot> => {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: MessageType.EXTRACT_PAGE }, (response: unknown) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError?.message ?? 'Chrome messaging error'));
        } else {
          resolve(response as PageSnapshot);
        }
      });
    });
  }, []);

  return { getPageData };
}
