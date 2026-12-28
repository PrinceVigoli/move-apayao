import { Component, type ReactNode } from "react"
import { ErrorState } from "@/components/query-state"

/**
 * A page whose file can't be loaded (the line broke, or an update took the
 * file away) or that breaks takes only its own place with it. Without this
 * React empties the whole window, and the SOS alarm is gone with it.
 */
export class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className="p-4">
        <ErrorState
          title="This page could not be opened"
          message="Check your connection and try again."
          onRetry={() => window.location.reload()}
        />
      </div>
    )
  }
}
