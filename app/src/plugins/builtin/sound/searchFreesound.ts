import { account, accountKey } from "../../../core/account";
import { searchSounds } from "../../../core/userServer";

export function searchFreesound(query: string, page: number) {
  const current = account();
  if (!current) throw new Error("Sign in to MakeWork to search Freesound.");
  return searchSounds({ id: current.id, key: accountKey() }, query, page);
}
