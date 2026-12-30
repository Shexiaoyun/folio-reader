/// <reference types="vite/client" />
import type { FolioAPI } from '../electron/preload';

declare global {
  interface Window {
    folioAPI: FolioAPI;
  }
}

export {};
