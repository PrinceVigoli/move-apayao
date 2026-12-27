import { splitServiceNames } from "@/lib/keep-names";

/** A headline or label in which no line ends inside "e-jeep", "e-trike" or "c-trike". */
export function KeepNames({ text }: { text: string }) {
  return (
    <>
      {splitServiceNames(text).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="whitespace-nowrap">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
