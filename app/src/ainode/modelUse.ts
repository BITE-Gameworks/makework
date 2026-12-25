// When each text model was last asked something and which are answering now: unused ones stop to free their memory
// (service.ts).
export class ModelUse {
  private readonly last = new Map<string, number>();
  private readonly answers = new Map<string, number>();

  used(id: string): void {
    this.last.set(id, Date.now());
  }

  // A request went to `id`; call the result when its answer ended. An answer can take longer than a model may be
  // unused, and its time counts from its end.
  answering(id: string): () => void {
    this.used(id);
    this.answers.set(id, (this.answers.get(id) ?? 0) + 1);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = this.answers.get(id)! - 1;
      if (left) this.answers.set(id, left);
      else this.answers.delete(id);
      this.used(id);
    };
  }

  unusedFor(id: string, ms: number): boolean {
    return !this.answers.has(id) && Date.now() - (this.last.get(id) ?? 0) > ms;
  }

  forget(id: string): void {
    this.last.delete(id);
  }
}
