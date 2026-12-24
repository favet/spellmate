import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Unexpected render error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto flex min-h-[50vh] max-w-md flex-col items-center justify-center gap-3 px-5 text-center text-xs">
          <div className="text-[#d96b6b]">something went wrong</div>
          <p className="text-[#6e7380]">{this.state.message}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-2 rounded border border-[#2c303a] bg-[#1e2026] px-4 py-1.5 text-[#e2b714] transition hover:border-[#e2b714]/60"
          >
            reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
