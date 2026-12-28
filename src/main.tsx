import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface BoundaryState {
  hasError: boolean;
  message: string;
}

class ErrorBoundary extends React.Component<{children: React.ReactNode}, BoundaryState> {
  state: BoundaryState = {hasError: false, message: ''};

  static getDerivedStateFromError(error: Error): BoundaryState {
    return {hasError: true, message: error?.message || 'Unexpected rendering error'};
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#FAF9F7] p-6 text-[#171412]">
          <div className="w-full max-w-md rounded-xl border border-[#E6E1DA] bg-white p-6">
            <h1 className="font-display text-lg font-bold">Tomato Live could not load</h1>
            <p className="mt-2 text-sm text-[#6B635B]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C]"
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
