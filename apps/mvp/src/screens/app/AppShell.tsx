import { PageHeader, TIMELINE_ROOM, ProductMark } from "@smthrs/ui"
import { useLiveQuery } from "@tanstack/react-db"
import type { CSSProperties } from "react"
import { useChat } from "../../AppContext"
import { NotificationsBell } from "../../features/attention/components/NotificationsBell"
import { useAuth } from "../../features/auth/components/AuthContext"
import { SettingsLink } from "../../features/auth/components/SettingsLink"
import { ComposerGate } from "../../features/auth/components/ComposerGate"
import { ConnectionPill } from "../../features/chat/components/ConnectionPill"
import { Composer } from "../../features/chat/components/Composer"
import { FirstRunAccount } from "../../features/first-run/components/FirstRunAccount"
import { FirstRunGate } from "../../features/first-run/components/FirstRunGate"
import { FirstRunSteps } from "../../features/first-run/components/FirstRunSteps"
import { Conversation } from "../../features/chat/components/Conversation"
import { HeaderStatus } from "../../features/status/components/HeaderStatus"
import { useStatus } from "../../features/status/components/StatusContext"
import { ThemeButton } from "../../features/theme/components/ThemeButton"
import { Link } from "@tanstack/react-router"
import { Notices } from "../../features/attention/components/Notices"
import { Slot } from "../../plugins/components/Slot"
import "./app-shell.css"

export function AppShell() {
  const { data: session } = useLiveQuery(useAuth().queries.session)
  const { queries: chatQueries, actions: chatActions } = useChat()
  const { data: composer } = useLiveQuery(chatQueries.composer)
  const { data: place } = useLiveQuery(chatQueries.place)
  const { data: latest } = useLiveQuery(useStatus().queries.of(place?.conversationId).latest)
  const signedIn = session?.status === "signed_in" && !session.signingOut
  const activeState = latest[0]?.flow == null ? undefined : latest[0].state
  const streaming = activeState === "working" || activeState === "waiting"
  const chatDrawerOpen = signedIn && (composer?.open === true || streaming)

  return (
    <main className="app-shell" aria-label="App">
      <h1 className="app-shell-title">Chat</h1>
      {/* The one top bar: the wordmark and the agent's status at the left, the pages in the middle, the bell, theme
          and account at the right. The pages' row scrolls sideways on a phone instead of breaking. */}
      <PageHeader
        className="app-shell-header"
        back={
          <>
            <Link to="/app" className="app-shell-brand" aria-label="Smithers">
              <ProductMark />
            </Link>
            {/* What the agent is doing, and whether it needs you (decision 0015): its own live region. */}
            <span className="app-shell-agent" role="status" aria-label="Smithers" aria-live="polite">
              <HeaderStatus />
            </span>
            {/* The connection pill's live region holds only the pill, so screen readers hear each change of it alone. */}
            <span className="app-shell-connection" role="status" aria-label="Connection" aria-live="polite">
              <ConnectionPill />
            </span>
          </>
        }
        nav={
          <>
            {/* Your conversations (decision 0013), your own flows and this device's runs (decision 0014 §5), an
                Admin's settings, and the plugins' entries. */}
            <Link to="/app/conversations">Conversations</Link>
            <Link to="/app/flows">Flows</Link>
            <Link to="/app/runs">Runs</Link>
            <SettingsLink />
            <Slot name="shell.nav" />
          </>
        }
        navLabel="Pages"
        actions={
          <>
            {/* Your notifications (decision 0009): the unread count, and the panel it opens. */}
            <NotificationsBell />
            <ThemeButton />
            <FirstRunAccount />
          </>
        }
      />
      <div className="app-shell-body" data-mode={signedIn ? "overview" : "visitor"}>
        <div className="app-shell-home"><Slot name="app.home" /></div>
        {!signedIn ? (
          <div className="app-shell-chat">
            <div className="app-shell-center" style={{ "--sui-timeline-want": `${TIMELINE_ROOM}px` } as CSSProperties}>
              <div className="app-shell-start">
                <FirstRunSteps />
              </div>
              <div className="app-shell-composer">
                <FirstRunGate>
                  <ComposerGate>
                    <Composer />
                  </ComposerGate>
                </FirstRunGate>
              </div>
              <div className="app-shell-conversation">
                <Conversation notices={<Notices surface="conversation" />} />
              </div>
            </div>
          </div>
        ) : chatDrawerOpen ? (
          <>
            <div className="app-shell-scrim" aria-hidden="true" onClick={chatActions.closeComposer} />
            <div className="app-shell-chat" data-drawer="true">
              <div className="app-shell-center" style={{ "--sui-timeline-want": `${TIMELINE_ROOM}px` } as CSSProperties}>
                <div className="app-shell-start">
                  <FirstRunSteps />
                </div>
                <div className="app-shell-composer">
                  <FirstRunGate>
                    <ComposerGate>
                      <Composer docked={false} />
                    </ComposerGate>
                  </FirstRunGate>
                </div>
                <div className="app-shell-conversation">
                  <Conversation notices={<Notices surface="conversation" />} />
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="app-shell-dock">
            <div className="app-shell-start">
              <FirstRunSteps />
            </div>
            <div className="app-shell-composer">
              <FirstRunGate>
                <ComposerGate>
                  <Composer />
                </ComposerGate>
              </FirstRunGate>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
