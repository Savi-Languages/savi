import { App as NativeApp } from "@capacitor/app";
import {
  backTarget,
  getRoute,
  goBack,
  navigate,
} from "../../../packages/ui/src/lib/navigation";

/** Dialogs consume Back before route navigation or minimizing the app. */
export function installNativeBack() {
  return NativeApp.addListener("backButton", () => {
    // At window itself, Android WebView can invoke an older page listener
    // before dialog capture. Start below it to separate capture and bubbling.
    if (
      !document.dispatchEvent(
        new Event("savi:native-back", { bubbles: true, cancelable: true }),
      )
    )
      return;
    if (backTarget(getRoute())) goBack();
    else if (getRoute().page !== "relisten") navigate({ page: "relisten" });
    else void NativeApp.minimizeApp();
  });
}
