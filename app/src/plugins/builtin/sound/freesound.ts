// Freesound through the user server, signed in as the member here.
import { account, accountKey } from "../../../core/account";
import { searchSounds } from "../../../core/userServer";
import type { Search } from "./foundSounds";

export const searchFreesound: Search = (query, page, commercial) => {
  const current = account();
  if (!current) throw new Error("Sign in to MakeWork to search Freesound.");
  return searchSounds({ id: current.id, key: accountKey() }, query, page, commercial);
};
