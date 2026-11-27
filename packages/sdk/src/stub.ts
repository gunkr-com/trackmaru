// dist/stub.min.js entry (inline snippet or same-origin copy). Must run as a classic script.
import { installStub } from './stub-core.ts';

installStub(window, document.currentScript as HTMLScriptElement | null);
