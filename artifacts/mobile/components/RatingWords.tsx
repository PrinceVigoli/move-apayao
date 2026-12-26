import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/ui/AppText";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { spacing } from "@/constants/theme";
import { ratingWords } from "@/lib/rating-words";

/** What was good, or what went wrong, to tap. Nothing before a star is chosen. */
export function RatingWords({
  stars,
  ejeep,
  chosen,
  setChosen,
}: {
  stars: number;
  ejeep?: boolean;
  chosen: string[];
  setChosen: React.Dispatch<React.SetStateAction<string[]>>;
}) {
  const shown = ratingWords(stars, ejeep);
  if (!shown) return null;
  return (
    <View style={styles.wrap}>
      <AppText variant="subtitle" accessibilityRole="header">
        {shown.heading}
      </AppText>
      <View style={styles.words}>
        {shown.words.map((word) => (
          <ChoiceChip
            key={word}
            role="checkbox"
            label={word}
            selected={chosen.includes(word)}
            onPress={() =>
              setChosen((current) =>
                current.includes(word) ? current.filter((other) => other !== word) : [...current, word],
              )
            }
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs, marginBottom: spacing.md },
  words: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
});
