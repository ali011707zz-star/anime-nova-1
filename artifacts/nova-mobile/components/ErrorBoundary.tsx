import React, { Component, ComponentType, PropsWithChildren, ReactNode } from "react";
import * as Sentry from "@sentry/react-native";

import { ErrorFallback, ErrorFallbackProps } from "@/components/ErrorFallback";
import { logCrash } from "@/utils/crashLogger";

export type ErrorBoundaryProps = PropsWithChildren<{
  FallbackComponent?: ComponentType<ErrorFallbackProps>;
  onError?: (error: Error, stackTrace: string) => void;
}>;

type ErrorBoundaryState = { error: Error | null };

/**
 * This is a special case for for using the class components. Error boundaries must be class components because React only provides error boundary functionality through lifecycle methods (componentDidCatch and getDerivedStateFromError) which are not available in functional components.
 * https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static defaultProps: {
    FallbackComponent: ComponentType<ErrorFallbackProps>;
  } = {
    FallbackComponent: ErrorFallback,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack: string }): void {
    // احفظ تفاصيل خطأ العرض محلياً وارفعها للخادم، حتى في نسخة الإنتاج.
    logCrash({
      type: "render",
      isFatal: true,
      message: error?.message ?? String(error),
      context: "React ErrorBoundary",
      stack: (error?.stack ?? "") + "\n\nComponent Stack:" + info.componentStack.slice(0, 400),
    }).catch(() => {});
    try {
      Sentry.withScope((scope) => {
        scope.setExtra("componentStack", info.componentStack);
        Sentry.captureException(error);
      });
    } catch {}
    if (typeof this.props.onError === "function") {
      this.props.onError(error, info.componentStack);
    }
  }

  resetError = (): void => {
    this.setState({ error: null });
  };

  render() {
    const { FallbackComponent } = this.props;

    return this.state.error && FallbackComponent ? (
      <FallbackComponent
        error={this.state.error}
        resetError={this.resetError}
      />
    ) : (
      this.props.children
    );
  }
}

export type SilentErrorBoundaryProps = PropsWithChildren<{
  /** Short label for crash reports, e.g. "TelegramAnnouncementVideo". */
  label?: string;
  /** Rendered instead of the crashed subtree; defaults to nothing. */
  fallback?: ReactNode;
  /** When this changes, a previous error is cleared so the subtree retries. */
  resetKey?: string | number | boolean;
  onError?: (error: Error) => void;
}>;

type SilentErrorBoundaryState = { error: Error | null };

/**
 * Local, silent boundary for decorative video players (announcement,
 * rewarded-ad preview, server-scan animation, OST player). A native
 * VideoPlayer failure there (e.g. activity gone while backgrounded) must
 * never take down the whole app or show a full-screen error: the
 * decorative subtree simply disappears (or shows its fallback) and the
 * failure is logged as non-fatal.
 */
export class SilentErrorBoundary extends Component<
  SilentErrorBoundaryProps,
  SilentErrorBoundaryState
> {
  state: SilentErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): SilentErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack: string }): void {
    logCrash({
      type: "render",
      isFatal: false,
      message: error?.message ?? String(error),
      context: `SilentErrorBoundary:${this.props.label || "decorative"}`,
      stack: (error?.stack ?? "") + "\n\nComponent Stack:" + info.componentStack.slice(0, 400),
    }).catch(() => {});
    try {
      Sentry.withScope((scope) => {
        scope.setTag("decorative_boundary", this.props.label || "decorative");
        scope.setLevel("warning");
        Sentry.captureException(error);
      });
    } catch {}
    try { this.props.onError?.(error); } catch {}
  }

  componentDidUpdate(prevProps: SilentErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) return this.props.fallback ?? null;
    return this.props.children;
  }
}
