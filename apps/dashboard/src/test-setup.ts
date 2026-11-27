// Test setup: jest-dom matchers, and RTL cleanup after each test (auto-cleanup needs Vitest globals, which are off).
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);
