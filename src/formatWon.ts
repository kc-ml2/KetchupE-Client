// Display only: preserve the original sign and decimal digits without Number conversion.
export function formatWon(text: string) {
  return text.replace(/(?<![\d.,])\d{4,}(?=(?:\.\d+)?[ \t]*(?:원|KRW\b))/g,
    digits => digits.replace(/\B(?=(\d{3})+$)/g, ","));
}
