import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { router } from './app/router';
import './styles/global.css';

function ThemeSync() {
  useEffect(() => {
    try {
      document.documentElement.classList.toggle('dark', localStorage.getItem('bui-theme') !== 'light');
    } catch {
      document.documentElement.classList.add('dark');
    }
  }, []);
  return null;
}

const queryClient = new QueryClient();
const root = document.getElementById('root');

if (root === null) throw new Error('console root element is missing');

createRoot(root).render(
  <StrictMode>
    <ThemeSync />
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>
);
