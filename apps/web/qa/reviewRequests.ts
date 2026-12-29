export interface ReviewQaRequest {
  url: URL;
  path: string;
  init: RequestInit | undefined;
  body: any;
  slowSetup: boolean;
  surface: string | null;
  timerFixture: boolean;
  passageFixture: boolean;
  playerLines: (
    timer: boolean,
    passages?: boolean,
  ) => ReturnType<typeof import("./reviewPlayerLines").playerLines>;
  qaSession: string;
}
