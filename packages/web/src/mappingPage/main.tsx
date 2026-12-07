import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '../ErrorBoundary';
import { MappingPage } from './MappingPage';
import './mapping.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <MappingPage />
    </ErrorBoundary>
  </StrictMode>,
);
