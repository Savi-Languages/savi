import { registerPlugin } from "@capacitor/core";
interface Credentials {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}
const credentials = registerPlugin<Credentials>("SaviCredentials");
/**
 * Supabase session/PKCE verifier live in Keychain/Keystore, not Preferences.
 */
export const sessionStorage = {
  getItem: async (key: string) => (await credentials.get({ key })).value,
  setItem: async (key: string, value: string) =>
    credentials.set({ key, value }),
  removeItem: async (key: string) => credentials.remove({ key }),
};
