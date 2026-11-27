// dist/tm.js entry (loaded by the stub after consent, from <data-api>/s/v1/tm.js).
import { bootTm } from './boot.ts';
import { SDK_VERSION } from './version.ts';

bootTm(window, document.currentScript as HTMLScriptElement | null, SDK_VERSION);
