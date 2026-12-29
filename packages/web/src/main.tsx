import './lib/zod.ts';
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
import './style.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { I18nProvider } from './i18n/index.tsx';
import { ApiError } from './lib/api.ts';
import { Toasts } from './ui/toast.tsx';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 2000,
      // Only a missing server is worth a second try; everything else would answer the same.
      retry: (count, error) => error instanceof ApiError && error.code === 'offline' && count < 1,
    },
  },
});

const root = document.getElementById('app');
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <I18nProvider>
          <Toasts>
            <App />
          </Toasts>
        </I18nProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
