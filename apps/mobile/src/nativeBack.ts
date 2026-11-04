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
    if (
      !window.dispatchEvent(new Event("savi:native-back", { cancelable: true }))
    )
      return;
    if (backTarget(getRoute())) goBack();
    else if (getRoute().page !== "relisten") navigate({ page: "relisten" });
    else void NativeApp.minimizeApp();
  });
}
