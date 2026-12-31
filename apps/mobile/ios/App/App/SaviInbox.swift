import Capacitor
import SaviCaptureKit
import UIKit

@objc(SaviInbox) public final class SaviInbox: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviInbox"
  public let jsName = "SaviInbox"
  public let pluginMethods: [CAPPluginMethod] = ["selectOwner", "list", "remove"].map {
    CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
  }
  private let files = DispatchQueue(label: "savi.inbox.files")
  private var active = ""

  public override func load() {
    NotificationCenter.default.addObserver(self, selector: #selector(refresh),
      name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  @objc private func refresh() {
    notifyListeners("pending", data: [:])
  }

  @objc func selectOwner(_ call: CAPPluginCall) {
    files.async {
      self.active = ""
      do {
        let owner = call.getString("owner") ?? ""
        try InboxStore.shared().selectOwner(owner)
        self.active = owner
        call.resolve()
      } catch { call.reject("Cannot open this account's inbox. Reopen Soak.") }
    }
  }

  private func run(_ call: CAPPluginCall,
    _ action: @escaping (InboxStore, String) throws -> [String: Any]) {
    files.async {
      guard !self.active.isEmpty, self.active == call.getString("owner") else {
        call.reject("Account changed. Reopen your inbox.")
        return
      }
      do {
        call.resolve(try action(InboxStore.shared(), self.active))
      } catch { call.reject("Cannot access this share. Reopen the inbox to retry.") }
    }
  }

  @objc func list(_ call: CAPPluginCall) {
    run(call) { store, owner in
      let rows: [[String: Any]] = try store.list(owner: owner).map { item in
        ["id": item.id, "uri": item.url.absoluteString,
          "source": item.source, "capturedAt": item.capturedAt]
      }
      return ["items": rows]
    }
  }

  @objc func remove(_ call: CAPPluginCall) {
    run(call) { store, owner in
      try store.remove(owner: owner, id: call.getString("id") ?? "")
      return [:]
    }
  }
}
