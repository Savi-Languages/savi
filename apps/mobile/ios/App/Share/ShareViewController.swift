import SaviCaptureKit
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
  private let status = UILabel()
  private let save = UIButton(type: .system)
  private let cancel = UIButton(type: .system)
  private let capturedAt = Int64(Date().timeIntervalSince1970 * 1000)
  private var ticket: InboxStore.Session?
  private var store: InboxStore?
  private var provider: NSItemProvider?
  private var shareTitle = ""
  private var text = ""

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    status.font = .preferredFont(forTextStyle: .body)
    status.adjustsFontForContentSizeCategory = true
    status.numberOfLines = 0
    status.textAlignment = .center
    save.configuration = .filled()
    save.setTitle("Save in inbox", for: .normal)
    save.addTarget(self, action: #selector(submit), for: .touchUpInside)
    cancel.setTitle("Cancel", for: .normal)
    cancel.addTarget(self, action: #selector(dismissShare), for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [status, save, cancel])
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .vertical
    stack.spacing = 16
    view.addSubview(stack)
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
      stack.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
      save.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
    do {
      guard let items = extensionContext?.inputItems as? [NSExtensionItem],
        items.count == 1, let item = items.first, (item.attachments?.count ?? 0) <= 1
      else { throw CaptureError.message("Share one item at a time.") }
      let inbox = try InboxStore.shared()
      ticket = try inbox.session()
      store = inbox
      provider = item.attachments?.first
      shareTitle = item.attributedTitle?.string ?? ""
      text = item.attributedContentText?.string ?? ""
      status.text = "Save privately on this device? Open Import → Immersion inbox in Soak to review. Nothing will be uploaded."
    } catch {
      status.text = (error as? CaptureError)?.errorDescription ?? "Open Soak and try again."
      save.isHidden = true
    }
  }

  @objc private func dismissShare() {
    extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
  }

  private func finish(_ error: Error? = nil) {
    DispatchQueue.main.async {
      if let error {
        self.status.text = (error as? CaptureError)?.errorDescription
          ?? "Could not read or save the share. Check storage and retry."
        self.save.setTitle("Retry", for: .normal)
        self.save.isEnabled = true
        self.cancel.isEnabled = true
      } else {
        self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
      }
    }
  }

  @objc private func submit() {
    guard let store, let ticket else { return }
    save.isEnabled = false
    cancel.isEnabled = false
    status.text = "Saving on this device…"
    let at = capturedAt
    let label = provider?.suggestedName ?? shareTitle
    let unsupported = CaptureError.message(
      "Share a link, text, SRT, VTT, PDF, PNG, JPEG, MP3, M4A, OGG, FLAC or WAV.")
    func write(_ stream: InputStream, _ suffix: String, _ name: String) {
      do {
        try store.save(stream, suffix: suffix, source: name, capturedAt: at, session: ticket)
        self.finish()
      } catch { self.finish(error) }
    }
    func attachment(_ url: URL) {
      do {
        try store.saveProviderFile(url, source: label, capturedAt: at, session: ticket)
        self.finish()
      } catch { self.finish(error) }
    }
    func passage(_ value: String, _ name: String) {
      guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        self.finish(unsupported)
        return
      }
      guard value.utf8.count <= 16 * 1048576 else {
        self.finish(CaptureError.message("Text exceeds 16 MiB."))
        return
      }
      let ext = (name as NSString).pathExtension.lowercased()
      let suffix = ["srt", "vtt"].contains(ext) ? ext : "txt"
      write(InputStream(data: Data(value.utf8)), suffix, name)
    }
    guard let provider else {
      passage(text, label)
      return
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) &&
        !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, error in
        guard let url = item as? URL, let scheme = url.scheme?.lowercased(),
          ["http", "https"].contains(scheme), let host = url.host
        else { self.finish(error ?? unsupported); return }
        passage(url.absoluteString, label.isEmpty ? host : label)
      }
      return
    }
    for identifier in provider.registeredTypeIdentifiers {
      guard let type = UTType(identifier) else { continue }
      let ext = type.preferredFilenameExtension?.lowercased() ?? ""
      let suffix = ext == "jpeg" ? "jpg" : ext
      guard InboxStore.suffixes.contains(suffix), suffix != "txt" else { continue }
      provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, error in
        guard let url, url.isFileURL, let stream = InputStream(url: url) else {
          self.finish(error ?? unsupported)
          return
        }
        // Provider files can disappear as soon as this callback returns.
        write(stream, suffix, label.isEmpty ? url.lastPathComponent : label)
      }
      return
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, error in
        if let url = item as? URL {
          attachment(url)
        } else if let bytes = item as? Data,
          let url = URL(dataRepresentation: bytes, relativeTo: nil) {
          attachment(url)
        } else {
          self.finish(error ?? unsupported)
        }
      }
      return
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, error in
        if let url = item as? URL {
          attachment(url)
        } else if let value = item as? String {
          passage(value, label)
        } else if let bytes = item as? Data, let value = String(data: bytes, encoding: .utf8) {
          passage(value, label)
        } else {
          self.finish(error ?? unsupported)
        }
      }
      return
    }
    finish(unsupported)
  }
}
