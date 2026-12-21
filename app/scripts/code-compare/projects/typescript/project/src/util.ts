export function greet(name: string): string {
  return `Hello, ${name}`;
}

export class Counter {
  constructor(public value: number) {}

  increment(): number {
    this.value += 1;
    return this.value;
  }
}
