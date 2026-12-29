/** One of the user's own third-party API keys (`/v2/api-keys`). The raw key
 *  comes back to its owner — the extension's subtitle fallback consumes it. */
export interface UserApiKey {
  id: string;
  provider: string;
  /** The raw key when `masked` is false; a server-made hint (`••••3f9a`) when
   *  true. There is no endpoint that reveals a masked key. */
  key: string;
  /** True for LLM providers, whose key the CLOUD spends — so no client is
   *  served by reading it back (SV-10). Replace = add a new one, delete the
   *  old; there is deliberately no edit-in-place. */
  masked: boolean;
  label: string | null;
  /** Which model this key is spent on; `null` = savi's default (SV-10). */
  model: string | null;
  /** 0 = usable; else parked until this UTC instant (quota reset). */
  exhaustedUntilMs: number;
  createdAtMs: number;
}

export interface UserApiKeysResponse {
  keys: UserApiKey[];
}
