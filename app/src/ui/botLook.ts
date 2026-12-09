// What a bot's avatar shows that the app knows: its state, and its type's look. The app sets the sources
// (core/botStatus.ts, plugins/registry.ts); views running as a plugin package show bots as on, in the default look.
import type { BotLook } from "../plugins/types";

export type BotState = "on" | "off" | "waiting";

let stateSource: (userId: number | undefined) => BotState = () => "on";
let lookSource: (botType: string) => BotLook | undefined = () => undefined;

export const shownBotState = (userId: number | undefined): BotState => stateSource(userId);
export const botTypeLook = (botType: string): BotLook | undefined => lookSource(botType);

export function setBotStateSource(lookup: (userId: number | undefined) => BotState): void {
  stateSource = lookup;
}

export function setBotLookSource(lookup: (botType: string) => BotLook | undefined): void {
  lookSource = lookup;
}
