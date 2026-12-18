export interface ButtonSprinkles {
  variant: "primary" | "secondary";
  size: "small" | "large";
}

export function buttonSprinkles({ variant, size }: ButtonSprinkles): string {
  return [
    "semantic-button",
    `semantic-button--${variant}`,
    `semantic-button--${size}`,
  ].join(" ");
}
