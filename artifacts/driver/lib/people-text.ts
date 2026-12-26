/** "1 person", "6 people" */
export const peopleText = (count: number): string => `${count} ${count === 1 ? "person" : "people"}`;
