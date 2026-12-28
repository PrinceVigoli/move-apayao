import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { dateTime } from "./dates"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatPHP(amount: number) {
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
  }).format(amount)
}

export function formatDate(dateStr: string) {
  return dateTime(dateStr)
}
