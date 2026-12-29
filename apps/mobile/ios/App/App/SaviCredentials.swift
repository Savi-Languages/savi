import Capacitor
import Foundation
import Security

@objc(SaviCredentials) public class SaviCredentials: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SaviCredentials"
  public let jsName = "SaviCredentials"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
  ]
  private func query(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.savilanguages.mobile.session", kSecAttrAccount as String: key,
    ]
  }
  @objc func get(_ call: CAPPluginCall) {
    guard let key = call.getString("key") else {
      call.reject("Missing key")
      return
    }
    var q = query(key)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &result)
    if status == errSecItemNotFound {
      call.resolve(["value": NSNull()])
      return
    }
    guard status == errSecSuccess, let data = result as? Data,
      let value = String(data: data, encoding: .utf8)
    else {
      call.reject("Secure session could not be read")
      return
    }
    call.resolve(["value": value])
  }
  @objc func set(_ call: CAPPluginCall) {
    guard let key = call.getString("key"), let value = call.getString("value") else {
      call.reject("Missing value")
      return
    }
    let q = query(key)
    let data = Data(value.utf8)
    var status = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    if status == errSecItemNotFound {
      var insert = q
      insert[kSecValueData as String] = data
      insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      status = SecItemAdd(insert as CFDictionary, nil)
    }
    guard status == errSecSuccess else {
      call.reject("Secure session could not be saved (OSStatus \(status))")
      return
    }
    call.resolve()
  }
  @objc func remove(_ call: CAPPluginCall) {
    guard let key = call.getString("key") else {
      call.reject("Missing key")
      return
    }
    let status = SecItemDelete(query(key) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      call.reject("Secure session could not be removed")
      return
    }
    call.resolve()
  }
}
