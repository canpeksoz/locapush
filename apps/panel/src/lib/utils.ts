import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** The standard shadcn/ui class merger: conditional class lists, Tailwind conflicts resolved last-wins. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
