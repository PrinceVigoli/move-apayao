import { Volume2 } from "lucide-react"
import { Link } from "wouter"
import { navIcon } from "@/components/nav-icons"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { TONE_SOFT } from "@/components/tone"
import { useMenuPaths } from "@/hooks/use-menu-paths"
import { useAuth } from "@/lib/auth-context"
import { ejeepAnswers, helpGroups, sosSteps, type HelpPage } from "@/lib/help"
import { canResolveSos } from "@/lib/sos"
import { cn } from "@/lib/utils"

/** One page: its sign, its link, what it is for and what it was called before. The whole line opens it. */
function PageLine({ page: { href, word, sentence, before } }: { page: HelpPage }) {
  const Sign = navIcon(href)
  return (
    <li className="relative flex gap-3 px-5 py-3 transition-colors hover:bg-surface-sunken sm:items-center md:px-6">
      <span
        className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", TONE_SOFT.neutral)}
        aria-hidden="true"
      >
        <Sign className="h-[18px] w-[18px]" />
      </span>
      {/* Where there is no room beside the sentence, the old word stands under it. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-0.5">
        <div className="min-w-0 flex-1 basis-64 break-words">
          <Link
            href={href}
            className="rounded-sm text-sm font-bold underline underline-offset-4 after:absolute after:inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {word}
          </Link>
          <p className="text-[13px] text-muted-foreground">{sentence}</p>
        </div>
        {before && <p className="text-[13px] text-muted-foreground">{`Before: ${before}`}</p>}
      </div>
    </li>
  )
}

/**
 * What to do when an SOS comes or something happens with the e-jeep, and what
 * each page of this account is for. The words stand in lib/help.ts, the pages
 * come from the menu. It asks the server for nothing that the menu does not ask,
 * so it opens also on a broken line.
 */
export default function Help() {
  const { user } = useAuth()
  const paths = useMenuPaths(user)
  const groups = helpGroups(user?.role, paths)
  const answers = ejeepAnswers(paths)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Help"
        icon={navIcon("/help")}
        description="What each page is for, and what to do when an SOS comes."
      />

      <SectionCard
        flush
        title="When an SOS comes"
        footer={
          <div className="flex gap-3 text-[13px]">
            <Volume2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p>
                {
                  'Before an SOS comes: keep MOVE Apayao open in the browser and the computer awake, so that it can ring. Click on the page once after you open it: before that, the browser allows no sound. A phone rings only while MOVE Apayao is open on its screen. To hear the alarm, open SOS in the menu and press "Test the alarm".'
                }
              </p>
              <p>
                {
                  'No sound while the red line is there? Click on the page, or press "Turn the sound on". "Mute sound" is only for the SOS that is there now: the next one rings again.'
                }
              </p>
            </div>
          </div>
        }
      >
        <ol className="divide-y">
          {sosSteps(canResolveSos(user?.role)).map((step, index) => (
            <li key={step} className="flex gap-3 px-5 py-3 md:px-6">
              <span
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold",
                  TONE_SOFT.danger,
                )}
              >
                {index + 1}
              </span>
              <p className="min-w-0 pt-1 text-sm">{step}</p>
            </li>
          ))}
        </ol>
      </SectionCard>

      {answers.length > 0 && (
        <SectionCard
          flush
          title="When something happens with the e-jeep"
          description={
            <>
              {"All of this is on the page "}
              <Link href="/loops" className="font-medium text-primary-strong underline underline-offset-4">
                E-jeep
              </Link>
              .
            </>
          }
        >
          <dl className="divide-y">
            {answers.map(({ when, answer }) => (
              <div key={when} className="space-y-0.5 px-5 py-3 md:px-6">
                <dt className="text-sm font-bold">{when}</dt>
                <dd className="text-sm text-muted-foreground">{answer}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
      )}

      <SectionCard flush title="What each page is for" contentClassName="divide-y">
        {groups.map(({ heading, pages }) => (
          <div key={heading}>
            {heading && (
              <h3 className="border-b bg-surface-sunken px-5 py-2 text-[13px] font-semibold text-muted-foreground md:px-6">
                {heading}
              </h3>
            )}
            <ul className="divide-y">
              {pages.map((page) => (
                <PageLine key={page.href} page={page} />
              ))}
            </ul>
          </div>
        ))}
      </SectionCard>
    </div>
  )
}
