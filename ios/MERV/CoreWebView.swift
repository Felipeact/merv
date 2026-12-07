import SwiftUI
import UIKit
import WebKit

/// The full MERV, as the Core serves it: the same page Safari showed, so the
/// app is always the Core's current version with nothing to update here.
struct CoreWebView: UIViewRepresentable {
    let url: URL
    /// Bumped to reload (the Retry button).
    let reloadToken: Int
    /// True while the native voice mode has the microphone.
    let voiceActive: Bool
    @Binding var failure: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()
        // So the page can tell it is inside the app.
        config.applicationNameForUserAgent = "MERV-iOS"

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.004, green: 0.024, blue: 0.047, alpha: 1)
        web.scrollView.backgroundColor = web.backgroundColor
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.allowsBackForwardNavigationGestures = false
        context.coordinator.load(web, url: url, token: reloadToken)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let c = context.coordinator
        c.parent = self
        if c.loadedURL != url || c.loadedToken != reloadToken {
            c.load(web, url: url, token: reloadToken)
        }
        c.setVoice(voiceActive, on: web)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: CoreWebView
        var loadedURL: URL?
        var loadedToken = -1
        private var mutedForVoice = false

        init(_ parent: CoreWebView) { self.parent = parent }

        func load(_ web: WKWebView, url: URL, token: Int) {
            loadedURL = url
            loadedToken = token
            let parent = self.parent
            DispatchQueue.main.async { parent.failure = nil }
            web.load(URLRequest(url: url))
        }

        /// The page's own microphone pauses while the voice mode talks, so
        /// the two don't both answer.
        func setVoice(_ active: Bool, on web: WKWebView) {
            if active, web.microphoneCaptureState == .active {
                mutedForVoice = true
                web.setMicrophoneCaptureState(.muted, completionHandler: nil)
            } else if !active, mutedForVoice {
                mutedForVoice = false
                web.setMicrophoneCaptureState(.active, completionHandler: nil)
            }
        }

        private var coreHost: String? { loadedURL?.host?.lowercased() }

        // The Core's page may use the microphone and camera without asking
        // every time; anything else asks.
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host.lowercased() == coreHost ? .grant : .prompt)
        }

        // Links away from the Core open in Safari, not in place of MERV.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.allow) }
            let scheme = url.scheme?.lowercased() ?? ""
            if ["http", "https"].contains(scheme) {
                if url.host?.lowercased() == coreHost || action.targetFrame?.isMainFrame == false {
                    return decisionHandler(.allow)
                }
                UIApplication.shared.open(url)
                return decisionHandler(.cancel)
            }
            if ["about", "blob", "data"].contains(scheme) { return decisionHandler(.allow) }
            // shortcuts://, tel:, mailto: and the like.
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { UIApplication.shared.open(url) }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.failure = nil
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }

        private func failed(_ error: Error) {
            let e = error as NSError
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
            parent.failure = "Can't reach MERV Core.\n\(e.localizedDescription)"
        }
    }
}
