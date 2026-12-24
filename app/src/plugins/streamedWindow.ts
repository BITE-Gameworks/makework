// A private window an AI Node's browser opened for a view (streamedPages.tsx), and what is asked of it.
import { ShownError } from "../api/client";
import type { PageSource } from "../core/ai";
import { maxActs, type PageAct, type PageAnswer, type PageAsk, type PageNews, type PageSize } from "../core/pageStream";
import { WaitingActs } from "./pageInput";

export type PagePicture = NonNullable<PageAnswer["picture"]>;
export interface WindowEvents {
  // The next picture is asked for once this one is drawn.
  onPicture(picture: PagePicture): Promise<void>;
  onNews(news: PageNews): void;
  // The AI Node is gone, or won't open the page again.
  onLost(why: unknown): void;
}

type Ask<T extends PageAsk = PageAsk> = T extends { id: string } ? Omit<T, "id"> : never;

const betweenActsMs = 16;
const triesUntilLost = 3;
const retryMs = 1000;
// A window that closes this soon after it was opened again would do so forever.
const tooSoonMs = 30_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class StreamedWindow {
  private id: string | null = null;
  // The page to show again in a new window, when this one closed for having rested long.
  private url: string | null = null;
  private resting = false;
  private ended = false;
  private watching: AbortController | null = null;
  private seen = { picture: 0, news: 0 };
  private openedAt = 0;
  private readonly acts = new WaitingActs();
  private sending = false;
  // Requests go one after another: on their own ways a later one could come first.
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly source: PageSource, private size: PageSize, private readonly language: string, private readonly events: WindowEvents) {}

  get from(): string {
    return this.source.name;
  }

  open(): Promise<void> {
    return this.inLine(() => this.openNew());
  }

  async go(url: string): Promise<void> {
    this.url = url;
    await this.inLine(() => this.goThere());
    void this.watch();
  }

  act(act: PageAct): void {
    this.acts.add(act);
    if (this.sending) return;
    this.sending = true;
    void this.inLine(() => {
      this.sending = false;
      const acts = this.acts.take().slice(-maxActs);
      return Promise.all([this.ask({ do: "act", acts }), wait(betweenActsMs)]);
    }).catch(() => {});
  }

  async copy(): Promise<string> {
    return (await this.inLine(() => this.ask({ do: "copy" }))).text ?? "";
  }

  resize(size: PageSize): void {
    this.size = size;
    this.quietly({ do: "size", size });
  }

  rest(resting: boolean): void {
    if (this.resting === resting) return;
    this.resting = resting;
    if (!resting) return void this.watch();
    this.stopWatching();
    this.quietly({ do: "rest" });
  }

  leave(): void {
    this.url = null;
    this.stopWatching();
    this.quietly({ do: "leave" });
  }

  close(): void {
    this.ended = true;
    this.stopWatching();
    this.quietly({ do: "close" });
  }

  private inLine<T>(run: () => Promise<T>): Promise<T> {
    const done = this.line.then(run);
    this.line = done.catch(() => {});
    return done;
  }

  private quietly(ask: Ask): void {
    void this.inLine(() => this.ask(ask)).catch(() => {});
  }

  private ask(ask: Ask, signal?: AbortSignal): Promise<PageAnswer> {
    return this.id ? this.source.ask({ ...ask, id: this.id } as PageAsk, signal) : Promise.resolve({ closed: true });
  }

  private async openNew(): Promise<void> {
    const { id } = await this.source.ask({ do: "open", size: this.size, language: this.language });
    if (!id) throw new Error("The AI Node opened no window.");
    this.id = id;
    this.seen = { picture: 0, news: 0 };
  }

  private async goThere(): Promise<void> {
    if (!this.url) return;
    if (!(await this.ask({ do: "go", url: this.url })).closed) return;
    await this.openNew();
    this.openedAt = Date.now();
    if (this.url) await this.ask({ do: "go", url: this.url });
  }

  private stopWatching(): void {
    this.watching?.abort();
    this.watching = null;
  }

  // Asks for what is new until nobody looks any more.
  private async watch(): Promise<void> {
    if (this.watching || this.resting || this.ended || !this.url) return;
    const { signal } = this.watching = new AbortController();
    let failed = 0;
    await this.line;
    while (!signal.aborted) {
      try {
        const answer = await this.ask({ do: "next", ...this.seen }, signal);
        if (signal.aborted) return;
        if (answer.closed) {
          if (Date.now() - this.openedAt < tooSoonMs) throw new ShownError("The page stopped the AI Node's browser.");
          await this.inLine(() => this.goThere());
          continue;
        }
        failed = 0;
        if (answer.news) {
          this.seen.news = answer.news.number;
          this.url = answer.news.url || this.url;
          this.events.onNews(answer.news);
        }
        if (answer.picture) {
          this.seen.picture = answer.picture.number;
          await this.events.onPicture(answer.picture);
        }
      } catch (e) {
        if (signal.aborted) return;
        if (++failed < triesUntilLost) {
          await wait(retryMs * failed);
          continue;
        }
        this.stopWatching();
        return this.events.onLost(e);
      }
    }
  }
}
