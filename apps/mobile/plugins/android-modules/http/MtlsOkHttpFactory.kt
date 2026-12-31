package net.juspay.xynespaces.http

import android.content.Context
import android.util.Log
import com.facebook.react.modules.network.OkHttpClientProvider
import net.juspay.xynespaces.BuildConfig
import net.juspay.xynespaces.certificate.CertificateManager
import okhttp3.OkHttpClient
import java.net.InetAddress
import java.net.Socket
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocketFactory

/**
 * Installs an OkHttpClient factory that uses mTLS (client certificate) for all
 * React Native network requests (HTTP fetch + WebSocket) when the device is enrolled.
 *
 * Must be called early in Application.onCreate(), before any network requests.
 */
object MtlsOkHttpFactory {
    private const val TAG = "MtlsOkHttpFactory"

    /**
     * Installs the mTLS OkHttpClient factory. Call from Application.onCreate()
     * before loadReactNative().
     */
    @JvmStatic
    fun install(context: Context) {
        if (!BuildConfig.MTLS_ENABLED) {
            Log.d(TAG, "mTLS disabled; using default OkHttpClient")
            return
        }

        OkHttpClientProvider.setOkHttpClientFactory {
            try {
                val mtlsClient = MtlsNetworkClient(context)
                val (socketFactory, trustManager) = mtlsClient.buildSslConfigWithTrustManager()
            OkHttpClientProvider.createClientBuilder(context)
                    .sslSocketFactory(OwnServersCertificateSocketFactory(socketFactory), trustManager)
                    .hostnameVerifier(HttpsURLConnection.getDefaultHostnameVerifier())
                    .build()
            } catch (e: Exception) {
                // A default client is required only before enrollment, when no
                // client identity exists and the app must reach enrollment APIs.
                // Once a Keystore key exists, silently falling back would allow
                // authenticated traffic to bypass the mTLS client-certificate
                // policy after a partial or corrupted enrollment.
                val hasClientIdentity = CertificateManager.initialize(context).hasPrivateKey()
                if (hasClientIdentity) {
                    Log.e(TAG, "mTLS setup failed with a client identity present", e)
                    throw e
                }

                Log.w(TAG, "mTLS unavailable before enrollment; using default OkHttpClient")
                OkHttpClientProvider.createClientBuilder(context).build()
            }
        }
        Log.d(TAG, "MtlsOkHttpFactory installed")
    }
}

/** Uses [mtls] for our own servers only: any other could ask for the certificate and learn who the member is. */
private class OwnServersCertificateSocketFactory(private val mtls: SSLSocketFactory) : SSLSocketFactory() {
    private val plain = getDefault() as SSLSocketFactory

    private fun factoryFor(host: String, port: Int) =
        if (MtlsTransportPolicy.isApprovedWebViewClientCertificateRequest(host, port)) mtls else plain

    override fun getDefaultCipherSuites(): Array<String> = mtls.defaultCipherSuites

    override fun getSupportedCipherSuites(): Array<String> = mtls.supportedCipherSuites

    // The only one OkHttp calls.
    override fun createSocket(socket: Socket, host: String, port: Int, autoClose: Boolean): Socket =
        factoryFor(host, port).createSocket(socket, host, port, autoClose)

    override fun createSocket(host: String, port: Int): Socket = factoryFor(host, port).createSocket(host, port)

    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
        factoryFor(host, port).createSocket(host, port, localHost, localPort)

    override fun createSocket(host: InetAddress, port: Int): Socket = plain.createSocket(host, port)

    override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket =
        plain.createSocket(address, port, localAddress, localPort)
}
