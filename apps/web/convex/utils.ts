/**
 * Helper function to calculate the dot product of two numeric arrays.
 * @param {number[]} a - First array of numbers.
 * @param {number[]} b - Second array of numbers.
 * @returns {number} The dot product of the two arrays.
 */
export function dotProduct(a: number[], b: number[]): number {
  return a.reduce((sum, val, i) => sum + val * b[i], 0);
}

/**
 * Cleans the AI response text by removing Markdown code block markers if present.
 * Handles both ```json and ``` markers at the start and end of the string.
 * @param {string} text - The raw AI response text.
 * @returns {string} The cleaned text, ready for JSON parsing.
 */
export function cleanAIResponseText(text: string): string {
  let cleanText = text.trim();
  if (cleanText.startsWith("```json")) {
    cleanText = cleanText.replace(/^```json[\r\n]*/i, "");
  }
  if (cleanText.startsWith("```")) {
    cleanText = cleanText.replace(/^```[\r\n]*/i, "");
  }
  if (cleanText.endsWith("```")) {
    cleanText = cleanText.replace(/```\s*$/i, "");
  }
  return cleanText;
}