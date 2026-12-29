export interface MobileQaRequest {
  input: Parameters<typeof fetch>[0];
  init: RequestInit | undefined;
  path: string;
  body: any;
}
