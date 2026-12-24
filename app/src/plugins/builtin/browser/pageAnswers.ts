// What a page is asked and hasn't answered yet. Electron never answers for a page that was taken away, and keeps what
// waits for it, so `leave` answers everything with null and lets go of it. A class, as its callbacks must not share a
// scope with the view (a function here can be inlined into it).
export class PageAnswers {
  private readonly waiting = new Set<{ done?: (value: unknown) => void }>();

  // The answer, or null when the page failed or is gone.
  wait(asked: Promise<unknown>): Promise<unknown> {
    const question: { done?: (value: unknown) => void } = {};
    this.waiting.add(question);
    const answer = (value: unknown) => {
      question.done?.(value);
      question.done = undefined;
      this.waiting.delete(question);
    };
    asked.then(answer, () => answer(null));
    return new Promise((resolve) => { question.done = resolve; });
  }

  leave(): void {
    for (const question of this.waiting) {
      question.done?.(null);
      question.done = undefined;
    }
    this.waiting.clear();
  }
}
