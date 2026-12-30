// The options of a SearchSelect, and which of them a typed text finds.

export type SearchOption = {
  value: string;
  // What tells it apart, in front; then the rest, in grey.
  label: string;
  detail?: string;
  // What the field shows once it is chosen, when that is less than both.
  chosen?: string;
};
export type SearchAnswer<T> = { options: T[]; more?: boolean };

// A menu this long is read at a glance; a longer one is searched.
export const MENU_MAX = 12;

export const optionText = (option: SearchOption) => [option.label, option.detail].filter(Boolean).join(" · ");
export const chosenText = (option: SearchOption) => option.chosen || optionText(option);

// Every word typed is somewhere in the option.
export function matchingOptions<T extends SearchOption>(options: T[], text: string) {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  return options.filter((option) => {
    const all = optionText(option).toLowerCase();
    return words.every((word) => all.includes(word));
  });
}
