import React from 'react';

export interface ErrorInfo {
  id: string;
  timestamp: Date;
  error: Error;
  errorInfo: React.ErrorInfo;
  componentStack: string;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onError?: (errorInfo: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {hasError: false};
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return {hasError: true};
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Create error info object with crypto.randomUUID for better uniqueness
    const capturedError: ErrorInfo = {
      id: `error_${crypto.randomUUID()}`,
      timestamp: new Date(),
      error,
      errorInfo,
      componentStack: errorInfo.componentStack || 'Unknown component stack',
    };

    // Call the onError callback if provided
    if (this.props.onError) {
      this.props.onError(capturedError);
    }

    // Log to console for debugging
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  override render() {
    if (this.state.hasError) {
      // Render nothing rather than children that may throw again. The error
      // is in the console and went to `onError` (the app's records it for
      // the HUD, but a HUD among these children is gone with them).
      return null;
    }

    return this.props.children;
  }
}
