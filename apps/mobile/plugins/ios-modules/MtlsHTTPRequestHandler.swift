//
//  MtlsHTTPRequestHandler.swift
//  Lotus
//
//  RCTURLRequestHandler that uses mTLS (client certificate) for HTTPS requests
//  to the configured API origin (see MtlsTransportPolicy).
//  Higher priority than RCTHTTPRequestHandler so it handles these requests first.
//

import Foundation
import React
import Security

private let kIdentityTag = "ClientIdentity"

@objc(MtlsHTTPRequestHandler)
class MtlsHTTPRequestHandler: NSObject, RCTURLRequestHandler, RCTInvalidating {

  @objc
  static func moduleName() -> String {
    "MtlsHTTPRequestHandler"
  }

  /// iOS saves server replies, with the login token used to fetch them, in a readable file. Keeps them
  /// in memory instead and deletes that file. Call before the first request.
  static func keepRepliesInMemoryOnly() {
    URLCache.shared = URLCache(memoryCapacity: 8 * 1024 * 1024, diskCapacity: 0)

    guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
          let bundleId = Bundle.main.bundleIdentifier else { return }
    for name in ["Cache.db", "Cache.db-shm", "Cache.db-wal", "fsCachedData"] {
      try? FileManager.default.removeItem(at: caches.appendingPathComponent("\(bundleId)/\(name)"))
    }
  }

  func invalidate() {
    // Each request ends its own session, so there is nothing to invalidate
  }

  func canHandle(_ request: URLRequest) -> Bool {
    guard let url = request.url else { return false }
    return MtlsTransportPolicy.isApiHTTPSURL(url) && Self.getCertificateIdentity() != nil
  }

  func handlerPriority() -> Float {
    1
  }

  func send(_ request: URLRequest, with delegate: RCTURLRequestDelegate) -> Any {
    guard let identity = Self.getCertificateIdentity() else {
      let error = NSError(
        domain: "MtlsHTTPRequestHandler",
        code: -1,
        userInfo: [NSLocalizedDescriptionKey: "No client certificate found"]
      )
      delegate.urlRequest(request as Any, didCompleteWithError: error)
      return request
    }

    var certificateRef: SecCertificate?
    let certStatus = SecIdentityCopyCertificate(identity, &certificateRef)
    guard certStatus == errSecSuccess, let certificate = certificateRef else {
      let error = NSError(
        domain: "MtlsHTTPRequestHandler",
        code: Int(certStatus),
        userInfo: [NSLocalizedDescriptionKey: "Failed to read client certificate"]
      )
      delegate.urlRequest(request as Any, didCompleteWithError: error)
      return request
    }

    let mtlsDelegate = MtlsHTTPDelegate(
      identity: identity,
      certificate: certificate,
      caCertificate: CertificateModule.loadServerCaCertificate(),
      rctDelegate: delegate
    )

    let config = URLSessionConfiguration.default
    config.httpShouldSetCookies = true
    config.httpCookieAcceptPolicy = .always
    config.httpCookieStorage = HTTPCookieStorage.shared

    let session = URLSession(configuration: config, delegate: mtlsDelegate, delegateQueue: nil)
    mtlsDelegate.session = session
    let task = session.dataTask(with: request)
    task.resume()
    return task
  }

  func cancelRequest(_ requestToken: Any) {
    (requestToken as? URLSessionDataTask)?.cancel()
  }

  private static func getCertificateIdentity() -> SecIdentity? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassIdentity,
      kSecAttrLabel as String: kIdentityTag,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnRef as String: true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let item else { return nil }
    return unsafeBitCast(item, to: SecIdentity.self)
  }

}

private class MtlsHTTPDelegate: NSObject, URLSessionDataDelegate {
  private let identity: SecIdentity
  private let certificate: SecCertificate
  private let caCertificate: SecCertificate?
  private weak var rctDelegate: RCTURLRequestDelegate?
  var session: URLSession?

  init(identity: SecIdentity, certificate: SecCertificate, caCertificate: SecCertificate?, rctDelegate: RCTURLRequestDelegate) {
    self.identity = identity
    self.certificate = certificate
    self.caCertificate = caCertificate
    self.rctDelegate = rctDelegate
    super.init()
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    guard let redirectURL = request.url, MtlsTransportPolicy.isApiHTTPSURL(redirectURL) else {
      NSLog("[MtlsHTTPDelegate] Rejecting redirect outside the API origin")
      completionHandler(nil)
      return
    }
    completionHandler(request)
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    let space = challenge.protectionSpace
    guard let challengeURL = URL(string: "https://\(space.host):\(space.port)"),
          MtlsTransportPolicy.isApiHTTPSURL(challengeURL) else {
      completionHandler(.performDefaultHandling, nil)
      return
    }

    switch challenge.protectionSpace.authenticationMethod {
    case NSURLAuthenticationMethodClientCertificate:
      let credential = URLCredential(identity: identity, certificates: [certificate], persistence: .forSession)
      completionHandler(.useCredential, credential)
    case NSURLAuthenticationMethodServerTrust:
      guard let trust = challenge.protectionSpace.serverTrust else {
        completionHandler(.performDefaultHandling, nil)
        return
      }
      if let ca = caCertificate, evaluateServerTrust(trust, anchor: ca) {
        completionHandler(.useCredential, URLCredential(trust: trust))
      } else {
        completionHandler(.performDefaultHandling, nil)
      }
    default:
      completionHandler(.performDefaultHandling, nil)
    }
  }

  private func evaluateServerTrust(_ serverTrust: SecTrust, anchor: SecCertificate) -> Bool {
    SecTrustSetAnchorCertificates(serverTrust, [anchor] as CFArray)
    SecTrustSetAnchorCertificatesOnly(serverTrust, true)
    var error: CFError?
    return SecTrustEvaluateWithError(serverTrust, &error)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    rctDelegate?.urlRequest(dataTask, didReceive: response)
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    rctDelegate?.urlRequest(dataTask, didReceive: data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    rctDelegate?.urlRequest(task, didSendDataWithProgress: totalBytesSent)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    rctDelegate?.urlRequest(task, didCompleteWithError: error as NSError?)
    // The session keeps this delegate, and both stay in memory until it is invalidated.
    session.finishTasksAndInvalidate()
    self.session = nil
  }
}
