import type { DetailedHTMLProps, HTMLAttributes } from 'react';
import type { DesktopApiBridge } from '@quota/shared';

export interface ElectronWebviewElement extends HTMLElement {
  src: string;
  partition: string;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  setAudioMuted(muted: boolean): void;
  isAudioMuted(): boolean;
  getURL(): string;
  getTitle(): string;
}

declare global {
  interface Window {
    desktopApi?: DesktopApiBridge;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<
        HTMLAttributes<ElectronWebviewElement> & {
          src?: string;
          partition?: string;
          allowpopups?: string;
          useragent?: string;
        },
        ElectronWebviewElement
      >;
    }
  }
}

export {};
