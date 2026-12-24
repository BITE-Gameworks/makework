// The parts of Electron's <webview> the app uses, in browser channels and for live pages (desktopPages.ts).
export interface Webview extends HTMLElement {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  setZoomFactor(factor: number): void;
  sendInputEvent(event: object): void;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  getWebContentsId(): number;
  setAudioMuted(muted: boolean): void;
}
