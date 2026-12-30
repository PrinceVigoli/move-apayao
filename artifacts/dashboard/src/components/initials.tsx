import { Avatar, AvatarFallback } from "@/components/ui/avatar"

/** The round sign in front of the name of a driver. A screen reader hears only the name. */
export function Initials({ name }: { name: string | null | undefined }) {
  const letters = (name ?? "Driver")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase()
  return (
    <Avatar className="h-9 w-9" aria-hidden="true">
      <AvatarFallback className="text-xs">{letters}</AvatarFallback>
    </Avatar>
  )
}
