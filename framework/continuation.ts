/** Next user turn for a browser agent whose turn ended with actions left. */
export function browserContinuation(remaining: number, scenarioOpen: boolean): string {
  const lead = `[${remaining} turns remaining] Your session is not over.`;
  return scenarioOpen
    ? `${lead} If you have finished the scenario or cannot go further, record it with post_outcome. Otherwise carry on with it.`
    : `${lead} Carry on with your next piece of everyday work.`;
}
