export const minimumContrast = {
  study: 7,
  secondary: 5,
  text: 4.5,
  placeholder: 4.5,
  control: 3,
  focus: 3,
} as const;

export type ContrastRole = keyof typeof minimumContrast;
