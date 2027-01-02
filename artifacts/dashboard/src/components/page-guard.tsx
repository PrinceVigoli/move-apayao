import { Component, type ReactNode } from "react"
import { limited } from "@workspace/api-client-react"
import { ErrorState } from "@/components/query-state"

/** The longest somebody waits after "Try again" until the button works once more. */
const ASK_LIMIT_MS = 10_000

/**
 * A page whose file can't be loaded (the line broke, or an update took the
 * file away) or that breaks takes only its own place with it. Without this
 * React empties the whole window, and the SOS alarm is gone with it.
 */
export class PageGuard extends Component<{ children: ReactNode }, { failed: boolean; asking: boolean }> {
  state = { failed: false, asking: false }
  private gone = false

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidMount() {
    this.gone = false
  }

  componentWillUnmount() {
    this.gone = true
  }

  /**
   * Loads everything again, but only when the server answers. Without a
   * connection the browser would show its own page about the internet in the
   * place of this one, and nothing would ring for an SOS any more.
   */
  private tryAgain = async () => {
    this.setState({ asking: true })
    const answers = await limited(
      (signal) => fetch(window.location.href, { cache: "no-store", signal }),
      ASK_LIMIT_MS,
    ).then((page) => page.ok, () => false)
    if (this.gone) return
    if (answers) window.location.reload()
    else this.setState({ asking: false })
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      // Nobody reads this page: hooks/use-new-version.ts brings a new version also when its files took long.
      <div className="p-4" data-page-lost>
        <ErrorState
          title="This page could not be opened"
          message="Check your connection and try again."
          onRetry={this.tryAgain}
          retrying={this.state.asking}
        />
      </div>
    )
  }
}
