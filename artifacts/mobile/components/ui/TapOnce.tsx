import React, { useState } from "react";
import { Pressable, type PressableProps } from "react-native";
import { tapGuard } from "@/lib/tap-guard";

/**
 * A Pressable for everything that opens, sends or closes something: a fast
 * double tap counts as one, so no screen opens twice. Use a plain Pressable
 * only for choices, and for plus and minus.
 */
export function TapOnce({ onPress, ...props }: PressableProps) {
  const [allowed] = useState(() => tapGuard());
  return (
    <Pressable
      {...props}
      onPress={
        onPress &&
        ((event) => {
          if (allowed()) onPress(event);
        })
      }
    />
  );
}
