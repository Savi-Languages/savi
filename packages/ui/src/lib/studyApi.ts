import { api, daemonApi } from "./instances";
/** Rich learning services run locally on desktop and on the authenticated
 * cloud for phones/web. Never configure a fake daemon to reach cloud routes. */
export function studyApi() {
  return daemonApi.hasBaseUrl ? daemonApi : api;
}
