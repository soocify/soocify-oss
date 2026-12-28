'use client';

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { Button, Card, CardBody } from '@/components/ui';
import { ErrorOutline as ErrorOutlineIcon } from '@/components/icons';
import { Refresh as RefreshIcon } from '@/components/icons';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    // Update state so the next render will show the fallback UI
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Log error to error reporting service (but exclude sensitive data)
    const sanitizedError = {
      message: error.message,
      stack: error.stack,
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString(),
    };

    // Log to console in development
    if (process.env.NODE_ENV === 'development') {
      console.error('ErrorBoundary caught an error:', sanitizedError);
    }

    // Call optional onError callback
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }

    // Update state with error info
    this.setState({ errorInfo });

    // TODO: Send to error tracking service (e.g., Sentry, LogRocket)
    // reportErrorToService(sanitizedError);
  }

  handleReset = (): void => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
    });
  };

  handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      // Use custom fallback if provided
      if (this.props.fallback) {
        return this.props.fallback;
      }

      // Default error UI
      return (
        <div className="mx-auto w-full max-w-3xl px-4 py-12">
          <Card>
            <CardBody className="text-center">
              <ErrorOutlineIcon className="mb-2 text-danger" style={{ fontSize: 80 }} />
              <h1 className="mb-2 text-2xl font-bold text-danger">Something went wrong</h1>
              <p className="mb-6 text-text-muted">
                An unexpected error stopped this part of the page from loading.
              </p>

              {process.env.NODE_ENV === 'development' && this.state.error && (
                <div className="mb-6 overflow-auto rounded-lg bg-surface-sunken p-4 text-left">
                  <p className="mb-1 text-sm font-semibold text-danger">
                    Error details (development only):
                  </p>
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs text-text">
                    {this.state.error.toString()}
                    {this.state.error.stack && `\n\n${this.state.error.stack}`}
                  </pre>
                </div>
              )}

              <div className="flex justify-center gap-2">
                <Button onClick={this.handleReset}>
                  <RefreshIcon fontSize="small" />
                  Try again
                </Button>
                <Button variant="secondary" onClick={this.handleReload}>
                  Reload page
                </Button>
              </div>
            </CardBody>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
